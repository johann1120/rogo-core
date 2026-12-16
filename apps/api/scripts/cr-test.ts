// cr:test — automated FULL-pipeline PR test with real brains. Runs a predefined
// scenario through the real rig (rogo-mvp-test): files a Request for it, runs
// change request intake on it headless and approves the one CR it proposes
// (stage 2, chunk 4g), with EVERY agent-mode activity that would not run
// headless pinned to a headless agent for that CR alone (the intake carries
// the pins; approve writes them at the CR's scope — the rig's defaults, which
// keep the architect and the planner interactive for a person at the browser,
// are not touched), starts the workflow, and lets the real models run every
// step. A ticket still parks for an activity the scenario scripts a verdict
// for (those are pinned to the `human` agent), and for any interactive ticket
// that appears anyway the harness does exactly what a human at the browser
// would do — starts a REAL Claude session (Track B, in the api container's
// worktree) and submits the verdict once the session has produced its
// deliverable. At the end, predefined asserts are checked against reality:
// the CR row, the PR, the branch contents, the documents the steps wrote.
// NOTHING is faked — a session that fails or times out FAILS the run.
//
// A test never moves the branch it targets. The CR is created with
// `autoMerge: false` (the run refuses to start if the row says otherwise), so
// cr_closer pushes the branch and opens the PR but does not merge; every run
// asserts `target_branch_unmoved` (ls-remote before /start vs after), and the
// harness closes the PR it opened once the asserts have read it. The branch
// stays on origin for inspection.
//
//   pnpm cr:test                                   # default scenario (readme-status)
//   pnpm cr:test -- --scenario <repo>/<name>       # scripts/scenarios/<repo>/<name>.json
//   pnpm cr:test -- --scenario <name> --repo <repo>
//   pnpm cr:test -- --list                         # list scenarios, <repo>/<name>
//   pnpm cr:test -- --scenario X --from <step>     # instantiate the seed X@<step> and run
//   pnpm cr:test -- --scenario X --from latest     # resume from the furthest usable seed
//   pnpm cr:test -- --scenario X --from latest --no-drift   # ... refusing a seed that carries drift
//                                                  # only the steps after it (cr:test seeds)
//   pnpm cr:test -- --scenario X --seed            # also write a seed at every boundary
//                                                  # this run passes (existing seeds kept)
//   pnpm cr:test -- --scenario X --until <step>    # run to the boundary <step>, capture its
//                                                  # seed alone, cancel the CR: verdict CAPTURED
//   pnpm cr:test -- --scenario X --repin cr_intake # also wake these activities (the
//                                                  # scenario's `repin`, added to for this run)
//   pnpm cr:test -- --scenario X --producer <agent> --reviewer <agent>
//                                                  # run on these agents instead of the
//                                                  # scenario's `headless` pair (a model profile)
//   pnpm cr:test -- --scenario X --from <step> --stop-after detailed_design
//                                                  # park the run at that stop point, read it,
//                                                  # cancel the CR: verdict STOPPED, no asserts
//
//   pnpm cr:test -- --scenario X --agent solution_architect=<agent>
//                                                  # this activity on this agent (repeatable): a
//                                                  # model profile's per-activity handoff; it wins
//                                                  # over the scenario's `agents` (cr-test/pins.ts)
//   pnpm cr:test -- --scenario X ... --bench-run <id>
//                                                  # a bench's child: a `ROGO-BENCH` line for each
//                                                  # CR and intake as it is made, the run id in the
//                                                  # verdict (post-deploy-bench 3.4)
//
// `--until` and `--stop-after` are how `pnpm design:bench` (scripts/design-bench.ts) drives a
// scenario through the design steps only (design-levels-adoption 0.3).
//
// Verdict: the last thing printed is one JSON block { verdict: 'PASS' | 'FAIL' | 'CAPTURED' |
// 'STOPPED', ... }; a FAIL carries `reason` and, when it is typed, `cause` (a bench failure cause:
// regression, infrastructure, subscription_unavailable, …) and `step`. Exit 0 on PASS, CAPTURED and
// STOPPED, 1 on FAIL, 2 when refused before the run (cr-test/args.ts, cr-test/verdict.ts). Prep the
// rig with /manual-test-ready first.

import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { FailureClass } from '@rogo/api-schemas';
import { planFileSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { parse as parseYaml } from 'yaml';
import type { z } from 'zod';

import { parseGitHubSlug } from '../src/change-requests/core/domain/github-slug.js';
import type { WorkflowStepRow } from '../src/change-requests/core/domain/workflow.js';
import { barePath } from '../src/change-requests/core/domain/worktree-layout.js';
import {
  activityTypesOfStep,
  seedableBoundaries,
} from '../src/change-requests/core/seeds/boundaries.js';
import { chooseResumePoint } from '../src/change-requests/core/seeds/resume.js';
import { env } from '../src/env.js';
import { benchLine } from '../src/run-insights/core/bench/framework/protocol.js';
import { processGitExecution } from '../src/shared/infrastructure/git/GitExecution.js';
import { GitHubAppAuthProvider } from '../src/shared/infrastructure/git/GitHubAppAuthProvider.js';
import { SimpleGitService } from '../src/shared/infrastructure/git/SimpleGitService.js';
import { agentFlagsOf, argsRefusal, EXIT, parseCrTestArgs } from './cr-test/args.js';
import {
  type ActivityRow,
  type AgentRow,
  AgentUnavailableError,
  changeRequestScope,
  headlessAgentNamed,
  type PinTargets,
  pinTargetFor,
  runsHeadless,
} from './cr-test/pins.js';
import { blockedCauseOf, endEarly } from './cr-test/verdict.js';
import { renderTiming, timingReport } from './cr-timing.js';
import { currentRunSnapshot } from './current-run-snapshot.js';

// ── types ──────────────────────────────────────────────────────────────────

interface Scenario {
  name: string;
  title: string;
  description?: string;
  requirements: string;
  sessionTimeoutMin?: number;
  totalTimeoutMin?: number;
  // 'off' = the run must converge WITHOUT the GitHub push webhook — the
  // reconcile timer alone (git-derived done-ness). Precondition checked up
  // front: the api must answer the webhook with 501 (no secret configured);
  // run the stack with GITHUB_WEBHOOK_SECRET unset.
  webhook?: 'on' | 'off';
  // Which headless agents (by name) every agent-mode activity that would NOT
  // run headless on the target repository is pinned to for this CR —
  // producing activities to `producer`, reviewers to `reviewer`. Required: a
  // cr:test run is all-headless by policy, and the agent it runs on is stated
  // here, never inferred from whatever the rig happens to hold.
  headless: { producer: string; reviewer: string };
  // Activity types pinned to the scenario's producer/reviewer EVEN WHEN the
  // rig already runs them headless on some other agent. Explicit, never a
  // policy: the rig's local-model choice for a step stands unless the
  // scenario names that step here — e.g. reviewers a small local model
  // cannot get through the submit schema on.
  repin?: string[];
  // One named headless agent for one activity type, overriding the role-based
  // `producer`/`reviewer` choice above and waking the step even when it
  // already runs headless or sits on the null agent — the same licence
  // `repin` has, but pointing somewhere `repin` cannot reach.
  //
  // Why it exists: `repin` routes by ROLE, so a PRODUCING step a small local
  // model cannot get through the submit schema on lands right back on
  // `producer`. `solution_architect` is that step — qwen3-27b sends
  // `assumptions` as a JSON-encoded STRING instead of the discriminated union
  // (CR-6 and CR-7 on develop, 2026-09-21; CR-5 got it right, so it is flaky,
  // not impossible). The contract is deliberately NOT loosened for it
  // (`packages/api-schemas/src/change-requests/design/solution-design.ts`, the decision on
  // `designAssumptionsSchema`); that decision names this as the remedy —
  // "the answer is a better model for that step".
  //
  // Which row that may be is bounded by independence (`core/domain/
  // independence.ts`): the design reviews run on `headless.reviewer`, and the
  // same agent row cannot review its own design. Pinning the architect to the
  // DeepSeek row that also reviews made every design review fail on the spot
  // and the architect loop (CR-10 on develop, 2026-09-22). So the architect
  // takes the OTHER metered row, the OpenRouter Qwen3.8 Flash producer —
  // a different row and a different family from the reviewer, and not the
  // local 27B whose `assumptions` flake started this.
  agents?: Record<string, string>;
  // The operator's assurance-level pin for the CR this run creates
  // (review-levels). Stated when the rig cannot satisfy the level the triage
  // would derive — an L3 review needs a reviewer of a different model family
  // than the producer, and a rig with one capable family has none to offer.
  assuranceLevelPin?: 1 | 2 | 3;
  // A pending ticket whose activityType has an entry here is resolved via the
  // plain /resolve endpoint (scripted verdict, no session) — a human who
  // clicks first still wins (the resolve 409s and is treated as a no-op).
  // These activities are pinned to the `human` agent for this CR so a ticket
  // parks at all. Only activity types with a one-click contract (cr_reviewer)
  // or 'verdict'-kind deliverable (integration_review) can be resolved without
  // a submitted payload; anything else 400s. A system activity (phase_planner
  // among them) is never pinned: it runs on the system agent only.
  verdicts?: Record<string, 'approved' | 'rejected' | 'completed'>;
  asserts: {
    // `opened` = a PR exists AND the closer did not merge it. A cr:test run
    // never merges (the CR is created with autoMerge: false), so `merged` is
    // not a value this harness can assert, and `opened_or_merged` — which let
    // a conflicted, unmerged PR pass — is gone. Independent of this field,
    // every run asserts `target_branch_unmoved`.
    pr?: 'opened' | 'none';
    changedFilesOnly?: string[];
    // Prefix variant: an entry ending in '/' matches anything under it, else
    // it must match a changed file exactly.
    changedFilesUnder?: string[];
    branchFileContains?: Record<string, string>;
    docsExist?: string[];
    // Every step of every phase in `plan.yaml` reported `done`, in `after`
    // order (`plan-phases-and-steps.md` Phase 5). The ONLY proof a
    // low-intelligence headless developer actually followed the protocol
    // rather than submitting past it — read off the PR branch, not the DB.
    stepsAllDone?: boolean;
    // Documents that must NOT exist. The design stage routes around itself
    // for a trivial change (design-stage req §9), and "the design was
    // skipped" is only provable by the absence of its documents.
    docsAbsent?: string[];
    // Every human/interactive step's record must carry the sha of the commit
    // that delivered its result, and that commit must be on the PR branch —
    // done-ness came from git, not from an HTTP side effect.
    deliveredShaOnHumanSteps?: boolean;
    // The last design_triage record's outputData.depth — the triage's own
    // verdict on how much design to write.
    depth?: 'minimal' | 'full';
    // Its outputData.assuranceLevel — the routing number the review, the
    // cycle budget and the assignment cascade all read
    // (five-signal-design-triage Phase 3).
    assuranceLevel?: 1 | 2 | 3;
    // (finalSnapshot.phases ?? []).length >= this.
    phasesAtLeast?: number;
  };
}

interface CrRow {
  id: string;
  crNumber: number;
  title?: string;
  slug: string;
  status: string;
  prUrl: string | null;
  targetBranch: string;
  // undefined when the api predates the column — read as "the flag was not
  // taken", which is exactly the case the create check refuses to start on.
  autoMerge: boolean | undefined;
  featureBranchName: string | null;
}

interface ActivityRecordLite {
  deliveredSha?: string | null;
  id?: string;
  activityType: string;
  status: string;
  // The run it is placed in; null for the intake and a legacy record.
  runId?: string | null;
  outputData?: Record<string, unknown> | null;
  errorMessage?: string | null;
  // Why a failed attempt failed, typed (the snapshot's `failureClass`); absent from an api before.
  failureClass?: FailureClass | null;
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
  phase: { id: string; phaseNumber: number; phaseName: string; status: string };
  activityRecords: ActivityRecordLite[];
}

// A gate that ran out of cycles with must-fix comments still outstanding. The
// CR blocks on this WITHOUT any activity failing — every review succeeded, they
// just never agreed — so it is the other half of `blockedReason`.
interface GateExhaustion {
  phaseId: string | null;
  producer: string;
  validators: string[];
  accumulated: string[];
}

interface SnapshotData {
  changeRequest: CrRow;
  // Its stop point: `stoppedAt` set while the run waits at it (absent from an api before stops).
  stop?: { stoppedAt: string | null } | null;
  // The definition this CR froze at start — a seeded CR runs a slice.
  workflowDefinition?: { steps: WorkflowStepRow[] };
  // The change request's current run (absent from an api before run history).
  currentRunId?: string | null;
  crActivityRecords: ActivityRecordLite[];
  openTickets: OpenTicket[];
  phases?: PhaseEntry[];
  gateExhaustions?: GateExhaustion[];
}

interface AssertResult {
  name: string;
  pass: boolean;
  detail: string;
}

// ── plumbing ───────────────────────────────────────────────────────────────

// docker-compose interpolates an unset host var to the EMPTY STRING
// (`ROGO_API_URL: "${ROGO_API_URL:-}"`), which `??` does not catch — so an
// empty value means "unset" here, same as absent.
const envApiBase = process.env['ROGO_API_URL'];
const API_BASE =
  envApiBase === undefined || envApiBase === '' ? 'http://localhost:4500/api' : envApiBase;
const POLL_MS = 5000;
// The deliverable file must be untouched this long before we treat it as final.
const FILE_SETTLE_MS = 10_000;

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
    const err = new Error(`${init?.method ?? 'GET'} ${route} → ${String(res.status)}: ${body}`);
    (err as Error & { status?: number; body?: string }).status = res.status;
    (err as Error & { status?: number; body?: string }).body = body;
    throw err;
  }
  return (await res.json()) as T;
}

function statusOf(error: unknown): number | undefined {
  return error instanceof Error ? (error as Error & { status?: number }).status : undefined;
}

// The api's error envelope is `{ error: { code, message, details } }`.
function codeOf(error: unknown): string | undefined {
  const body = error instanceof Error ? (error as Error & { body?: string }).body : undefined;
  if (body === undefined) return undefined;
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown } };
    return typeof parsed.error?.code === 'string' ? parsed.error.code : undefined;
  } catch {
    return undefined;
  }
}

// ── per-CR agent pinning ───────────────────────────────────────────────────

interface ResolvedAssignment {
  assignment: { agentId: string | null };
  resolvedFrom: string;
}

// One `activity_agents` row as the list endpoint serves it. `assuranceLevel`
// is the field the resolve endpoint cannot show us: it answers for the CR's
// CURRENT told level, and at pin time the design triage has not run, so a
// level-keyed row is invisible there.
interface AssignmentRow {
  activityType: string;
  assuranceLevel: number | null;
  agentId: string | null;
}

interface Pin {
  activityType: string;
  agentId: string;
}

// What one activity is pinned to for this run, and the line that says so.
// Nothing is written here: the pins travel with the intake, and approve
// writes them at each CR's own scope (stage 2, chunk 4g).
async function pinOne(
  repoId: string,
  agents: AgentRow[],
  activity: ActivityRow,
  targets: PinTargets,
): Promise<{ line: string; pin?: Pin }> {
  const t = activity.activityType;
  const { data: resolved } = await api<{ data: ResolvedAssignment | null }>(
    `/activity-assignments/resolve/${repoId}/${t}`,
  );
  if (resolved === null) return { line: `pin ${t}: no assignment at any scope — left alone` };
  const currentId = resolved.assignment.agentId;
  if (currentId === null) {
    return { line: `pin ${t}: assigned to skip (${resolved.resolvedFrom}) — left alone` };
  }
  const current = agents.find((a) => a.id === currentId);
  if (current === undefined) {
    throw new Error(`activity ${t} resolves to agent ${currentId}, which is not listed`);
  }
  const target = pinTargetFor(activity, current, targets);
  if (target === null) {
    const state =
      current.type === 'null' ? 'is inert (null agent) — not woken' : 'already headless';
    return { line: `pin ${t}: ${current.name} (${resolved.resolvedFrom}) ${state}` };
  }
  const why =
    targets.levelEscalating.has(t) && runsHeadless(current)
      ? ' [level-keyed row would escalate it]'
      : '';
  if (target.id === current.id) {
    return { line: `pin ${t}: already ${current.name} (${resolved.resolvedFrom})` };
  }
  return {
    line: `pin ${t}: ${current.name} (${resolved.resolvedFrom}) → ${target.name} (this run's CRs only)${why}`,
    pin: { activityType: t, agentId: target.id },
  };
}

// Activity types carrying a depth-keyed assignment whose agent does NOT run
// headless — the rows the resolve endpoint cannot show us before the design
// triage has told a level, and the reason a run can be pinned all-headless and
// still park a human ticket halfway through.
async function levelKeyedNonHeadless(repoId: string, agents: AgentRow[]): Promise<Set<string>> {
  const { data: rows } = await api<{ data: AssignmentRow[] }>(
    `/activity-assignments/by-repository/${repoId}`,
  );
  const escalating = new Set<string>();
  for (const row of rows) {
    if (row.assuranceLevel === null || row.agentId === null) continue;
    const agent = agents.find((a) => a.id === row.agentId);
    if (agent === undefined || !runsHeadless(agent)) escalating.add(row.activityType);
  }
  return escalating;
}

// Pin every agent-mode activity that would NOT run headless on this repository
// to a headless agent, for this run's change requests only. The resolver walks
// change_request → repository → customer → client → global, so the rig's
// defaults (the architect and the planner interactive, for a person at the
// browser) stay exactly as they are. Activities the scenario scripts a
// verdict for go to the `human` agent instead, so a ticket parks for the
// script to resolve. A step that already resolves headless is left alone —
// the rig's choice of headless model for it stands.
async function headlessPins(repoId: string, scenario: Scenario): Promise<Pin[]> {
  const { data: agents } = await api<{ data: AgentRow[] }>('/agents?limit=100');
  const scripted = Object.keys(scenario.verdicts ?? {});
  const humans = agents.filter((a) => a.type === 'human' && a.isActive);
  const human = humans.length === 1 ? humans[0] : undefined;
  if (scripted.length > 0 && human === undefined) {
    throw new Error(
      `scenario.verdicts needs exactly one active agent of type human to park its tickets; found ${String(humans.length)}`,
    );
  }
  const targets: PinTargets = {
    producer: headlessAgentNamed(
      agents,
      scenario.headless.producer,
      values.producer === undefined ? 'scenario.headless.producer' : '--producer',
    ),
    reviewer: headlessAgentNamed(
      agents,
      scenario.headless.reviewer,
      values.reviewer === undefined ? 'scenario.headless.reviewer' : '--reviewer',
    ),
    human,
    scripted,
    repin: [...(scenario.repin ?? []), ...(values.repin ?? [])],
    runAgents: new Map(
      [...runAgentNames].map(([activityType, name]) => [
        activityType,
        headlessAgentNamed(agents, name, `--agent ${activityType}`, activityType),
      ]),
    ),
    byActivity: new Map(
      Object.entries(scenario.agents ?? {}).map(([activityType, name]) => [
        activityType,
        headlessAgentNamed(agents, name, `scenario.agents.${activityType}`, activityType),
      ]),
    ),
    levelEscalating: await levelKeyedNonHeadless(repoId, agents),
  };

  const { data: activities } = await api<{ data: ActivityRow[] }>('/activities?limit=100');
  const pins: Pin[] = [];
  for (const activity of activities) {
    if (activity.mode !== 'agent' || !activity.isActive) continue;
    const { line, pin } = await pinOne(repoId, agents, activity, targets);
    log(line);
    if (pin !== undefined) pins.push(pin);
  }
  return pins;
}

// ── the change request, from a work item through intake (stage 2, 4g) ─────

interface IntakeView {
  intake: { id: string; status: string; verdict: string | null; submittedVersion: number | null };
}

// The client, customer and project the repository belongs to: where the work
// item that asks for the change is filed.
async function tenantOf(
  repoId: string,
): Promise<{ clientId: string; customerId: string; projectId: string }> {
  const { data: tenants } = await api<{
    data: { clients: { id: string; customers: { id: string }[] }[] };
  }>('/tenants');
  for (const client of tenants.clients) {
    for (const customer of client.customers) {
      const { data: choices } = await api<{
        data: { products: { projects: { id: string; repositories: { id: string }[] }[] }[] };
      }>(`/work-items/choices?customerId=${customer.id}`);
      for (const product of choices.products) {
        const project = product.projects.find((p) => p.repositories.some((r) => r.id === repoId));
        if (project !== undefined) {
          return { clientId: client.id, customerId: customer.id, projectId: project.id };
        }
      }
    }
  }
  throw new Error(`repository ${repoId} is in no project of any customer — run /manual-test-ready`);
}

// Intake's run to `submitted`, headless: its agent is the scenario's.
async function waitSubmitted(
  intakeId: string,
  customerId: string,
  timeoutMs: number,
): Promise<IntakeView['intake']> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { data } = await api<{ data: IntakeView }>(
      `/cr-intake/intakes/${intakeId}?customerId=${customerId}`,
    );
    const { intake } = data;
    if (intake.status === 'submitted') return intake;
    if (intake.status === 'failed' || intake.status === 'cancelled') {
      throw new Error(`intake ${intakeId} ended ${intake.status}`);
    }
    if (Date.now() > deadline) {
      throw new Error(
        `intake ${intakeId} still ${intake.status} after ${String(timeoutMs / 60_000)} min`,
      );
    }
    await sleep(5000);
  }
}

// A Request filed for the scenario, intake run on it headless with this
// run's pins, and its one change request approved with no merge and not
// started: the harness starts it once its assurance pin is in place, as it
// always has.
async function changeRequestThroughIntake(
  repoId: string,
  scenario: Scenario,
  stamp: string,
): Promise<{ crId: string; intakeId: string; workItemId: string }> {
  const tenant = await tenantOf(repoId);
  const pins = await headlessPins(repoId, scenario);
  const { data: workItem } = await api<{ data: { id: string; displayNumber: string } }>(
    '/work-items',
    {
      method: 'POST',
      body: JSON.stringify({
        clientId: tenant.clientId,
        customerId: tenant.customerId,
        kind: 'request',
        title: `${scenario.title} [cr:test ${stamp}]`,
        description: scenario.requirements,
        projectIds: [tenant.projectId],
      }),
    },
  );
  log(`filed ${workItem.displayNumber} (${workItem.id})`);
  const { data: intake } = await api<{ data: { id: string } }>('/dev/cr-intake/intakes', {
    method: 'POST',
    body: JSON.stringify({
      customerId: tenant.customerId,
      workItemId: workItem.id,
      assignments: pins,
    }),
  });
  log(`intake ${intake.id} started`);
  announce({ event: 'intake', scenario: `${ref.repo}/${ref.name}`, intakeId: intake.id });
  const submitted = await waitSubmitted(
    intake.id,
    tenant.customerId,
    (scenario.sessionTimeoutMin ?? 30) * 60_000,
  );
  if (submitted.verdict !== 'proceed' || submitted.submittedVersion === null) {
    throw new Error(
      `intake ${intake.id} submitted verdict ${String(submitted.verdict)}, not proceed`,
    );
  }
  const { data: created } = await api<{ data: { key: string; changeRequestId: string }[] }>(
    `/dev/cr-intake/intakes/${intake.id}/approve`,
    {
      method: 'POST',
      body: JSON.stringify({
        customerId: tenant.customerId,
        version: submitted.submittedVersion,
        // The hard set: this run may push its branch and open a PR, never merge.
        autoMerge: false,
        start: false,
      }),
    },
  );
  const [first] = created;
  if (first === undefined || created.length !== 1) {
    throw new Error(
      `intake ${intake.id} created ${String(created.length)} change requests, not one`,
    );
  }
  return { crId: first.changeRequestId, intakeId: intake.id, workItemId: workItem.id };
}

// ── deliverable contract per activity ──────────────────────────────────────

function deliverableFor(activityType: string): string {
  const byType = new Map<string, string>([
    ['design_triage', 'design-triage.md'],
    ['solution_architect', 'design.md'],
    ['release_planner', 'plan.yaml'],
    ['phase_planner', 'phase-plan.md'],
    // Rendered by `cr_review@1` from the submitted verdict, not written by
    // hand (claude-5-prompt-alignment Phase 4.2).
    ['cr_reviewer', 'final-review.md'],
  ]);
  return byType.get(activityType) ?? `${activityType}-output.md`;
}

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

function managedInstructions(absPath: string, reviewer: boolean): string {
  return [
    '## Operator-managed session (automated run)',
    '',
    'This session is driven by an operator harness. Overrides, in priority order:',
    '',
    '1. SKIP the "Last step only — submit the verdict" section entirely: do NOT',
    '   write any verdict file and do NOT run git checkout / commit / push. The',
    '   operator submits the verdict for you after you finish.',
    "2. Do the activity's work now, in this working directory.",
    '3. When — and only when — your deliverable is complete, write it as a',
    '   Markdown document to exactly this path (create directories as needed):',
    `   ${absPath}`,
    '   Writing that file is your FINAL action: it signals the operator that you',
    '   are done. Do not create it early, and do not touch it again afterwards.',
    ...(reviewer
      ? [
          '4. Your document must end with the fenced `json` decision block the',
          '   activity prompt requires (`"decision": "approved"` or `"rejected"`).',
        ]
      : []),
  ].join('\n');
}

// ── session driving ────────────────────────────────────────────────────────

interface LiveSession {
  ticket: OpenTicket;
  absPath: string;
  startedAt: number;
  submitted: boolean;
}

// A contract activity's deliverable is its submit TOOL CALL, not a file: the
// draft on the record carries `submitted` from then on (a triage's
// `submit_design_triage`, …). The session may
// or may not also write the managed file — the record is what decides.
function draftSubmitted(snap: SnapshotData, live: LiveSession): boolean {
  const t = live.ticket;
  const records =
    t.phaseId === null
      ? snap.crActivityRecords
      : ((snap.phases ?? []).find((p) => p.phase.id === t.phaseId)?.activityRecords ?? []);
  return records.some(
    (r) =>
      r.activityType === t.activityType &&
      r.outputData !== null &&
      typeof r.outputData === 'object' &&
      'submitted' in r.outputData,
  );
}

async function fileSettled(absPath: string): Promise<boolean> {
  try {
    // Path is derived from server data (worktree + fixed doc name).
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const s = await stat(absPath);
    return s.size > 50 && Date.now() - s.mtimeMs > FILE_SETTLE_MS;
  } catch {
    return false;
  }
}

async function startSession(crId: string, t: OpenTicket): Promise<LiveSession | null> {
  const absPath = path.join(docsDir(t), deliverableFor(t.activityType));
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await mkdir(docsDir(t), { recursive: true });
    await api(`/change-requests/${crId}/tickets/${t.id}/session`, {
      method: 'POST',
      body: JSON.stringify({
        permissionMode: 'bypassPermissions',
        extraInstructions: managedInstructions(absPath, isReviewer(t.activityType)),
      }),
    });
    log(
      `session ${t.activityType}: started (real Claude, worktree, deliverable ${path.basename(absPath)})`,
    );
    return { ticket: t, absPath, startedAt: Date.now(), submitted: false };
  } catch (error) {
    const status = statusOf(error);
    if (status === 429) {
      log(`session ${t.activityType}: concurrency cap, will retry`);
      return null; // retried on the next poll
    }
    if (status === 409) {
      // Already open (e.g. a human beat us to it) — watch its deliverable.
      log(`session ${t.activityType}: already open, watching`);
      return { ticket: t, absPath, startedAt: Date.now(), submitted: false };
    }
    throw error;
  }
}

async function submitSession(crId: string, live: LiveSession): Promise<void> {
  const t = live.ticket;
  // The managed file is optional: a contract session delivers through its
  // submit tool and may never write it (see `draftSubmitted`).
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const doc = await readFile(live.absPath, 'utf8').catch(() => '');

  let outcome: 'approved' | 'rejected' | 'completed' = 'completed';
  if (isReviewer(t.activityType)) {
    const m = /"decision"\s*:\s*"(approved|rejected)"/.exec(doc);
    if (m?.[1] === 'rejected') outcome = 'rejected';
    else {
      outcome = 'approved';
      if (!m)
        log(`session ${t.activityType}: no decision block in deliverable — submitting approved`);
    }
  }
  const excerpt = doc.replaceAll(/\s+/g, ' ').slice(0, 400);
  const comments = `[cr:test managed session] deliverable: ${path.basename(live.absPath)}. ${excerpt}`;

  try {
    await api(`/change-requests/${crId}/tickets/${t.id}/session/submit`, {
      method: 'POST',
      body: JSON.stringify({ outcome, comments }),
    });
  } catch (error) {
    // Session terminated after writing its deliverable (idle timeout / clean
    // close): same verdict through the plain resolve entry — identical
    // human-loop slot, content unchanged (still the session's real work).
    if (statusOf(error) === 404) {
      await api(`/change-requests/${crId}/tickets/${t.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ outcome, comments }),
      });
    } else {
      throw error;
    }
  }
  log(`session ${t.activityType}: submitted (${outcome})`);
}

// ── git asserts ────────────────────────────────────────────────────────────

async function gitInBare(bareDir: string, args: string[]): Promise<string> {
  const { stdout } = await processGitExecution.execFile(args, {
    cwd: bareDir,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

type PushAssert = (name: string, pass: boolean, detail: string) => void;

async function showOrEmpty(bareDir: string, ref: string): Promise<string> {
  try {
    return await gitInBare(bareDir, ['show', ref]);
  } catch {
    return '';
  }
}

interface AssertRepo {
  id: string;
  repoUrl: string;
  clonePath: string | null;
}

function appAuth(): GitHubAppAuthProvider {
  return new GitHubAppAuthProvider(
    env.GITHUB_APP_ID ?? '',
    env.GITHUB_APP_PRIVATE_KEY ?? '',
    env.GITHUB_APP_INSTALLATION_ID ?? '',
  );
}

// The bare clone the asserts read through, refreshed the same way a CR create
// refreshes it, plus the remote argument to fetch / ls-remote against. The
// bare's `origin` carries no credential any more (keepOriginClean): a fresh
// authed URL is passed as the remote ARGUMENT, exactly as the service itself
// fetches and pushes.
async function assertBare(repo: AssertRepo): Promise<{ bareDir: string; remote: string }> {
  const auth = appAuth();
  const clonePath = repo.clonePath ?? path.posix.join('repos', repo.id);
  const git = new SimpleGitService(
    env.SOURCE_ROOT,
    auth,
    () => Promise.resolve(clonePath),
    (crId) => Promise.resolve(crId),
  );
  await git.ensureBareClone(repo.id, repo.repoUrl);
  const bareDir = barePath(env.SOURCE_ROOT, clonePath);
  const remote = repo.repoUrl.startsWith('https://')
    ? await auth.getAuthenticatedUrl(repo.repoUrl)
    : 'origin';
  return { bareDir, remote };
}

// Fetch the two refs the branch asserts need.
async function fetchAssertRefs(cr: CrRow, repo: AssertRepo): Promise<string> {
  const { bareDir, remote } = await assertBare(repo);
  await gitInBare(bareDir, [
    'fetch',
    remote,
    `+refs/heads/${cr.featureBranchName ?? ''}:refs/crtest/head`,
    `+refs/heads/${cr.targetBranch}:refs/crtest/base`,
  ]);
  return bareDir;
}

// The target branch's tip on origin, read with ls-remote so no local ref can
// stand in for it. Taken before /start and again after the run: a test run
// must never move the branch it targets.
async function targetBranchSha(targetBranch: string, repo: AssertRepo): Promise<string> {
  const { bareDir, remote } = await assertBare(repo);
  const out = await gitInBare(bareDir, ['ls-remote', remote, `refs/heads/${targetBranch}`]);
  const sha = out.split(/\s+/)[0] ?? '';
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`ls-remote gave no sha for refs/heads/${targetBranch}: ${out.trim()}`);
  }
  return sha;
}

// Close the PR this run opened once the asserts have read it. The branch and
// the PR's diff stay for inspection; only the "open" state goes, so a run
// does not leave one more open PR against the target every time it passes.
async function closeOwnPr(cr: CrRow, repo: AssertRepo): Promise<boolean> {
  if (cr.prUrl === null) return false;
  const pullNumber = Number(/\/pull\/(\d+)/.exec(cr.prUrl)?.[1] ?? '');
  if (!Number.isInteger(pullNumber) || pullNumber <= 0) {
    log(`PR not closed: cannot parse a pull number from ${cr.prUrl}`);
    return false;
  }
  try {
    const { owner, repo: name } = parseGitHubSlug(repo.repoUrl);
    const client = await appAuth().getClient();
    await client.closePullRequest({ owner, repo: name, pullNumber });
    log(`closed PR #${String(pullNumber)} (${cr.prUrl}); branch left on origin`);
    return true;
  } catch (error) {
    log(`PR not closed: ${errorMessage(error)}`);
    return false;
  }
}

async function isAncestor(bareDir: string, maybeAncestor: string, of: string): Promise<boolean> {
  try {
    await gitInBare(bareDir, ['merge-base', '--is-ancestor', maybeAncestor, of]);
    return true;
  } catch {
    // Exit 1 means "not an ancestor"; git only prints on a real error.
    return false;
  }
}

/**
 * The merge commit on the base branch that brought this feature branch in, or
 * null while the PR is still open.
 *
 * The obvious rule — "a merge whose parent IS head" — is wrong, and quietly so.
 * `cr_closer` commits its step trail to the FEATURE BRANCH after the PR merges,
 * so by the time the asserts run, head is one or more commits past the commit
 * that was actually merged. The exact-equality lookup then finds nothing, falls
 * back to the three-dot diff, and reports a merged PR as having changed only
 * the files written after the merge — which the `_rogo/` filter strips, leaving
 * an empty changed-file list and a failing assert on a run that did everything
 * right.
 *
 * So the test is ancestry: the merge whose merged-in parent is reachable from
 * head. That holds whether or not the branch moved on afterwards.
 *
 * The search is bounded to merges NEW since `sinceSha` (the target branch's tip
 * before this run started) — every merge already reachable from `sinceSha`
 * predates this CR and its second parent is, by transitivity, an ancestor of
 * ANY head built on top of the base, real merge or not. Unbounded, this always
 * returned the most recent unrelated merge on a long-lived branch, even for a
 * PR that was never merged (`refs/crtest/base` is re-fetched to the target
 * branch's current tip at assert time, so head always descends from it).
 */
async function mergeCommitFor(
  bareDir: string,
  head: string,
  sinceSha: string,
): Promise<string | null> {
  const merges = await gitInBare(bareDir, [
    'rev-list',
    '--merges',
    '--parents',
    '-n',
    '100',
    'refs/crtest/base',
    `^${sinceSha}`,
  ]);
  for (const line of merges.split('\n').filter(Boolean)) {
    const [commit, ...parents] = line.split(' ');
    if (commit === undefined) continue;
    // The first parent is the base branch's own history; only the merged-in
    // side can identify this PR.
    for (const parent of parents.slice(1)) {
      if (parent === head || (await isAncestor(bareDir, parent, head))) return commit;
    }
  }
  return null;
}

// The PR's effective diff. Unmerged: merge-base...head (three-dot). Merged:
// head is an ancestor of base so the three-dot diff is empty — diff the merge
// commit against its first parent instead.
async function prDiffNameOnly(bareDir: string, sinceSha: string): Promise<string> {
  const headRaw = await gitInBare(bareDir, ['rev-parse', 'refs/crtest/head']);
  const head = headRaw.trim();
  const mergeCommit = await mergeCommitFor(bareDir, head, sinceSha);
  return mergeCommit === null
    ? gitInBare(bareDir, ['diff', '--name-only', 'refs/crtest/base...refs/crtest/head'])
    : gitInBare(bareDir, ['diff', '--name-only', `${mergeCommit}^1`, mergeCommit]);
}

function matchesAllowed(file: string, allowedList: string[], mode: 'exact' | 'prefix'): boolean {
  if (mode === 'exact') return allowedList.includes(file);
  return allowedList.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));
}

async function assertChangedFiles(
  bareDir: string,
  allowedList: string[],
  mode: 'exact' | 'prefix',
  push: PushAssert,
  sinceSha: string,
): Promise<void> {
  const out = await prDiffNameOnly(bareDir, sinceSha);
  const changed = out
    .split('\n')
    .filter(Boolean)
    .filter((f) => !f.startsWith('_rogo/') && !f.startsWith('.claude/'));
  const extra = changed.filter((f) => !matchesAllowed(f, allowedList, mode));
  const name = mode === 'exact' ? 'changed_files_only' : 'changed_files_under';
  push(
    name,
    extra.length === 0 && changed.length > 0,
    extra.length > 0 ? `unexpected: ${extra.join(', ')}` : `changed: ${changed.join(', ')}`,
  );
}

async function assertBranchContents(
  scenario: Scenario,
  cr: CrRow,
  bareDir: string,
  push: PushAssert,
  targetShaBefore: string,
): Promise<void> {
  if (scenario.asserts.changedFilesOnly !== undefined) {
    await assertChangedFiles(
      bareDir,
      scenario.asserts.changedFilesOnly,
      'exact',
      push,
      targetShaBefore,
    );
  }
  if (scenario.asserts.changedFilesUnder !== undefined) {
    await assertChangedFiles(
      bareDir,
      scenario.asserts.changedFilesUnder,
      'prefix',
      push,
      targetShaBefore,
    );
  }

  for (const [file, needle] of Object.entries(scenario.asserts.branchFileContains ?? {})) {
    const content = await showOrEmpty(bareDir, `refs/crtest/head:${file}`);
    push(
      `file_contains:${file}`,
      content.includes(needle),
      content.includes(needle) ? `found "${needle}"` : `"${needle}" NOT in ${file}`,
    );
  }

  const docsRoot = `_rogo/change-requests/CR-${String(cr.crNumber)}-${cr.slug}`;
  for (const doc of scenario.asserts.docsExist ?? []) {
    const content = await showOrEmpty(bareDir, `refs/crtest/head:${docsRoot}/${doc}`);
    push(
      `doc_exists:${doc}`,
      content.trim().length > 80,
      content.trim().length > 80
        ? `${String(content.trim().length)} chars of real content`
        : 'missing or near-empty',
    );
  }
  for (const doc of scenario.asserts.docsAbsent ?? []) {
    const content = await showOrEmpty(bareDir, `refs/crtest/head:${docsRoot}/${doc}`);
    push(
      `doc_absent:${doc}`,
      content.trim().length === 0,
      content.trim().length === 0
        ? 'absent, as the routing intended'
        : `present (${String(content.trim().length)} chars) — the stage was not skipped`,
    );
  }

  if (scenario.asserts.stepsAllDone === true) {
    await assertStepsAllDone(bareDir, docsRoot, push);
  }
}

// `plan.yaml` off the PR branch: every step of every phase settled, and the
// `doneAt` stamps in the order the plan's own `after` graph demands. Read from
// git rather than the database on purpose — the file is what a person opens in
// the PR, and it is the artifact the protocol claims to maintain.
async function assertStepsAllDone(
  bareDir: string,
  docsRoot: string,
  push: PushAssert,
): Promise<void> {
  const raw = await showOrEmpty(bareDir, `refs/crtest/head:${docsRoot}/plan.yaml`);
  if (raw.trim().length === 0) {
    push('steps_all_done', false, 'no plan.yaml on the PR branch');
    return;
  }
  const parsed = planFileSchema.safeParse(parseYaml(raw));
  if (!parsed.success) {
    push('steps_all_done', false, `plan.yaml does not parse: ${parsed.error.message}`);
    return;
  }

  const phases = parsed.data.phases;
  const unsettled = phases.flatMap((phase) => unsettledOf(phase));
  const outOfOrder = phases.flatMap((phase) => outOfOrderOf(phase));
  const total = phases.reduce((n, phase) => n + phase.steps.length, 0);
  const ok = unsettled.length === 0 && outOfOrder.length === 0 && total > 0;
  push(
    'steps_all_done',
    ok,
    ok
      ? `${String(total)} step(s) across ${String(phases.length)} phase(s), all settled in order`
      : [
          unsettled.length > 0 ? `unsettled: ${unsettled.join(', ')}` : '',
          outOfOrder.length > 0 ? `out of order: ${outOfOrder.join(', ')}` : '',
          total === 0 ? 'the plan declares no steps at all' : '',
        ]
          .filter(Boolean)
          .join('; '),
  );
}

type PlanPhaseOnBranch = z.infer<typeof planFileSchema>['phases'][number];

// A step the developer never settled — still `pending`, or left mid-flight.
function unsettledOf(phase: PlanPhaseOnBranch): string[] {
  return phase.steps
    .filter((step) => step.status !== 'done' && step.status !== 'blocked')
    .map((step) => `${phase.id}/${step.id}=${step.status}`);
}

// `after` names the steps this one waited on; empty means the previous one. A
// step that finished BEFORE something it waited on did not follow the plan,
// whatever its status says.
function outOfOrderOf(phase: PlanPhaseOnBranch): string[] {
  const doneAt = new Map<string, number>();
  for (const step of phase.steps) {
    if (step.doneAt !== undefined) doneAt.set(step.id, Date.parse(step.doneAt));
  }
  return phase.steps.flatMap((step, index) => {
    const mine = doneAt.get(step.id);
    if (mine === undefined) return [];
    return waitsOnOf(phase, step, index)
      .filter((priorId) => {
        const prior = doneAt.get(priorId);
        return prior !== undefined && prior > mine;
      })
      .map((priorId) => `${phase.id}/${step.id} finished before ${priorId}`);
  });
}

function waitsOnOf(
  phase: PlanPhaseOnBranch,
  step: PlanPhaseOnBranch['steps'][number],
  index: number,
): string[] {
  if (step.after.length > 0) return step.after;
  if (index <= 0) return [];
  const previous = phase.steps[index - 1]?.id;
  return previous === undefined ? [] : [previous];
}

// Git-derived done-ness: a human/interactive step is done ONLY when its
// result is committed — the record's `deliveredSha` is that commit, and it
// must be reachable from the PR branch head.
async function assertDeliveredShas(
  records: ActivityRecordLite[],
  cr: CrRow,
  repo: AssertRepo,
  push: PushAssert,
): Promise<void> {
  const humanSteps = records.filter((r) => typeof r.outputData?.['ticketId'] === 'string');
  push(
    'human_steps_present',
    humanSteps.length > 0,
    `${String(humanSteps.length)} ticket-backed step records`,
  );
  if (humanSteps.length === 0 || cr.featureBranchName === null) return;
  const bareDir = await fetchAssertRefs(cr, repo);
  for (const r of humanSteps) {
    const sha = r.deliveredSha ?? null;
    if (sha === null) {
      push(`delivered_sha:${r.activityType}`, false, 'no deliveredSha on the record');
      continue;
    }
    let onBranch = false;
    try {
      await gitInBare(bareDir, ['merge-base', '--is-ancestor', sha, 'refs/crtest/head']);
      onBranch = true;
    } catch {
      onBranch = false;
    }
    push(
      `delivered_sha:${r.activityType}`,
      onBranch,
      onBranch
        ? `${sha.slice(0, 7)} is on the PR branch`
        : `${sha.slice(0, 7)} NOT on the PR branch`,
    );
  }
}

// Every run, whatever the scenario says: the branch this CR targeted is where
// it was before /start. This is the regression test for the run that merged
// into rogo-mvp-test main (cr-test-must-not-merge).
async function assertTargetUnmoved(
  cr: CrRow,
  repo: AssertRepo,
  targetShaBefore: string,
  push: PushAssert,
): Promise<void> {
  let after: string;
  try {
    after = await targetBranchSha(cr.targetBranch, repo);
  } catch (error) {
    after = `unreadable: ${errorMessage(error)}`;
  }
  push(
    'target_branch_unmoved',
    after === targetShaBefore,
    `${cr.targetBranch} ${targetShaBefore.slice(0, 7)} → ${after.slice(0, 7)}`,
  );
}

async function runAsserts(
  scenario: Scenario,
  cr: CrRow,
  records: ActivityRecordLite[],
  repo: AssertRepo,
  phases: PhaseEntry[],
  targetShaBefore: string,
): Promise<AssertResult[]> {
  const results: AssertResult[] = [];
  const push: PushAssert = (name, pass, detail) => {
    results.push({ name, pass, detail });
    log(`assert ${pass ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
  };

  push('cr_completed', cr.status === 'completed', `status=${cr.status}`);

  const closer = records.findLast((r) => r.activityType === 'cr_closer');
  const merged = closer?.outputData?.['merged'] === true;
  if (scenario.asserts.pr !== undefined) {
    const ok = scenario.asserts.pr === 'none' ? cr.prUrl === null : cr.prUrl !== null && !merged;
    push('pr', ok, `prUrl=${cr.prUrl ?? 'null'} merged=${String(merged)}`);
  }

  await assertTargetUnmoved(cr, repo, targetShaBefore, push);

  if (scenario.asserts.phasesAtLeast !== undefined) {
    push(
      'phases_at_least',
      phases.length >= scenario.asserts.phasesAtLeast,
      `phases=${String(phases.length)}`,
    );
  }

  if (scenario.asserts.depth !== undefined) {
    const triage = records.findLast((r) => r.activityType === 'design_triage');
    const depth = triage?.outputData?.['depth'];
    push(
      'depth',
      depth === scenario.asserts.depth,
      `depth=${depth === undefined ? 'none' : JSON.stringify(depth)}`,
    );
  }

  if (scenario.asserts.assuranceLevel !== undefined) {
    const triage = records.findLast((r) => r.activityType === 'design_triage');
    const level = triage?.outputData?.['assuranceLevel'];
    push(
      'assurance_level',
      level === scenario.asserts.assuranceLevel,
      `assuranceLevel=${level === undefined ? 'none' : JSON.stringify(level)}`,
    );
  }

  if (scenario.asserts.deliveredShaOnHumanSteps === true) {
    await assertDeliveredShas(records, cr, repo, push);
  }

  if (cr.featureBranchName === null) {
    push('branch_asserts', false, 'no feature branch to inspect');
    return results;
  }

  const bareDir = await fetchAssertRefs(cr, repo);
  await assertBranchContents(scenario, cr, bareDir, push, targetShaBefore);
  return results;
}

// ── main ───────────────────────────────────────────────────────────────────

// The flags and what they refuse together (`cr-test/args.ts`).
const values = parseCrTestArgs(process.argv.slice(2));
const refusal = argsRefusal(values);
if (refusal !== null) {
  console.error(refusal);
  process.exit(EXIT.refused);
}
// `--stop-after`: the stop a seeded start asks for (`/dev/seeds/:id/start`, the only one there is).
const stopAfter = values['stop-after'];
// `--agent <activity>=<agent>`: checked by `argsRefusal`, so a map here.
const runAgents = agentFlagsOf(values.agent);
const runAgentNames = 'agents' in runAgents ? runAgents.agents : new Map<string, string>();
// `--bench-run <id>`: the bench run this child belongs to (post-deploy-bench 3.4).
const benchRun = values['bench-run'];

// A `ROGO-BENCH` line for the bench that runs this child: each CR and intake as it is made, so a
// cancel of the run cancels exactly these. Printed only under `--bench-run`.
function announce(
  fact:
    | { event: 'cr'; scenario: string; crId: string; crNumber: number }
    | { event: 'intake'; scenario: string; intakeId: string },
): void {
  if (benchRun !== undefined) console.log(benchLine({ ...fact, runId: benchRun }));
}

// The boundaries this run captures seeds at: all it passes (`--seed`), the one (`--until`), none.
const capturing = values.seed === true || values.until !== undefined;

const scenariosDir = path.join(import.meta.dirname, 'scenarios');

// Scenarios live under their target repository: scenarios/<repo>/<name>.json.
interface ScenarioRef {
  repo: string;
  name: string;
}

async function listScenarios(): Promise<ScenarioRef[]> {
  const out: ScenarioRef[] = [];
  // scenariosDir is derived from this script's own location, not user input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const entries = await readdir(scenariosDir, { withFileTypes: true });
  for (const repo of entries
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .toSorted((a, b) => a.localeCompare(b))) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const files = await readdir(path.join(scenariosDir, repo));
    for (const f of files
      .filter((f) => f.endsWith('.json'))
      .toSorted((a, b) => a.localeCompare(b))) {
      out.push({ repo, name: f.replace(/\.json$/, '') });
    }
  }
  return out;
}

if (values.list === true) {
  for (const s of await listScenarios()) console.log(`${s.repo}/${s.name}`);
  process.exit(0);
}

// `<repo>/<name>`, or `<name>` (plus `--repo`, or unique across repos).
function resolveScenarioRef(
  all: ScenarioRef[],
  raw: string,
  repoFlag: string | undefined,
): ScenarioRef {
  const slash = raw.indexOf('/');
  const repo = slash === -1 ? repoFlag : raw.slice(0, slash);
  const name = slash === -1 ? raw : raw.slice(slash + 1);
  const matches = all.filter((s) => s.name === name && (repo === undefined || s.repo === repo));
  if (matches.length === 1 && matches[0] !== undefined) return matches[0];
  if (matches.length === 0) {
    const where = repo === undefined ? '' : ` under repo "${repo}"`;
    console.error(
      `no scenario "${raw}"${where} — \`pnpm cr:test -- --list\` names them as <repo>/<name>`,
    );
  } else {
    console.error(
      `scenario "${name}" exists under ${matches.map((m) => m.repo).join(', ')} — say which: --scenario <repo>/${name}`,
    );
  }
  process.exit(2);
}

const allScenarios = await listScenarios();
const ref = resolveScenarioRef(allScenarios, values.scenario ?? 'readme-status', values.repo);

// The seed judge runs Claude Code on the operator's subscription
// (llm-provider-design D13). Without its token every seed would be refused at
// the end of a run tens of minutes long, so the run refuses first.
if (capturing && !process.env['CLAUDE_CODE_OAUTH_TOKEN']) {
  console.error(
    '--seed and --until write seeds only after a frontier-model judge accepts them, and the judge runs Claude Code on the subscription: set CLAUDE_CODE_OAUTH_TOKEN (and SEED_JUDGE_MODEL) in the api environment',
  );
  process.exit(2);
}

// eslint-disable-next-line security/detect-non-literal-fs-filename
const raw = await readFile(path.join(scenariosDir, ref.repo, `${ref.name}.json`), 'utf8');

// A run from a seed (cr:test seeds) reuses the seed's stamp: the requirements
// and the asserts must match the text the seed was built from. The seed is
// instantiated FIRST — a stale or missing seed stops the run before anything
// else exists.
// The slice of `GET /dev/seeds` that choosing a resume point needs. Declared
// here rather than imported from the route so the script stays a client of the
// API's shape, not of its implementation.
interface SeedListing {
  ref: { repo: string; scenario: string; step: string };
  manifest: { boundaryStepIndex: number } | null;
  classification: { class: 'fresh' | 'soft' | 'hard'; hard: string[]; soft: string[] };
}

interface InstantiatedSeed {
  changeRequest: CrRow;
  manifest: { stamp: string; capturedAt: string; capturedFrom: { crNumber: number } };
  classification: { class: 'fresh' | 'soft' | 'hard'; hard: string[]; soft: string[] };
}
// `--from latest` resumes from the furthest boundary the library still holds
// a usable seed for, so a failed run is retried without paying again for the
// stages it already proved. Resolving it here rather than in the operator's
// head is the point: reading `pnpm cr:seed list` and picking by eye gets the
// order wrong (the furthest boundary is the highest step INDEX, not the last
// line printed) and quietly ignores staleness. The rule itself is pure and
// lives in `core/seeds/resume.ts`; this only fetches the library and says out
// loud what was chosen and what was passed over.
let from = values.from;
if (from === 'latest') {
  const { data: library } = await api<{ data: SeedListing[] }>('/dev/seeds');
  const choice = chooseResumePoint(
    library
      .filter((s) => s.ref.repo === ref.repo && s.ref.scenario === ref.name)
      .flatMap((s) =>
        s.manifest === null
          ? []
          : [
              {
                step: s.ref.step,
                boundaryStepIndex: s.manifest.boundaryStepIndex,
                classification: s.classification,
              },
            ],
      ),
    values['no-drift'] === true ? { allowSoft: false } : {},
  );
  log(`resume: ${choice.reason}`);
  for (const skipped of choice.rejected) log(`  skipped @${skipped.step}: ${skipped.why}`);
  from = choice.from ?? undefined;
}

let stamp = new Date().toISOString();
let seeded: InstantiatedSeed | null = null;
if (from !== undefined) {
  try {
    const res = await api<{ data: InstantiatedSeed }>('/dev/seeds/instantiate', {
      method: 'POST',
      body: JSON.stringify({ repo: ref.repo, scenario: ref.name, step: from }),
    });
    seeded = res.data;
  } catch (error) {
    console.error(errorMessage(error));
    process.exit(2);
  }
  stamp = seeded.manifest.stamp;
  log(
    `seed ${ref.repo}/${ref.name}@${from}: ${seeded.classification.class} — captured ${seeded.manifest.capturedAt} from CR-${String(seeded.manifest.capturedFrom.crNumber)}`,
  );
  for (const line of seeded.classification.soft) log(`  soft: ${line}`);
}
const parsed = JSON.parse(raw.replaceAll('{stamp}', stamp)) as Scenario;
// `--producer` / `--reviewer`: a model profile for this run, in place of the scenario's own pair.
const scenario: Scenario = {
  ...parsed,
  headless: {
    producer: values.producer ?? parsed.headless.producer,
    reviewer: values.reviewer ?? parsed.headless.reviewer,
  },
};

log(
  `scenario "${ref.repo}/${scenario.name}" — stamp ${stamp}${seeded === null ? '' : ' (from seed)'}`,
);

const { data: repos } = await api<{
  data: { id: string; name: string; repoUrl: string; clonePath: string | null }[];
}>('/repositories');
// The scenario folder IS the repository: its name, or the last clonePath segment.
const repo = repos.find(
  (r) => r.name === ref.repo || (r.clonePath ?? '').split('/').at(-1) === ref.repo,
);
if (!repo) {
  console.error(`repository "${ref.repo}" not registered — run /manual-test-ready`);
  process.exit(1);
}

if (scenario.webhook === 'off') {
  // The webhook must be OFF for this scenario to prove anything: an unsigned
  // POST answers 501 when no secret is configured, 401 when one is.
  const probe = await fetch(`${API_BASE}/github/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': 'ping' },
    body: '{}',
  });
  if (probe.status !== 501) {
    log(
      `scenario "${scenario.name}" requires the webhook OFF (GITHUB_WEBHOOK_SECRET unset) — the api answered ${String(probe.status)}`,
    );
    process.exit(2);
  }
  log('webhook is off — convergence must come from the reconcile timer');
}

// A named agent this stack cannot run: the run ends FAIL with a typed cause before any step runs —
// `capability_unavailable` when a run flag (a model profile) named it, `configuration` when the
// scenario file did (post-deploy-bench 0.4, 2.2). A CR already made is cancelled first.
async function refuseUnavailable(
  error: unknown,
  made: { crId: string; crNumber: number } | null,
): Promise<never> {
  if (!(error instanceof AgentUnavailableError)) throw error;
  const cancelled = made === null ? undefined : await cancelCr(made.crId, made.crNumber);
  console.log(
    JSON.stringify(
      {
        verdict: 'FAIL',
        reason: error.message,
        cause: error.field.startsWith('--') ? 'capability_unavailable' : 'configuration',
        ...(error.activity !== null && { step: error.activity }),
        ...(made !== null && { crId: made.crId, crNumber: made.crNumber, cancelled }),
        ...(benchRun !== undefined && { benchRun }),
      },
      null,
      2,
    ),
  );
  process.exit(EXIT.fail);
}

let created: CrRow;
if (seeded === null) {
  // From stage 2 every CR is made by intake from a work item (chunk 4g).
  const made = await changeRequestThroughIntake(repo.id, scenario, stamp).catch((error: unknown) =>
    refuseUnavailable(error, null),
  );
  const res = await api<{ data: SnapshotData }>(`/change-requests/${made.crId}/snapshot`);
  created = res.data.changeRequest;
  // The seed capture knows a cr:test CR by the stamp in its title. Intake writes the title, and
  // a model may drop the work item's `[cr:test <stamp>]` suffix: put it back before the start.
  const tag = `[cr:test ${stamp}]`;
  if (created.title !== undefined && !created.title.includes(tag)) {
    await api(`/change-requests/${created.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: `${created.title} ${tag}`.slice(0, 500) }),
    });
    log(`title re-stamped: the intake's title dropped ${tag}`);
  }
} else {
  created = seeded.changeRequest;
}
const crId = created.id;
announce({ event: 'cr', scenario: `${ref.repo}/${ref.name}`, crId, crNumber: created.crNumber });
log(
  seeded === null
    ? `created CR-${String(created.crNumber)} (${crId})`
    : `instantiated CR-${String(created.crNumber)} (${crId}) from seed ${ref.name}@${String(values.from)}`,
);
if (created.autoMerge !== false) {
  // The row would let cr_closer merge into the target branch. That is not a
  // test any more; do not start it.
  log(
    `CR-${String(created.crNumber)} came back with autoMerge=${JSON.stringify(created.autoMerge)} — the api did not take the no-merge flag; not starting`,
  );
  process.exit(2);
}
const targetShaBefore = await targetBranchSha(created.targetBranch, repo);
log(`target ${created.targetBranch} is at ${targetShaBefore.slice(0, 7)} before start`);

// Before the workflow resolves a single step: this CR runs headless end to end.
// A CR made through intake carries the pins from its approve; a seeded one is
// pinned here.
if (seeded !== null) {
  const pins = await headlessPins(repo.id, scenario).catch((error: unknown) =>
    refuseUnavailable(error, { crId, crNumber: created.crNumber }),
  );
  for (const pin of pins) {
    await api('/activity-assignments', {
      method: 'PUT',
      body: JSON.stringify({ ...pin, ...changeRequestScope(crId) }),
    });
  }
}
if (scenario.assuranceLevelPin !== undefined) {
  await api(`/change-requests/${crId}`, {
    method: 'PATCH',
    body: JSON.stringify({ assuranceLevelPin: scenario.assuranceLevelPin }),
  });
  log(`pin assurance level: L${String(scenario.assuranceLevelPin)} (this CR only)`);
}

// A seeded CR starts on the sliced definition with its prior results handed in. Either start is
// exempt from the overlap hold (functional-area-hierarchy 1.8): a test run starts whatever else
// is open on the rig; its CR still counts as started work for every other start.
const started = await api<{ workflowId: string }>(
  seeded === null ? `/dev/change-requests/${crId}/start` : `/dev/seeds/${crId}/start`,
  {
    method: 'POST',
    ...(stopAfter !== undefined && { body: JSON.stringify({ stopAfter }) }),
  },
);
if (stopAfter !== undefined) log(`stop point: after ${stopAfter}`);
const startedFrom = seeded === null ? '' : ` (from the step after ${String(values.from)})`;
log(`workflow started: ${started.workflowId}${startedFrom}`);

// ── seeds: capture every boundary this run passes (`--seed`) ──────────────
//
// A boundary is passed once the CR is on a later step: the status projection
// names the current step, and any record of a later step's activity says the
// same. Capture is a pure function of (CR, boundary) on the server, so the
// poll that first sees it passed is as good as the moment it was passed.
const seedOutcome = { written: [] as string[], kept: [] as string[], rejected: [] as string[] };
const seedSettled = new Set<string>();
const seedWarned = new Set<string>();

function currentStepIndex(steps: WorkflowStepRow[], snap: SnapshotData): number {
  const status = snap.changeRequest.status;
  if (['completed', 'failed', 'cancelled'].includes(status)) return Number.POSITIVE_INFINITY;
  const fromStatus = steps.find((s) => s.config.statusOnEntry === status)?.stepIndex ?? -1;
  const typeToStep = new Map<string, number>();
  for (const s of steps) for (const t of activityTypesOfStep(s)) typeToStep.set(t, s.stepIndex);
  let fromRecords = -1;
  for (const r of snap.crActivityRecords) {
    const idx = typeToStep.get(r.activityType);
    if (idx !== undefined && idx > fromRecords) fromRecords = idx;
  }
  return Math.max(fromStatus, fromRecords);
}

// What the api said about one capture, folded into the run's seed outcome.
function recordSeedOutcome(name: string, error: unknown): void {
  const message = errorMessage(error);
  switch (codeOf(error)) {
    case 'SEED_EXISTS': {
      seedSettled.add(name);
      seedOutcome.kept.push(name);
      log(`seed ${ref.name}@${name}: exists, kept`);
      break;
    }
    case 'SEED_REJECTED': {
      seedSettled.add(name);
      seedOutcome.rejected.push(name);
      log(`seed ${ref.name}@${name}: NOT written — ${message}`);
      break;
    }
    case 'SEED_NOT_CAPTURABLE': {
      // Usually the deliveredSha landing a poll after the record: retried.
      if (!seedWarned.has(name)) log(`seed ${ref.name}@${name}: not yet — ${message}`);
      seedWarned.add(name);
      break;
    }
    default: {
      throw error;
    }
  }
}

async function captureSeed(name: string): Promise<void> {
  try {
    const { data } = await api<{ data: { dir: string } }>('/dev/seeds/capture', {
      method: 'POST',
      body: JSON.stringify({
        changeRequestId: crId,
        repo: ref.repo,
        scenario: ref.name,
        step: name,
      }),
    });
    seedSettled.add(name);
    seedOutcome.written.push(name);
    log(`seed ${ref.name}@${name}: written → ${data.dir}`);
  } catch (error) {
    recordSeedOutcome(name, error);
  }
}

async function captureSeeds(snap: SnapshotData): Promise<void> {
  if (!capturing) return;
  const steps = snap.workflowDefinition?.steps ?? [];
  const current = currentStepIndex(steps, snap);
  for (const b of seedableBoundaries(steps)) {
    if (values.until !== undefined && b.name !== values.until) continue;
    if (b.stepIndex < current && !seedSettled.has(b.name)) await captureSeed(b.name);
  }
}

// `--until`: the one boundary's seed is settled (written, kept or refused): the run has done its
// work. `--stop-after`: the run waits at its stop point.
function untilSettled(): boolean {
  return values.until !== undefined && seedSettled.has(values.until);
}
function atStop(snap: SnapshotData): boolean {
  return stopAfter !== undefined && (snap.stop?.stoppedAt ?? null) !== null;
}

const totalDeadline = Date.now() + (scenario.totalTimeoutMin ?? 45) * 60_000;
const sessionTimeoutMs = (scenario.sessionTimeoutMin ?? 12) * 60_000;
const seenActivities = new Set<string>();
const seenPhases = new Set<string>();
const sessions = new Map<string, LiveSession>();
let lastStatus = '';
let finalSnapshot: SnapshotData | null = null;
let sessionFailure: string | null = null;
// A CR that went `blocked` (a step failed for good) will never reach a final
// status on its own; polling it to the deadline only delays the verdict.
let blockedFailure: string | null = null;
// Its typed cause (post-deploy-bench 2.2), when the failed records carry one.
let blockedCause: { cause: string; step?: string } | Record<string, never> = {};
// The run ended early on purpose: its seed is settled (`--until`) or it waits at its stop.
let endedEarly: 'until' | 'stop' | null = null;

while (Date.now() < totalDeadline && sessionFailure === null) {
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
    log(`status: ${lastStatus === '' ? '(new)' : lastStatus} → ${snap.changeRequest.status}`);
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
    const pKey = `${p.phase.id}:${p.phase.status}`;
    if (!seenPhases.has(pKey)) {
      seenPhases.add(pKey);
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

  await captureSeeds(snap);
  if (untilSettled()) {
    endedEarly = 'until';
    break;
  }
  if (atStop(snap)) {
    endedEarly = 'stop';
    break;
  }
  if (['completed', 'failed', 'cancelled'].includes(snap.changeRequest.status)) {
    finalSnapshot = snap;
    break;
  }
  // `blocked` is terminal ONLY when nothing the scenario can answer is still
  // parked. A gate whose validator this run pinned to the `human` agent (every
  // activity in `scenario.verdicts` — the merge gate, always) parks a ticket
  // AND blocks the change request, because that is what waiting on a person
  // looks like from the outside. Breaking here read that wait as a failure and
  // never resolved the very ticket the pin exists to create: the ledgerly run
  // walked the whole pipeline, parked `cr_reviewer`, and failed with "CR
  // blocked with no failed activity" one step from the merge.
  const scriptedPending = snap.openTickets.some(
    (t) => t.status === 'pending' && scenario.verdicts?.[t.activityType] !== undefined,
  );
  if (snap.changeRequest.status === 'blocked' && !scriptedPending) {
    blockedFailure = blockedReason(snap);
    const typed = blockedCauseOf(
      [...snap.crActivityRecords, ...(snap.phases ?? []).flatMap((p) => p.activityRecords)],
      (snap.gateExhaustions ?? []).length > 0,
    );
    if (typed !== undefined) blockedCause = typed;
    break;
  }

  const pendingIds = new Set(
    snap.openTickets.filter((t) => t.status === 'pending').map((t) => t.id),
  );

  // Start a real session for every newly-parked interactive ticket — unless
  // the scenario scripts a verdict for this activity type, in which case
  // resolve it directly with no session (a human who clicks first still
  // wins: the resolve 409s and is treated as a no-op).
  for (const t of snap.openTickets) {
    if (t.status !== 'pending' || sessions.has(t.id)) continue;
    const scriptedVerdict = scenario.verdicts?.[t.activityType];
    if (scriptedVerdict !== undefined) {
      try {
        await api(`/change-requests/${crId}/tickets/${t.id}/resolve`, {
          method: 'POST',
          body: JSON.stringify({
            outcome: scriptedVerdict,
            comments: '[cr:test scripted verdict]',
          }),
        });
        log(`ticket ${t.activityType}: scripted verdict ${scriptedVerdict}`);
      } catch (error) {
        if (statusOf(error) === 409) {
          log(`ticket ${t.activityType}: already resolved (human beat the script)`);
        } else {
          throw error;
        }
      }
      continue;
    }
    const live = await startSession(crId, t);
    if (live !== null) sessions.set(t.id, live);
  }

  // Watch running sessions: deliverable settled → submit; timeout → FAIL.
  for (const live of sessions.values()) {
    if (live.submitted) continue;
    if (!pendingIds.has(live.ticket.id)) {
      // Resolved by someone else (human at the browser, webhook) — fine.
      live.submitted = true;
      continue;
    }
    if ((await fileSettled(live.absPath)) || draftSubmitted(snap, live)) {
      await submitSession(crId, live);
      live.submitted = true;
    } else if (Date.now() - live.startedAt > sessionTimeoutMs) {
      sessionFailure = `session for ${live.ticket.activityType} produced no deliverable within ${String(
        scenario.sessionTimeoutMin ?? 12,
      )} min`;
      try {
        await api(`/change-requests/${crId}/tickets/${live.ticket.id}/session/cancel`, {
          method: 'POST',
        });
      } catch {
        // best-effort cancel; the failure verdict below is what matters
      }
    }
  }

  await sleep(POLL_MS);
}

// Why a `blocked` CR blocked — the fact a triage needs first, so the verdict
// carries it.
//
// A failed activity is only ONE of the two ways to get here. The other is a
// gate that used up its cycles with must-fix comments outstanding: every
// review SUCCEEDED, the producer and the reviewers simply never converged.
// Reporting that as "no failed activity recorded" sent the reader looking for
// a crash that does not exist, when the snapshot already carries the reason
// and the comments that are still standing.
function blockedReason(snap: SnapshotData): string {
  const failed = [
    ...snap.crActivityRecords,
    ...(snap.phases ?? []).flatMap((p) => p.activityRecords),
  ].filter((a) => a.status === 'failed');
  if (failed.length > 0) {
    return failed
      .map((a) => `${a.activityType} failed: ${a.errorMessage ?? '(no error message recorded)'}`)
      .join(' | ');
  }
  const exhausted = snap.gateExhaustions ?? [];
  if (exhausted.length > 0) {
    return exhausted
      .map(
        (g) =>
          `gate cycles exhausted with must-fix comments outstanding — ` +
          `${g.producer} vs ${g.validators.join(', ')}: ${g.accumulated.join(' ')}`,
      )
      .join(' | ');
  }
  return 'CR blocked with no failed activity and no gate exhaustion recorded';
}

// ── verdict ────────────────────────────────────────────────────────────────

// Where this run's wall clock and tokens went, read straight from the rows the
// run just wrote. Printed on EVERY exit path — a FAIL is as worth measuring as
// a PASS — and it is what makes every release-gate run a measurement run too
// (cr-test-pipeline-latency Phase 1).
//
// Best-effort by construction: the verdict is the contract, and a database
// hiccup while formatting a table must never turn a PASS into a FAIL.
async function timingTable(): Promise<{
  table: string;
  resubmits: { wasted: number; activities: { activityType: string; submits: number }[] };
} | null> {
  const prisma = new PrismaClient({
    // A bench also holds a parent CLI pool; leave capacity for the shared stack's services.
    adapter: new PrismaPg({
      connectionString: process.env['DATABASE_URL'] ?? '',
      max: 2,
      application_name: 'rogo-cr-test',
    }),
  });
  try {
    const report = await timingReport(prisma, crId);
    return {
      table: renderTiming(report),
      resubmits: {
        wasted: report.resubmitted.reduce((n, r) => n + r.submits - 1, 0),
        activities: report.resubmitted.map((r) => ({
          activityType: r.activityType,
          submits: r.submits,
        })),
      },
    };
  } catch (error) {
    log(`timing table unavailable: ${errorMessage(error)}`);
    return null;
  } finally {
    await prisma.$disconnect();
  }
}

const timing = await timingTable();

function emit(payload: Record<string, unknown>, code: number): never {
  // Above the JSON, never below it: callers parse the last line as the verdict.
  if (timing !== null) console.log(timing.table);
  console.log(
    JSON.stringify(
      // A run where nine submissions were rejected does not print a bare PASS
      // (contract-submit-retry-loops Phase 1). It is NOT a failure — the retries
      // succeeded and the asserts held — but it is the tax this plan exists to
      // remove, and a verdict that omitted it is how it stayed invisible. On
      // every exit path, because a FAIL wastes the same round-trips.
      timing !== null && timing.resubmits.wasted > 0
        ? { ...payload, resubmits: timing.resubmits }
        : payload,
      null,
      2,
    ),
  );
  process.exit(code);
}

// A run ended early on purpose is cancelled once it is read: nothing past the point it was run to
// is wanted, and a parked CR would hold its worktree and its slot.
async function cancelCr(id: string, crNumber: number): Promise<boolean> {
  try {
    await api(`/change-requests/${id}/cancel`, { method: 'POST' });
    log(`CR-${String(crNumber)} cancelled`);
    return true;
  } catch (error) {
    log(`cancel of CR-${String(crNumber)} failed: ${errorMessage(error)}`);
    return false;
  }
}
function cancelOwnCr(): Promise<boolean> {
  return cancelCr(crId, created.crNumber);
}

if (endedEarly !== null) {
  const seededFrom =
    seeded === null
      ? undefined
      : {
          seed: `${ref.repo}/${ref.name}@${String(values.from)}`,
          class: seeded.classification.class,
          drift: seeded.classification.soft,
        };
  const { payload, code } = await endEarly(
    {
      kind: endedEarly,
      scenario: `${ref.repo}/${scenario.name}`,
      crNumber: created.crNumber,
      crId,
      seedName: ref.name,
      ...(values.until !== undefined && { until: values.until, seeds: seedOutcome }),
      ...(stopAfter !== undefined && { stopAfter }),
      ...(seededFrom !== undefined && { seededFrom }),
      ...(benchRun !== undefined && { benchRun }),
    },
    cancelOwnCr,
  );
  emit(payload, code);
}

// The bench run this child belongs to, in every verdict below (`--bench-run`).
const bench = benchRun === undefined ? {} : { benchRun };
if (sessionFailure !== null) {
  emit({ verdict: 'FAIL', reason: sessionFailure, cause: 'infrastructure', crId, ...bench }, 1);
}
if (blockedFailure !== null) {
  emit({ verdict: 'FAIL', reason: blockedFailure, ...blockedCause, crId, lastStatus, ...bench }, 1);
}
if (finalSnapshot === null) {
  emit(
    {
      verdict: 'FAIL',
      reason: `total timeout after ${String(scenario.totalTimeoutMin ?? 45)} min`,
      cause: 'infrastructure',
      crId,
      lastStatus,
      ...bench,
    },
    1,
  );
}

const finalPhases = finalSnapshot.phases ?? [];
const asserts = await runAsserts(
  scenario,
  finalSnapshot.changeRequest,
  finalSnapshot.crActivityRecords,
  repo,
  finalPhases,
  targetShaBefore,
);
const allPass = asserts.every((a) => a.pass);
// After the asserts have read it: the PR is evidence, not a pending change.
const prClosed = await closeOwnPr(finalSnapshot.changeRequest, repo);
emit(
  {
    verdict: allPass ? 'PASS' : 'FAIL',
    // A failed assert is the change's: what the run delivered is not what the scenario expects.
    ...(!allPass && { cause: 'regression' }),
    ...bench,
    scenario: `${ref.repo}/${scenario.name}`,
    crNumber: finalSnapshot.changeRequest.crNumber,
    crId,
    prUrl: finalSnapshot.changeRequest.prUrl,
    prClosed,
    targetBranch: `${finalSnapshot.changeRequest.targetBranch}@${targetShaBefore.slice(0, 7)}`,
    phaseCount: finalPhases.length,
    ...(seeded !== null && {
      seededFrom: {
        seed: `${ref.repo}/${ref.name}@${String(values.from)}`,
        class: seeded.classification.class,
        drift: seeded.classification.soft,
      },
    }),
    ...(values.seed === true && { seeds: seedOutcome }),
    asserts,
  },
  allPass ? 0 : 1,
);
