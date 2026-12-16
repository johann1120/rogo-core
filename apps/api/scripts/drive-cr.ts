// Drive a change request end-to-end against the real-GitHub manual rig
// (rogo-mvp-test by default): create a CR (or attach to an in-flight one),
// start its workflow, stream every state transition, auto-resolve interactive
// tickets with honest templated artifacts (design.md / plan.yaml land in the
// worktree so downstream headless agents review real content), and exit green
// only when the CR reaches `completed` WITH a PR on GitHub.
//
// Prep first with /manual-test-ready (stack, funnel, webhook, git auth). Then:
//
//   docker compose exec -T -e NODE_OPTIONS= api pnpm --filter @rogo/api exec \
//     tsx scripts/drive-cr.ts [--attach <crId>] [--repo rogo-mvp-test] [--timeout-min 40]
//
// or from the host: `pnpm cr:drive [-- --attach <crId>]`.
//
// A drive never moves the branch it targets: the CR it creates says
// `autoMerge: false`, so cr_closer pushes the branch and opens the PR and
// stops. The PR is left open for a person to read, merge or close.
//
// Verdicts (JSON on the last line):
//   PR_OPENED       → CR completed; PR opened, not merged — the success verdict
//   PR_MERGED       → CR completed but the PR was merged: the no-merge flag was
//                     ignored — exit 1 for a CR this drive created (an attached
//                     CR keeps whatever its row says, so PR_MERGED is fine there)
//   COMPLETED_NO_PR → CR completed with no PR (zero commits ahead) — exit 1
//   FAILED | CANCELLED | TIMEOUT → exit 1
//
// Interactive tickets are resolved via the same HTTP human-loop entry the UI
// uses (POST /change-requests/:id/tickets/:ticketId/resolve) — reviewer
// activities get `approved`, producer activities get `completed`. Headless and
// system activities run for real; this script never touches them.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { currentRunSnapshot } from './current-run-snapshot.js';

interface CrRow {
  id: string;
  crNumber: number;
  slug: string;
  title: string;
  status: string;
  prUrl: string | null;
  // undefined when the api predates the column — "the flag was not taken".
  autoMerge: boolean | undefined;
}

interface ActivityRecordLite {
  id?: string;
  activityType: string;
  status: string;
  // The run it is placed in; null for the intake and a legacy record.
  runId?: string | null;
  outputData?: Record<string, unknown> | null;
}

interface OpenTicket {
  id: string;
  activityType: string;
  status: string;
  phaseId: string | null;
  worktreePath: string;
  crNumber: number;
  crSlug: string;
}

interface PhaseEntry {
  phase: {
    id: string;
    phaseNumber: number;
    phaseName: string;
    status: string;
    commitSha?: string | null;
  };
  activityRecords: ActivityRecordLite[];
}

interface SnapshotData {
  changeRequest: CrRow;
  // The change request's current run (absent from an api before run history).
  currentRunId?: string | null;
  crActivityRecords: ActivityRecordLite[];
  openTickets: OpenTicket[];
  phases?: PhaseEntry[];
}

const API_BASE = process.env['ROGO_API_URL'] ?? 'http://localhost:4500/api';
const POLL_MS = 5000;

function parse(): { attach?: string; repo: string; timeoutMin: number } {
  const { values } = parseArgs({
    options: {
      attach: { type: 'string' },
      repo: { type: 'string' },
      'timeout-min': { type: 'string' },
    },
  });
  return {
    ...(values.attach !== undefined && { attach: values.attach }),
    repo: values.repo ?? 'rogo-mvp-test',
    timeoutMin: Number(values['timeout-min'] ?? '40'),
  };
}

function now(): string {
  return new Date().toTimeString().slice(0, 8);
}

function log(line: string): void {
  console.log(`${now()} ${line}`);
}

async function api<T>(route: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${route}`, {
    headers: { 'content-type': 'application/json' },
    ...init,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${init?.method ?? 'GET'} ${route} → ${String(res.status)}: ${body}`);
  }
  return (await res.json()) as T;
}

// ── interactive-ticket auto-resolution ─────────────────────────────────────

function isReviewer(activityType: string): boolean {
  return /review/i.test(activityType);
}

function docsDir(t: OpenTicket): string {
  return path.join(
    t.worktreePath,
    '_rogo',
    'change-requests',
    `CR-${String(t.crNumber)}-${t.crSlug}`,
  );
}

async function readRequirements(t: OpenTicket): Promise<string> {
  try {
    // Path is server-derived (worktreePath from the ticket row), not user input.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    return await readFile(path.join(docsDir(t), 'requirements.md'), 'utf8');
  } catch {
    return '(requirements.md not found in worktree)';
  }
}

// Producer steps write a real doc into the worktree BEFORE the verdict, so the
// headless review gates that follow have actual content to review.
async function writeArtifact(t: OpenTicket): Promise<string | null> {
  const requirements = await readRequirements(t);
  let file: string | null = null;
  let content = '';

  switch (t.activityType) {
    case 'solution_architect': {
      file = 'design.md';
      content = `# Design — CR-${String(t.crNumber)}\n\n## Requirements (verbatim)\n\n${requirements}\n\n## Approach\n\nImplement exactly what \`requirements.md\` specifies, as the smallest possible\ndiff. No refactoring, no drive-by changes, no new dependencies.\n\n## Acceptance check\n\nEvery bullet in the requirements is satisfied verbatim, and \`git diff\` against\nthe target branch touches only the files the requirements name.\n`;
      break;
    }
    case 'release_planner': {
      file = 'plan.yaml';
      content = `version: 1\ncr: CR-${String(t.crNumber)}\nsummary: Apply requirements.md per design.md as a minimal diff.\nstatus: planned\nphases:\n  - id: P1\n    title: Implement the change\n    status: pending\n    satisfies: []\n    files: []\n    beyondCode: []\n    steps:\n      - id: S1\n        title: Apply requirements.md per design.md\n        does:\n          - Make the specified edit and verify the acceptance check.\n        files: []\n        doneMeans:\n          - Every requirement bullet is satisfied and git diff touches only the named files.\n        after: []\n        status: pending\n`;
      break;
    }
    case 'phase_planner': {
      file = 'phase-plan.md';
      content = `# Phase plan — CR-${String(t.crNumber)}\n\nOne step: implement \`requirements.md\` per \`design.md\` as a minimal diff, then\nrun the acceptance check (all requirement bullets satisfied, no unrelated\nchanges in \`git diff\`).\n`;
      break;
    }
    default: {
      return null; // triages/reviews: the verdict comments are the record
    }
  }

  const dir = docsDir(t);
  // Paths are server-derived (worktree + fixed doc names), not user input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  await mkdir(dir, { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  await writeFile(path.join(dir, file), content, 'utf8');
  return file;
}

function verdictFor(activityType: string): { outcome: string; comments: string } {
  if (isReviewer(activityType)) {
    return {
      outcome: 'approved',
      comments:
        'Auto-driven review (drive-cr harness): the produced artifact restates the requirements verbatim and the diff is scoped to them. Approved.',
    };
  }
  const byType = new Map<string, string>([
    [
      'design_triage',
      'Auto-driven (drive-cr harness): no substantive design surface; a minimal design note suffices. Proceed.',
    ],
    [
      'solution_architect',
      'Auto-driven (drive-cr harness): design.md written to the CR docs folder.',
    ],
    [
      'release_planner',
      'Auto-driven (drive-cr harness): plan.yaml written to the CR docs folder (one phase).',
    ],
    [
      'phase_planner',
      'Auto-driven (drive-cr harness): phase-plan.md written to the CR docs folder.',
    ],
  ]);
  return {
    outcome: 'completed',
    comments:
      byType.get(activityType) ??
      `Auto-driven (drive-cr harness): ${activityType} completed with default handling — no specific template for this activity type.`,
  };
}

// ── main ───────────────────────────────────────────────────────────────────

const { attach, repo: repoFilter, timeoutMin } = parse();

let crId: string;

if (attach === undefined) {
  const { data: repos } = await api<{ data: { id: string; clonePath: string | null }[] }>(
    '/repositories',
  );
  const repo = repos.find((r) => (r.clonePath ?? '').includes(repoFilter));
  if (!repo) {
    console.error(
      `no repository with clonePath containing "${repoFilter}" — see /manual-test-ready step 2`,
    );
    process.exit(1);
  }
  const stamp = new Date().toISOString();
  // Made with its intake result (`/dev/change-requests`, the Null intake's
  // minimal assessment): from stage 2's chunk 4c a CR starts only with one,
  // and its run begins at design triage — no request_intake ticket to resolve.
  const { data: cr } = await api<{ data: CrRow }>('/dev/change-requests', {
    method: 'POST',
    body: JSON.stringify({
      repositoryId: repo.id,
      title: `Pipeline drive ${stamp}`,
      description:
        'Automated end-to-end pipeline drive (drive-cr harness): exercises interactive tickets, headless agents, and PR integration.',
      requirements: `# Pipeline drive ${stamp}\n\nIn \`README.md\`, ensure there is a \`## Status\` section (create it at the end of\nthe file if missing) containing exactly:\n\n- The sentence: \`This repository is used for end-to-end testing of the Rogo pipeline.\`\n- A line \`Last verified: ${stamp}\` — replace any existing \`Last verified:\` line.\n\nDo not change anything else in the repository. No code changes, no new\ndependencies, no CI changes.`,
      // A drive opens a PR; it never merges into the branch it targets.
      autoMerge: false,
    }),
  });
  crId = cr.id;
  log(`created CR-${String(cr.crNumber)} (${crId})`);
  if (cr.autoMerge !== false) {
    console.error(
      `CR-${String(cr.crNumber)} came back with autoMerge=${JSON.stringify(cr.autoMerge)} — the api did not take the no-merge flag; not starting`,
    );
    process.exit(2);
  }
} else {
  crId = attach;
  log(`attaching to CR ${crId}`);
}

// Start if still draft (attach mode may join an already-running CR).
{
  const { data } = await api<{ data: SnapshotData }>(`/change-requests/${crId}/snapshot`);
  if (data.changeRequest.status === 'draft') {
    // The dev start: exempt from the overlap hold (functional-area-hierarchy 1.8, 5.3) — the
    // driver starts whatever else is open on the rig.
    const started = await api<{ workflowId: string; correlationId: string }>(
      `/dev/change-requests/${crId}/start`,
      { method: 'POST' },
    );
    log(`workflow started: ${started.workflowId} (correlation ${started.correlationId})`);
  } else {
    log(`CR already ${data.changeRequest.status} — driving from here`);
  }
}

const deadline = Date.now() + timeoutMin * 60_000;
const seenActivities = new Set<string>();
const seenPhases = new Set<string>();
const resolvedTickets = new Set<string>();
let lastStatus = '';
let finalSnapshot: SnapshotData | null = null;

while (Date.now() < deadline) {
  let snap: SnapshotData;
  try {
    const res = await api<{ data: SnapshotData }>(`/change-requests/${crId}/snapshot`);
    // Every record this loop reads — progress, closer, asserts — is the current run's.
    snap = currentRunSnapshot(res.data);
  } catch (error) {
    log(`snapshot fetch failed (transient?): ${errorMessage(error)}`);
    await sleep(POLL_MS);
    continue;
  }

  if (snap.changeRequest.status !== lastStatus) {
    log(`status: ${lastStatus === '' ? '(joined)' : lastStatus} → ${snap.changeRequest.status}`);
    lastStatus = snap.changeRequest.status;
  }
  for (const a of snap.crActivityRecords) {
    const key = `${a.id ?? a.activityType}:${a.status}`;
    if (!seenActivities.has(key)) {
      seenActivities.add(key);
      log(`activity ${a.activityType}: ${a.status}`);
    }
  }
  for (const p of snap.phases ?? []) {
    const key = `${p.phase.id}:${p.phase.status}`;
    if (!seenPhases.has(key)) {
      seenPhases.add(key);
      log(`phase ${String(p.phase.phaseNumber)} (${p.phase.phaseName}): ${p.phase.status}`);
    }
    for (const a of p.activityRecords) {
      const aKey = `${a.id ?? a.activityType}:${a.status}`;
      if (!seenActivities.has(aKey)) {
        seenActivities.add(aKey);
        log(`activity [phase ${String(p.phase.phaseNumber)}] ${a.activityType}: ${a.status}`);
      }
    }
  }

  if (['completed', 'failed', 'cancelled'].includes(snap.changeRequest.status)) {
    finalSnapshot = snap;
    break;
  }

  for (const t of snap.openTickets) {
    if (t.status !== 'pending' || resolvedTickets.has(t.id)) continue;
    try {
      const artifact = await writeArtifact(t);
      if (artifact !== null) log(`ticket ${t.activityType}: wrote ${artifact} to worktree`);
      const verdict = verdictFor(t.activityType);
      await api(`/change-requests/${crId}/tickets/${t.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify(verdict),
      });
      resolvedTickets.add(t.id);
      log(`ticket ${t.activityType}: resolved (${verdict.outcome})`);
    } catch (error) {
      const msg = errorMessage(error);
      if (msg.includes('TICKET_ALREADY_RESOLVED')) {
        resolvedTickets.add(t.id);
      } else {
        log(`ticket ${t.activityType}: resolve failed, will retry — ${msg}`);
      }
    }
  }

  await sleep(POLL_MS);
}

// ── verdict ────────────────────────────────────────────────────────────────

function emit(payload: Record<string, unknown>, code: number): never {
  console.log(JSON.stringify(payload, null, 2));
  process.exit(code);
}

if (finalSnapshot === null) {
  emit({ verdict: 'TIMEOUT', crId, lastStatus, minutes: timeoutMin }, 1);
}

const cr = finalSnapshot.changeRequest;
if (cr.status !== 'completed') {
  emit({ verdict: cr.status.toUpperCase(), crId, prUrl: cr.prUrl }, 1);
}

const closer = finalSnapshot.crActivityRecords.findLast((a) => a.activityType === 'cr_closer');
const merged = closer?.outputData?.['merged'] === true;
if (cr.prUrl === null) {
  emit({ verdict: 'COMPLETED_NO_PR', crId, note: 'zero commits ahead — nothing to integrate' }, 1);
}
// For a CR this drive created the row says autoMerge: false, so a merge means
// the flag was ignored somewhere between the api and cr_closer — red. An
// attached CR was created by someone else and keeps its own row's word.
const mergeForbidden = attach === undefined || cr.autoMerge === false;
emit(
  {
    verdict: merged ? 'PR_MERGED' : 'PR_OPENED',
    crId,
    crNumber: cr.crNumber,
    prUrl: cr.prUrl,
    autoMerge: cr.autoMerge,
    ...(closer?.outputData?.['mergeSha'] !== undefined &&
      closer.outputData['mergeSha'] !== null && { mergeSha: closer.outputData['mergeSha'] }),
    ...(merged &&
      mergeForbidden && { reason: 'PR merged although the CR row says autoMerge: false' }),
  },
  merged && mergeForbidden ? 1 : 0,
);
