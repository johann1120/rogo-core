// Taking a CR's preview down with the repo's own `stop`
// (_plans/rogo-preview-cap-and-build.md, 2.5 and 3.1): read the worktree's
// `_rogo/deploy.yaml`, run its `stop` at the CR's slot with the CR facts a
// deploy gets, and say what happened. Only a `stopped` outcome is proof the
// preview is gone — a missing file, a missing `stop`, a non-zero exit or a
// thrown run all leave the lease for the leftover reaper.
//
// Never throws: every way it cannot stop the preview is an outcome, so a
// caller decides on facts. Shared by the failed-deploy stop and the worktree
// cleanup.

// The worktree path is the server-issued one, not user input.
/* eslint-disable security/detect-non-literal-fs-filename */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../logger.js';
import type { IRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { isAbsence } from '../../../shared/core/domain/absent-on.js';
import {
  DEPLOY_FILE,
  type DeployFile,
  parseDeployFile,
  previewOptionsOf,
} from '../domain/deploy-file.js';
import type { IPreviewDeployer } from '../ports/PreviewDeployer.port.js';

// `_rogo/deploy.yaml` in a worktree; an unreadable or missing file is absent. Missing is the
// expected absence (`isAbsence`); one that is there but cannot be read reads as absent too, as it
// always has — its callers (the lease, the cleanup) decide on "absent" — but says so with its
// error (run-logging 7.6).
export async function readDeployFileAt(worktreePath: string): Promise<DeployFile> {
  const raw = await readFile(path.join(worktreePath, DEPLOY_FILE), 'utf8').catch(
    (error: unknown) => {
      if (!isAbsence(error, ['ENOENT']))
        getLogger().warn({ err: error, file: DEPLOY_FILE }, 'preview.deploy_file.unreadable');
      return null;
    },
  );
  return parseDeployFile(raw);
}

export type PreviewStopOutcome =
  | { kind: 'no_deploy_file' }
  | { kind: 'invalid_deploy_file'; reason: string }
  | { kind: 'no_stop' }
  | { kind: 'no_repository' }
  | { kind: 'stopped'; command: string; outputTail: string }
  | { kind: 'stop_failed'; command: string; exitCode: number; outputTail: string }
  | { kind: 'stop_errored'; error: string };

export interface PreviewStopDeps {
  previewDeployer: Pick<IPreviewDeployer, 'stop'>;
  repositories: Pick<IRepositoryService, 'findById'>;
}

// The CR facts a `stop` is run with — the same ones its deploy got.
export interface PreviewStopTarget {
  worktreePath: string;
  repositoryId: string;
  crNumber: number;
  crSlug: string;
  branch: string;
}

export async function runPreviewStop(
  deps: PreviewStopDeps,
  target: PreviewStopTarget,
): Promise<PreviewStopOutcome> {
  const file = await readDeployFileAt(target.worktreePath);
  if (file.kind === 'absent') return { kind: 'no_deploy_file' };
  if (file.kind === 'invalid') return { kind: 'invalid_deploy_file', reason: file.reason };
  const stop = file.settings.stop;
  if (stop === undefined) return { kind: 'no_stop' };
  try {
    const repo = await deps.repositories.findById(target.repositoryId);
    if (!repo) return { kind: 'no_repository' };
    const result = await deps.previewDeployer.stop(
      target.worktreePath,
      previewOptionsOf(file.settings, stop, {
        crNumber: target.crNumber,
        crSlug: target.crSlug,
        branch: target.branch,
        repoName: repo.name,
      }),
    );
    // The outcome is logged by the caller (`cleanup.preview.*`, `preview.failed_deploy.*`).
    if (result.exitCode === 0) {
      return { kind: 'stopped', command: result.command, outputTail: result.outputTail };
    }
    return {
      kind: 'stop_failed',
      command: result.command,
      exitCode: result.exitCode,
      outputTail: result.outputTail,
    };
  } catch (error) {
    // The caller logs the message; the error's stack and cause are this line's.
    getLogger().warn({ err: error }, 'preview.stop.errored');
    return { kind: 'stop_errored', error: errorMessage(error) };
  }
}
