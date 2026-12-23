// preview_deploy handler. Runs the deploy command a repo commits to
// `_rogo/deploy.yaml` (config-as-code, same convention as `_rogo/policy.yaml`
// — versioned with the code, reviewable in a PR, discoverable without an API
// call) via IPreviewDeployer, and records the preview URL it printed. Absent
// config is a skip, not a failure — same posture as local_verification on a
// repo with no package.json (preview-deploy plan, Phase 1; moved off
// `repository.settings.deploy` per operator direction 2026-09-08).
// The file's shape, and the slot and env every run gets, are
// `core/domain/deploy-file.ts`'s: the CR's worktree cleanup reads the same file
// for its `stop`.
//
// Paths derive from the server-issued worktree root, not user input — the
// security/fs lint is noise here, same posture as `area-map.ts`.
/* eslint-disable security/detect-non-literal-fs-filename */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { errorMessage } from '@rogo/api-schemas/primitives';

import type { AgentContext, AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { getLogger } from '../../../../logger.js';
import { absentOn } from '../../../../shared/core/domain/absent-on.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import {
  DEPLOY_FILE,
  type DeployFile,
  parseDeployFile,
  previewOptionsOf,
} from '../../../core/domain/deploy-file.js';
import type { IPreviewDeployer } from '../../../core/ports/PreviewDeployer.port.js';

// Absent only when the file is not there (run-logging 7.6): a file that is there but cannot be
// read throws, and the handler fails on it — never a "not deployed" skip.
async function readDeployFile(worktreePath: string): Promise<DeployFile> {
  const raw = await readFile(path.join(worktreePath, DEPLOY_FILE), 'utf8').catch(
    (error: unknown) => {
      absentOn(error, ['ENOENT']);
      return null;
    },
  );
  return parseDeployFile(raw);
}

function failed(errorMessage: string): AgentResult {
  return { status: 'failed', outputData: null, artifacts: [], errorMessage };
}

function skippedResult(reason: string): AgentResult {
  getLogger().info({ skipped: reason }, 'preview.deploy.skipped');
  return {
    status: 'success',
    outputData: {
      shape: 'system_result',
      summary: 'not deployed',
      previewUrl: null,
      command: null,
      exitCode: null,
      outputTail: '',
      skipped: reason,
    },
    artifacts: [],
  };
}

export async function previewDeployHandler(
  context: AgentContext,
  deployer: IPreviewDeployer,
): Promise<AgentResult> {
  let read: DeployFile;
  try {
    read = await readDeployFile(context.worktreePath);
  } catch (error) {
    getLogger().warn({ err: error, file: DEPLOY_FILE }, 'preview.deploy_file.unreadable');
    return failed(`preview_deploy: ${DEPLOY_FILE} could not be read: ${errorMessage(error)}`);
  }
  if (read.kind === 'absent') return skippedResult(`no ${DEPLOY_FILE}`);
  if (read.kind === 'invalid') {
    getLogger().warn({ reason: read.reason, file: DEPLOY_FILE }, 'preview.deploy_file.invalid');
    return failed(`preview_deploy: ${read.reason}`);
  }

  const command = read.settings.command;
  if (command === undefined) return skippedResult(`${DEPLOY_FILE} names no command`);

  const opts = previewOptionsOf(read.settings, command, {
    crNumber: context.changeRequestNumber,
    crSlug: context.changeRequestSlug,
    branch: context.changeRequestBranch,
    repoName: context.repositoryName,
  });

  const startedAt = Date.now();
  const result = await deployer.deploy(context.worktreePath, opts);
  const durationMs = Date.now() - startedAt;
  if (result.skipped !== undefined) return skippedResult(result.skipped);
  if (result.previewUrl === null) {
    getLogger().warn(
      {
        command: result.command,
        exitCode: result.exitCode,
        durationMs,
        evidence: failureEvidence(result.outputTail),
      },
      'preview.deploy.no_url',
    );
    return failed(
      `preview_deploy: deploy command produced no PREVIEW_URL= line (exit ${String(result.exitCode)})\n${result.outputTail}`,
    );
  }

  getLogger().info(
    {
      command: result.command,
      exitCode: result.exitCode,
      previewUrl: result.previewUrl,
      durationMs,
    },
    'preview.deploy.deployed',
  );
  return {
    status: 'success',
    outputData: {
      shape: 'system_result',
      summary: `deployed at ${result.previewUrl}`,
      previewUrl: result.previewUrl,
      command: result.command,
      exitCode: result.exitCode,
      outputTail: result.outputTail,
    },
    artifacts: [],
  };
}
