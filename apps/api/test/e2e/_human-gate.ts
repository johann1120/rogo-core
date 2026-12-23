// Shared rig for the human-gate e2e specs (architecture-review Phase 9): a
// fixture bare under DATA_DIR, an org tree, one activity type pointed at the
// Human agent for that repository, and the drive to the first park.
/* eslint-disable sonarjs/os-command -- container names and SQL are controlled constants */

import { execSync } from 'node:child_process';
import type { PlanFile } from '@rogo/api-schemas';

import { expect } from 'vitest';

import { API_CONTAINER, dataDir, E2E_PROJECT, expectOk, http, PG_CONTAINER } from './_setup.js';

// The functional area list a scripted design carries on a mapless fixture repository (15-functional-
// domain-gates): the Null intake's one `unmapped` entry, kept as it came. A design's submit requires
// `functionalAreas`, and a gated CR's design that drops an incoming entry without saying so is
// refused (`functional_area_dropped_silently`). The Null designer builds the same list itself
// (`nullDesignPayload(…, { incoming, areaIndex })`); a scripted run states it.
export const MAPLESS_LIST = {
  functionalAreas: [
    {
      status: 'existing' as const,
      functionalAreaId: 'unmapped',
      role: 'primary' as const,
      reason: 'the Null intake reads no code map',
    },
  ],
  droppedFunctionalAreas: [],
};

export function dockerExec(container: string, cmd: string): string {
  return execSync(`docker exec ${container} sh -c ${JSON.stringify(cmd)}`, { encoding: 'utf8' });
}

export function psql(sql: string): string {
  return dockerExec(PG_CONTAINER, `psql -U rogo -d rogo -tA -c "${sql}"`).trim();
}

// Under DATA_DIR, not /tmp: the bare is cloned by `docker exec` in the api
// container but pushed to by the system agents in the WORKER container, and
// DATA_DIR is the one path both share (architecture-review Phase 4).
export function seedFixtureRepo(name: string): string {
  const bare = `${dataDir()}/fixtures/${name}.git`;
  const seed = `/tmp/${name}-seed`;
  dockerExec(API_CONTAINER, `rm -rf ${seed} ${bare}`);
  const commit = ['git', 'commit', '-m', 'init', '-q'].join(' ');
  dockerExec(
    API_CONTAINER,
    `mkdir -p ${seed} && cd ${seed} && git init -b develop -q && \
     git config user.email rogo-bot@example.com && git config user.name 'Rogo Bot' && \
     echo 'fixture' > README.md && git add . && ${commit} && \
     git clone --bare ${seed} ${bare} -q`,
  );
  return bare;
}

interface Agent {
  id: string;
  type: string;
}
export interface OpenTicket {
  id: string;
  kind: string;
  activityType: string;
  // Null for a CR-level ticket; the phase's id for a ticket inside a phase.
  phaseId: string | null;
  stepKey: string | null;
}

// Finish a STRUCTURED producer step the way a real person does: write the
// contract's `result.json` in place into the step folder of the CR's worktree —
// never a commit (_plans/cr-lands-as-one-commit.md D6) — then ask Rogo to
// reconcile, which imports it into its store.
//
// Not the resolve endpoint, deliberately. `POST /tickets/:id/resolve` is a
// SCRIBE for verdicts — it carries an outcome and a comment, which is all a
// review needs — and a structured producer step's deliverable is a filled-in
// form it has no field for. `developer` became such a step when it took the
// `developer@1` contract, so the old `{ outcome: 'completed' }` call now fails
// with "structured step has no submitted payload to deliver". Writing the file is
// the path the step's `instructions.md` tells a person to use.
//
// `create`-only file changes, mirroring `nullFileChangesPayload`: the developer
// gate checks `modify`/`delete` against a worktree snapshot taken BEFORE the
// run, so naming a created path is the one thing that never couples this helper
// to what the fixture repo happens to contain.
export async function deliverStructuredResult(
  crId: string,
  ticket: OpenTicket,
  payload: unknown,
  // Files the delivery writes beside its result (repo-relative), each with one comment line.
  files: readonly string[] = [],
  // What a file holds instead of the comment line, by its path.
  bodies: ReadonlyMap<string, string> = new Map(),
): Promise<void> {
  if (ticket.stepKey === null) throw new Error(`ticket ${ticket.id} has no stepKey`);
  const worktree = psql(
    `SELECT worktree_path FROM change_requests.change_requests WHERE id='${crId}'`,
  );
  const crNumber = psql(`SELECT cr_number FROM change_requests.change_requests WHERE id='${crId}'`);
  const crSlug = psql(`SELECT slug FROM change_requests.change_requests WHERE id='${crId}'`);
  const dir = `_rogo/change-requests/CR-${crNumber}-${crSlug}/steps/${ticket.stepKey}`;
  const body = JSON.stringify(payload);
  // base64 through the pipe: the payload is JSON full of double quotes, and it
  // travels `execSync` → `docker exec sh -c "…"` → the shell. Every quoting
  // scheme that survives one of those hops is mangled by another; a heredoc
  // loses its newlines. One opaque token does not.
  const b64 = Buffer.from(body, 'utf8').toString('base64');
  const writes = files
    .map((file) => {
      const parent = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.';
      const content = Buffer.from(
        bodies.get(file) ?? '// Written by the e2e developer.\n',
        'utf8',
      ).toString('base64');
      return `mkdir -p ${worktree}/${parent} && echo ${content} | base64 -d > ${worktree}/${file} && git -C ${worktree} add ${file} && `;
    })
    .join('');
  dockerExec(
    API_CONTAINER,
    writes +
      `mkdir -p ${worktree}/${dir} && echo ${b64} | base64 -d > ${worktree}/${dir}/result.json.tmp && ` +
      `mv ${worktree}/${dir}/result.json.tmp ${worktree}/${dir}/result.json`,
  );
  // The manual rescan — the same sweep that picks up a person's file.
  expect((await http('POST', `/api/change-requests/${crId}/reconcile`)).status).toBeLessThan(300);
}

function namedTests(crId: string): Map<string, string[]> {
  const designed = psql(
    `SELECT COALESCE(jsonb_agg(v), '[]') FROM change_requests.activity_records r, jsonb_path_query(r.output_data, 'strict $.**.verification[*]') v WHERE r.change_request_id='${crId}' AND r.activity_type='detailed_design'`,
  );
  const decided = psql(
    `SELECT COALESCE(jsonb_agg(v), '[]') FROM change_requests.activity_records r, jsonb_path_query(r.output_data, 'strict $.**.cases[*]') v WHERE r.change_request_id='${crId}' AND r.activity_type='test_determination' AND r.status='success'`,
  );
  const entries = [
    ...(JSON.parse(designed) as { specs?: string[]; cases?: string[] }[]),
    ...(JSON.parse(decided) as { spec?: string; title?: string }[]).flatMap((entry) =>
      entry.spec === undefined || entry.title === undefined
        ? []
        : [{ specs: [entry.spec], cases: [entry.title] }],
    ),
  ];
  const bySpec = new Map<string, string[]>();
  for (const entry of entries) {
    for (const spec of entry.specs ?? []) {
      bySpec.set(spec, [...new Set([...(bySpec.get(spec) ?? []), ...(entry.cases ?? [])])]);
    }
  }
  return bySpec;
}

function specBody(titles: readonly string[]): string {
  const tests = titles.map((title) => `it(${JSON.stringify(title)}, () => {});`);
  return ['// Written by the e2e developer.', ...tests, ''].join('\n');
}

// `developer@1`. `create`-only, mirroring `nullFileChangesPayload`.
export async function deliverDeveloperResult(crId: string, ticket: OpenTicket): Promise<void> {
  const snapshot = expectOk(
    await http<{
      data: {
        plan: PlanFile | null;
        phases: { phase: { id: string; phaseNumber: number } }[];
      };
    }>('GET', `/api/change-requests/${crId}/snapshot`),
  ).data;
  const number = snapshot.phases.find((entry) => entry.phase.id === ticket.phaseId)?.phase
    .phaseNumber;
  const phase = number === undefined ? undefined : snapshot.plan?.phases[number - 1];
  if (phase === undefined || phase.steps.length === 0)
    throw new Error(`developer ticket ${ticket.id} has no readable planned steps`);
  // The specs its phase names, written as a developer writes them: the code review holds the plan's
  // last phase to every spec the design names (design-levels-adoption 7.2).
  const specs = [...new Set([...phase.files, ...phase.steps.flatMap((s) => s.files)])].filter(
    (file) => /\.(spec|test)\.[cm]?[jt]sx?$/.test(file) && file !== 'src/change.spec.ts',
  );
  return deliverStructuredResult(
    crId,
    ticket,
    {
      summary: ['Implemented the phase: one change at its single call site, pinned with a test.'],
      steps: phase.steps.map((step) => ({ step: step.id, status: 'done' })),
      fileChanges: [
        {
          filePath: 'src/change.ts',
          operation: 'create',
          isTest: false,
          summary: ['The behaviour this phase delivers.'],
        },
        {
          filePath: 'src/change.spec.ts',
          operation: 'create',
          isTest: true,
          summary: ['Covers the behaviour added in src/change.ts.'],
        },
        ...specs.map((filePath) => ({
          filePath,
          operation: 'create',
          isTest: true,
          summary: ['The spec named for the requirements this phase satisfies.'],
        })),
      ],
    },
    ['src/change.spec.ts', ...specs],
    new Map([...namedTests(crId)].map(([spec, titles]) => [spec, specBody(titles)])),
  );
}

// `code_review@1`, approving. Unlike a design review there is no verdict route
// for code review, so writing the result file in place is the only path a person has.
// An approval carries no findings — the schema refuses a blocking finding on an
// approve, which is a `revise` written the wrong way round.
export function approveCodeReview(crId: string, ticket: OpenTicket): Promise<void> {
  return deliverStructuredResult(crId, ticket, {
    verdict: 'approve',
    findings: [],
    suppressedNitCount: 0,
    summary: ['Approved: the change is small and matches the phase plan.'],
    documentConformance: [],
  });
}

export async function humanAgentId(): Promise<string> {
  const res = expectOk(await http<{ data: Agent[] }>('GET', '/api/agents?limit=100'));
  const agent = res.data.find((a) => a.type === 'human');
  if (!agent) throw new Error('human agent not seeded');
  return agent.id;
}

export async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs: number): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v !== null) return v;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`condition not met within ${String(timeoutMs)}ms`);
}

export async function createOrgWithRepo(
  prefix: string,
  repoUrl: string,
): Promise<{ clientId: string; repositoryId: string }> {
  const ts = String(Date.now());
  const client = expectOk(
    await http<{ data: { id: string } }>('POST', '/api/clients', { name: `${prefix} ${ts}` }),
  );
  const customer = expectOk(
    await http<{ data: { id: string } }>('POST', '/api/customers', {
      clientId: client.data.id,
      name: `cust ${ts}`,
    }),
  );
  const product = expectOk(
    await http<{ data: { id: string } }>('POST', '/api/products', {
      customerId: customer.data.id,
      name: `prod ${ts}`,
    }),
  );
  const project = expectOk(
    await http<{ data: { id: string } }>('POST', '/api/projects', {
      productId: product.data.id,
      name: `proj ${ts}`,
    }),
  );
  const repo = expectOk(
    await http<{ data: { id: string } }>('POST', '/api/repositories', {
      projectId: project.data.id,
      name: `repo ${ts}`,
      repoUrl,
      defaultBranch: 'develop',
    }),
  );
  return { clientId: client.data.id, repositoryId: repo.data.id };
}

// EVERY level of a review, not one of them.
//
// Which validator activity actually runs is the assurance level's answer, and
// the level is derived at run time (`validators_by_level` in the step table).
// A spec that assigns the human to `design_review_l1` alone is betting on the
// level landing at 1 — and in the hermetic pipeline it never does: the Null
// producer's canned payload hoists `oneWayDoor: true`, which raises the gate to
// L3, so the L1 activity is never scheduled and the human is never asked.
//
// These specs are about a HUMAN validating a gate, not about a level. Assigning
// all three means whichever level the gate resolves to is the one the person
// gets, and the spec stops depending on machinery it is not testing.
export function reviewLevels(base: 'design_review' | 'code_review' | 'plan_review'): string[] {
  return [`${base}_l1`, `${base}_l2`, `${base}_l3`];
}

export async function assignHuman(
  activityType: string | string[],
  repositoryId: string,
): Promise<void> {
  const agentId = await humanAgentId();
  for (const type of Array.isArray(activityType) ? activityType : [activityType]) {
    expect(
      (
        await http('PUT', '/api/activity-assignments', {
          activityType: type,
          agentId,
          scopeLevel: 'repository',
          scopeId: repositoryId,
        })
      ).status,
    ).toBeLessThan(300);
  }
}

export function crStatus(crId: string): string {
  return psql(`SELECT status FROM change_requests.change_requests WHERE id='${crId}'`);
}

// Wait for a CR to reach one of `targets`, and FAIL FAST otherwise:
//   • a terminal status that is not a target fails at once;
//   • no activity record created or updated for `stallMs` fails at once —
//     a CR that has not moved in 45 s is not going to, and sitting out a
//     240 s timeout to learn that is what turned one bad seed into a
//     ten-minute red gate.
// The message carries what to look at next, so the diagnosis starts from the
// failure line, not from a second run.
export async function waitForCrStatus(
  crId: string,
  targets: readonly string[],
  opts: { timeoutMs: number; stallMs?: number },
): Promise<string> {
  const stallMs = opts.stallMs ?? 45_000;
  const start = Date.now();
  let lastFingerprint = '';
  let lastChange = start;
  let status = '';
  while (Date.now() - start < opts.timeoutMs) {
    status = crStatus(crId);
    if (targets.includes(status)) return status;
    if (['failed', 'cancelled', 'completed'].includes(status)) {
      throw new Error(
        `CR ${crId} reached '${status}' but the spec was waiting for ${targets.join('|')} — ${diagnosisHint(crId)}`,
      );
    }
    const fingerprint = `${status}:${psql(
      `SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '') FROM change_requests.activity_records WHERE change_request_id='${crId}'`,
    )}`;
    if (fingerprint !== lastFingerprint) {
      lastFingerprint = fingerprint;
      lastChange = Date.now();
    } else if (Date.now() - lastChange > stallMs) {
      throw new Error(
        `CR ${crId} stalled: status '${status}', no activity record changed for ${String(stallMs)}ms — ${diagnosisHint(crId)}`,
      );
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `CR ${crId} never reached ${targets.join('|')} within ${String(opts.timeoutMs)}ms (last: '${status}') — ${diagnosisHint(crId)}`,
  );
}

function diagnosisHint(crId: string): string {
  const records = psql(
    `SELECT string_agg(activity_type || '=' || status, ', ' ORDER BY created_at) FROM change_requests.activity_records WHERE change_request_id='${crId}'`,
  );
  return `records [${records}]; next: docker logs ${E2E_PROJECT}-worker-1 | grep -i error, and the CR's global assignments (a step on a harness this stack cannot reach stalls exactly like this)`;
}

export async function openTickets(crId: string): Promise<OpenTicket[]> {
  return expectOk(
    await http<{ data: OpenTicket[] }>('GET', `/api/change-requests/${crId}/tickets/open`),
  ).data;
}

// Start a CR and wait until it parks `blocked` on the given human ticket.
// Accepts several activity types for the same reason `assignHuman` does — the
// gate picks the validator by level at run time.
//
// Made through `/dev/change-requests`: from stage 2's chunk 4c a CR starts
// only with an intake result, and that route gives it the Null intake's, so
// the run begins at design triage. `pin` puts the Human agent on the given
// activity types at the CR's own scope rather than the repository's
// (`assignHuman`) — for a spec that wants THIS CR parked and no other.
export async function startToHumanPark(
  repositoryId: string,
  title: string,
  activityType: string | string[],
  opts: { pin?: boolean; requirements?: string } = {},
): Promise<{ crId: string; ticket: OpenTicket }> {
  const wanted = new Set(Array.isArray(activityType) ? activityType : [activityType]);
  const agentId = opts.pin === true ? await humanAgentId() : null;
  const created = expectOk(
    await http<{ data: { id: string } }>('POST', '/api/dev/change-requests', {
      repositoryId,
      title,
      requirements: opts.requirements ?? `# ${title}\n`,
      ...(agentId !== null && {
        assignments: [...wanted].map((type) => ({ activityType: type, agentId })),
      }),
    }),
  );
  const crId = created.data.id;
  expect((await http('POST', `/api/change-requests/${crId}/start`)).status).toBe(202);
  const ticket = await waitFor(async () => {
    if (crStatus(crId) !== 'blocked') return null;
    return (await openTickets(crId)).find((t) => wanted.has(t.activityType)) ?? null;
  }, 120_000);
  expect(ticket.kind).toBe('human');
  return { crId, ticket };
}

// A NEW pending ticket for the slot (different id from `previousId`).
export function waitForNewTicket(
  crId: string,
  activityType: string | string[],
  previousId: string,
): Promise<OpenTicket> {
  const wanted = new Set(Array.isArray(activityType) ? activityType : [activityType]);
  return waitFor(async () => {
    if (crStatus(crId) !== 'blocked') return null;
    const t = (await openTickets(crId)).find((x) => wanted.has(x.activityType));
    return t !== undefined && t.id !== previousId ? t : null;
  }, 120_000);
}

export function ticketRow(ticketId: string): { status: string; stepKey: string } {
  const [status, stepKey] = psql(
    `SELECT status, COALESCE(step_key,'') FROM agent_execution.interactive_tickets WHERE id='${ticketId}'`,
  ).split('|');
  return { status: status ?? '', stepKey: stepKey ?? '' };
}
