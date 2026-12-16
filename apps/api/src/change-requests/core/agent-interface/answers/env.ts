// The renderers of the two environment answers (_plans/mvp-rework/14-skills-for-my-sessions.md, "The
// seven skills"): `answer_env` (what is deployed, can it work, the subscription slots, and the
// deployed commit against the edit clone's `origin/develop` / `origin/main` as last fetched) and
// `answer_waiting` (what waits for a person, what is in flight). Pure, as `cr.ts`; transport-neutral
// (model-step-tools 10.1): the editor bridge hands in its clone's Git facts, a conversation none.
//
// The deployed commit is labelled `short · date · summary` when the instance's image history has a
// build of it (_plans/central-admin/second-prod-instance-and-demo-repo.md, 4.3): the date the image
// was built, the admin's short description. Without one — no snapshot, a commit it never built, an
// api that does not offer the read — the line is the bare short SHA, as before.

import type {
  CrSummary,
  DeployedResult,
  DeploymentResult,
  ListCrsResult,
  SubscriptionsListResult,
  SystemStatusReport,
  WhatsWaitingResult,
} from '@rogo/api-schemas';

import { type AnswerContext, block, line, minute, NONE, row } from './block.js';

// The deployed commit against one branch of the edit clone, as last fetched (no fetch).
export interface BranchFacts {
  readonly branch: string;
  // The branch's head, short; null when the clone has no such ref.
  readonly head: string | null;
  // Whether the deployed commit is in the branch; null when it cannot be told (an unknown commit).
  readonly contains: boolean | null;
}

export interface GitFacts {
  // The edit clone the bridge runs from, which the block names.
  readonly clone: string;
  readonly branches: readonly BranchFacts[];
}

export interface EnvReads {
  // Null when the person is not offered the tool (a Rogo-wide read).
  deployed: DeployedResult | null;
  // The instance's image history (`deployment`); null when the person is not offered it, as on an
  // api from before the read.
  deployment: DeploymentResult | null;
  status: SystemStatusReport | null;
  subscriptions: SubscriptionsListResult | null;
  // The edit clone's branches; null where no clone is read (a conversation in the api).
  git: GitFacts | null;
}

const short = (sha: string): string => (/^[0-9a-f]{7,40}$/.test(sha) ? sha.slice(0, 7) : sha);

// `1d6a1aa · 2026-10-30 · <summary>`: the deployed commit as the image history knows it — the
// build's date (UTC) and its summary, when it has them — else the short SHA alone.
function deployedLabel(sha: string, deployment: DeploymentResult | null): string {
  const lower = sha.toLowerCase();
  const rows = [...(deployment?.images ?? []), ...(deployment?.runningOffPage ?? [])];
  // A row with no build id is a running image the history has no build of: nothing to label.
  const built = rows.find((r) => r.buildId !== null && r.sha.startsWith(lower));
  const builtAt = built?.builtAt ?? null;
  if (builtAt === null) return short(sha);
  const summary = built?.summary ?? null;
  return [short(sha), builtAt.slice(0, 10), ...(summary === null ? [] : [summary])].join(' · ');
}

function branchWords(facts: BranchFacts): string {
  if (facts.head === null) return `${facts.branch}: no such branch in the clone`;
  const at = `${facts.branch} at ${facts.head}`;
  if (facts.contains === null) return `${at}, the deployed commit not known here`;
  return `${at}, ${facts.contains ? 'holds' : 'does not hold'} the deployed commit`;
}

function slotWords(s: SubscriptionsListResult['subscriptions'][number]): string {
  const parts = [
    s.loggedIn ? 'logged in' : 'not logged in',
    s.enabled ? 'enabled' : 'disabled',
    `${String(s.leases.length)} of ${String(s.maxConcurrent)} leased`,
  ];
  if (s.cooldown !== null)
    parts.push(`cooling down until ${minute(s.cooldown.until)} (${s.cooldown.reason})`);
  for (const w of s.usage?.windows ?? []) {
    parts.push(
      `${w.name} ${String(Math.round(w.usedPercent))}% used, resets ${minute(w.resetsAt)}`,
    );
  }
  return parts.join(', ');
}

export function renderEnv(reads: EnvReads, ctx: AnswerContext): string {
  const { deployed, deployment, status, subscriptions, git } = reads;
  const body = [
    line(
      'deployed',
      deployed === null
        ? 'not offered to you (rogo.view)'
        : `${deployedLabel(deployed.deploySha, deployment)} (queue ${deployed.taskQueue}, api ${deployed.apiVersion})`,
    ),
    ...(git === null
      ? [line('clone', 'not read here (no edit clone)')]
      : [
          line('clone', `${git.clone} (as last fetched)`),
          ...git.branches.map((b) => line(b.branch.replace(/^origin\//, ''), branchWords(b))),
        ]),
    line('status', status === null ? NONE : status.status),
    ...(status?.checks ?? []).map((c) =>
      row(
        c.passed ? 'ok  ' : 'FAIL',
        c.id,
        c.blocking ? '(blocking)' : '',
        c.passed || c.detail === undefined ? '' : c.detail,
      ),
    ),
    subscriptions === null || subscriptions.subscriptions.length === 0
      ? line('slots', NONE)
      : 'slots:',
    ...(subscriptions?.subscriptions ?? []).map((s) => row(s.harness, slotWords(s))),
  ];
  return block('env-now', ctx, null, body);
}

// ── answer_waiting ──

export interface WaitingReads {
  waiting: WhatsWaitingResult;
  inFlight: ListCrsResult;
}

function summaryRow(cr: CrSummary): string {
  return row(
    cr.displayNumber,
    cr.status,
    cr.cause?.kind ?? cr.state,
    `since ${minute(cr.since)}`,
    cr.nextAction.tool === null ? '' : `next ${cr.nextAction.tool}`,
    cr.title,
  );
}

function inFlightWords(total: number, counts: string, truncated: boolean): string {
  const by = counts === '' ? '' : ` (${counts})`;
  return `${String(total)}${by}${truncated ? ', listed in part' : ''}`;
}

export function renderWaiting(reads: WaitingReads, ctx: AnswerContext): string {
  const { waiting, inFlight } = reads;
  const byState = new Map<string, number>();
  for (const cr of inFlight.changeRequests) byState.set(cr.state, (byState.get(cr.state) ?? 0) + 1);
  const counts = [...byState]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([state, n]) => `${String(n)} ${state}`)
    .join(', ');
  const body = [
    line('yours', String(waiting.changeRequests.length)),
    ...waiting.changeRequests.map((cr) => summaryRow(cr)),
    line('in flight', inFlightWords(inFlight.total, counts, inFlight.truncated)),
    ...inFlight.changeRequests.filter((cr) => cr.state !== 'yours').map((cr) => summaryRow(cr)),
  ];
  return block('waiting-now', ctx, null, body);
}
