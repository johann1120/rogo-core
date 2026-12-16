// Which Rogo instance this is and how its running build compares with the images rogo-admin has
// built (_plans/deploy-instances.md, 3.2-3.3), for `GET /api/deployment`.
//
// It reads the snapshot the admin wrote onto the box through DeploymentSnapshotReader — a file,
// never a call (Security boundary) — and adds what only this instance knows: what it runs.
// "Running here" comes from this api's own DEPLOY_SHA and the SHA the web server passes for
// itself, never from the snapshot, so the file never claims what the containers are.
//
//   - The name is ROGO_INSTANCE_NAME, else ROGO_STACK (`rogo-local`): shown with no snapshot.
//   - A working tree (DEPLOY_SHA not a full SHA) claims no image and has no comparison. A local
//     instance (the snapshot's role `local`) is a working tree even when its DEPLOY_SHA is a full
//     revision; then that revision is compared ("unless an actual revision is supplied").
//   - Missing, unreadable, malformed, another instance's or stale: `unavailable`, never a false
//     up-to-date claim. A stale snapshot's rows are still listed.
//   - api and web on different builds: `unknown`, both reported, neither row is "Running here".
//   - A running build the snapshot has no row of (a legacy or unknown image) stays visible as a
//     row with no build id.
//   - Paging is local, over the snapshot's rows in its order (newest position first); the
//     running rows are kept visible off the page, whatever the page and the tracks filter.
//   - Not a readiness check: nothing here can make the system `degraded` or `down`.

import type {
  DeploymentImageRow,
  DeploymentInfo,
  DeploymentQuery,
  DeploymentRunningPart,
  DeploymentStatus,
  DeploymentUnavailableReason,
} from '@rogo/api-schemas';
import type { Logger } from 'pino';

import type { DeploymentSnapshotReader } from './DeploymentSnapshotReader.port.js';
import {
  type DeploymentSnapshot,
  isFullSha,
  type SnapshotRead,
  type SnapshotRow,
} from './snapshot.js';

export interface DeploymentInfoConfig {
  // ROGO_INSTANCE_ID / ROGO_INSTANCE_NAME, as the deployer handed them to the containers.
  readonly instanceId: string | undefined;
  readonly instanceName: string | undefined;
  // ROGO_STACK: the compose project, the name when none is configured.
  readonly stack: string;
  // This api's DEPLOY_SHA.
  readonly deploySha: string;
  // ROGO_DEPLOYMENT_STALE_SECONDS, in ms.
  readonly staleAfterMs: number;
}

export interface DeploymentInfoOptions {
  readonly now?: () => Date;
  readonly logger?: Pick<Logger, 'warn'>;
}

const SHORT_SHA = 7;

interface Running {
  readonly apiSha: string | null;
  readonly webSha: string | null;
  readonly webReported: boolean;
  readonly mixed: boolean;
}

export class DeploymentInfoService {
  private readonly now: () => Date;
  private readonly logger: Pick<Logger, 'warn'> | undefined;
  // The last problem logged, so a shell polling a broken file logs it once, not every request.
  private lastLogged: string | null = null;

  constructor(
    private readonly reader: DeploymentSnapshotReader,
    private readonly config: DeploymentInfoConfig,
    options: DeploymentInfoOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger;
  }

  async read(query: DeploymentQuery): Promise<DeploymentInfo> {
    const running = this.running(query.webSha);
    const read = await this.reader.read();
    const { snapshot, problem } = this.usable(read);
    this.logProblem(read, problem);

    const workingTree = running.apiSha === null || snapshot?.instance.role === 'local';
    const rows = (snapshot?.images ?? []).map((row) => toRow(row, running));
    const known = running.apiSha !== null && rows.some((row) => row.sha === running.apiSha);

    const listed = query.tracks === 'own' ? rows.filter((row) => row.eligible) : rows;
    const start = (query.page - 1) * query.size;
    const pageRows = listed.slice(start, start + query.size);
    const onPage = new Set(pageRows.map((row) => row.sha));
    const runningOffPage = [
      ...rows.filter((row) => row.runningAs.length > 0 && !onPage.has(row.sha)),
      ...unknownRunningRows(rows, running),
    ];

    const comparison = compare(snapshot, problem, running, rows);
    return {
      instance: {
        name: this.config.instanceName ?? this.config.stack,
        nameSource: this.config.instanceName === undefined ? 'stack' : 'config',
        id: this.config.instanceId ?? snapshot?.instance.id ?? null,
        role: snapshot?.instance.role ?? null,
        track: snapshot?.instance.track ?? null,
      },
      workingTree,
      running: { ...running, known },
      status: comparison.status,
      unavailableReason: comparison.reason,
      target: comparison.target,
      lastDeploy: snapshot === null ? null : { ...snapshot.deployed },
      images: pageRows,
      runningOffPage,
      page: {
        number: query.page,
        size: query.size,
        total: listed.length,
        hasMore: start + query.size < listed.length,
      },
      tracks: query.tracks,
      writtenAt: snapshot?.writtenAt ?? null,
      stale: problem === 'stale_snapshot',
    };
  }

  private running(webShaParam: string | undefined): Running {
    const apiSha = fullShaOrNull(this.config.deploySha);
    const webReported = webShaParam !== undefined;
    const webSha = webReported ? fullShaOrNull(webShaParam) : null;
    return { apiSha, webSha, webReported, mixed: webReported && apiSha !== webSha };
  }

  // The snapshot rows may be shown from (`snapshot`), and why no comparison is claimed
  // (`problem`). Another instance's snapshot is not shown at all: its eligibility is not ours.
  private usable(read: SnapshotRead): {
    snapshot: DeploymentSnapshot | null;
    problem: DeploymentUnavailableReason | null;
  } {
    switch (read.kind) {
      case 'missing': {
        return { snapshot: null, problem: 'no_snapshot' };
      }
      case 'unreadable': {
        return { snapshot: null, problem: 'unreadable_snapshot' };
      }
      case 'malformed': {
        return { snapshot: null, problem: 'malformed_snapshot' };
      }
      case 'ok': {
        const { instanceId, instanceName } = this.config;
        const named = read.snapshot.instance;
        if (
          (instanceId !== undefined && named.id !== instanceId) ||
          (instanceName !== undefined && named.name !== instanceName)
        ) {
          return { snapshot: null, problem: 'instance_mismatch' };
        }
        const age = this.now().getTime() - Date.parse(read.snapshot.writtenAt);
        return {
          snapshot: read.snapshot,
          problem: age > this.config.staleAfterMs ? 'stale_snapshot' : null,
        };
      }
    }
  }

  private logProblem(read: SnapshotRead, problem: DeploymentUnavailableReason | null): void {
    const worth =
      problem === 'unreadable_snapshot' ||
      problem === 'malformed_snapshot' ||
      problem === 'instance_mismatch';
    const detail = 'detail' in read ? read.detail : '';
    const key = worth ? `${problem}:${detail}` : null;
    if (key === null || key === this.lastLogged) {
      this.lastLogged = key;
      return;
    }
    this.lastLogged = key;
    this.logger?.warn(
      {
        problem,
        ...('detail' in read ? { detail: read.detail } : {}),
        ...(read.kind === 'ok'
          ? {
              snapshotInstance: read.snapshot.instance.name,
              configuredInstance: this.config.instanceName ?? null,
            }
          : {}),
      },
      'deployment.snapshot_unusable',
    );
  }
}

function fullShaOrNull(value: string): string | null {
  const lower = value.toLowerCase();
  return isFullSha(lower) ? lower : null;
}

function runningAs(sha: string, running: Running): DeploymentRunningPart[] {
  const parts: DeploymentRunningPart[] = [];
  if (running.apiSha === sha) parts.push('api');
  if (running.webSha === sha) parts.push('web');
  return parts;
}

function toRow(row: SnapshotRow, running: Running): DeploymentImageRow {
  const parts = runningAs(row.sha, running);
  return {
    buildId: row.buildId,
    sha: row.sha,
    shortSha: row.sha.slice(0, SHORT_SHA),
    subject: row.subject,
    summary: row.summary,
    builtAt: row.builtAt,
    position: row.position,
    eligible: row.eligible,
    latestEligible: row.latestEligible,
    runningHere: !running.mixed && parts.includes('api'),
    runningAs: parts,
    instances: [...row.instances],
  };
}

// A build this instance runs that the snapshot has no row of: shown as it is, a legacy or unknown
// image, never left out.
function unknownRunningRows(
  rows: readonly DeploymentImageRow[],
  running: Running,
): DeploymentImageRow[] {
  const shas = [running.apiSha, running.webSha].filter(
    (sha, i, all): sha is string => sha !== null && all.indexOf(sha) === i,
  );
  return shas
    .filter((sha) => !rows.some((row) => row.sha === sha))
    .map((sha) => {
      const parts = runningAs(sha, running);
      return {
        buildId: null,
        sha,
        shortSha: sha.slice(0, SHORT_SHA),
        subject: null,
        summary: null,
        builtAt: null,
        position: null,
        eligible: false,
        latestEligible: false,
        runningHere: !running.mixed && parts.includes('api'),
        runningAs: parts,
        instances: [],
      };
    });
}

interface Comparison {
  readonly status: DeploymentStatus;
  readonly reason: DeploymentUnavailableReason | null;
  readonly target: DeploymentImageRow | null;
}

function compare(
  snapshot: DeploymentSnapshot | null,
  problem: DeploymentUnavailableReason | null,
  running: Running,
  rows: readonly DeploymentImageRow[],
): Comparison {
  // No revision: nothing to compare, whatever the file says.
  if (running.apiSha === null) return unavailable('working_tree');
  if (snapshot === null || problem !== null) return unavailable(problem ?? 'no_snapshot');

  const latest = rows.find((row) => row.latestEligible) ?? null;
  if (running.mixed) return { status: 'unknown', reason: null, target: latest };

  // What the admin compared is what runs: its answer stands, divergence included.
  if (snapshot.deployed.sha === running.apiSha) {
    const target = snapshot.update.target;
    return {
      status: snapshot.update.state,
      reason: null,
      target:
        target === null
          ? null
          : (rows.find((row) => row.sha === target.sha) ?? toRow(target, running)),
    };
  }

  // Something else runs than the admin last deployed (a deploy by hand, a rollback it did not
  // record): place it among the rows, or say it cannot be placed.
  const here = rows.find((row) => row.sha === running.apiSha);
  if (here === undefined) return { status: 'unknown', reason: null, target: latest };
  if (here.latestEligible) return { status: 'current', reason: null, target: here };
  if (
    here.eligible &&
    typeof latest?.position === 'number' &&
    here.position !== null &&
    latest.position > here.position
  ) {
    return { status: 'update_available', reason: null, target: latest };
  }
  return { status: 'unknown', reason: null, target: latest };
}

function unavailable(reason: DeploymentUnavailableReason): Comparison {
  return { status: 'unavailable', reason, target: null };
}

let _service: DeploymentInfoService | undefined;

export function registerDeploymentInfo(service: DeploymentInfoService): void {
  _service = service;
}

export function getDeploymentInfo(): DeploymentInfoService {
  if (!_service) throw new Error('DeploymentInfoService not wired. Call wireApiPorts() first.');
  return _service;
}

export function resetDeploymentInfo(): void {
  _service = undefined;
}
