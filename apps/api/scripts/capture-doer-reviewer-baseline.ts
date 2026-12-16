// Capture the doer/reviewer behaviour baseline's real records (plan-review-on-the-shared-doer-
// reviewer-base, step 0.4) from a copy of prod: one real `activity_records` row per level and side,
// CR-16's records, panel members and consolidators, developer records with `deliveredTree`, and the
// final review's, scrubbed into `test/fixtures/behaviour-baseline/doer-reviewer/records/`.
//
//   pnpm copy:from prod                                    # the copy, `rogo-copy` (operator's)
//   pnpm --filter @rogo/api exec tsx scripts/capture-doer-reviewer-baseline.ts [--container <name>]
//   pnpm exec biome format --write test/fixtures/behaviour-baseline/doer-reviewer   # from apps/api
//
// Read-only: every query runs in `psql` inside the copy's Postgres container, in a read-only
// transaction (`default_transaction_read_only=on`), SELECT only. Nothing is written to the copy.
// The records are named in `MANIFEST` by their id (stable in prod) and CR-16 by its number; a CR
// is found by its number in `rogo-mvp`. Each record keeps every column a reader reads; what is
// scrubbed is said in `scrubbed` (and in the fixtures README):
//
//   - host paths: the copy's source root (`/Users/<you>/…/_copy/source/`) reads `/srv/rogo/source/`,
//     any other `/Users/<name>` reads `/home/operator`;
//   - emails, and anything shaped like a credential (GitHub, OpenAI-style, Slack, AWS keys, JWTs,
//     bearer tokens), read `[scrubbed]`;
//   - `outputData.toolCalls` (the run's crash-proof draft of its tool calls, read only to resume an
//     open draft — no reader of a finished record reads it): each call keeps its `tool`, its
//     `input` reads `{}` — the shape the draft schema parses, without the tens of MB of inputs.

/* eslint-disable sonarjs/no-os-command-from-path -- `docker` from PATH, as the other scripts run their tools; fixed arguments, the SQL built from the manifest's constants */
/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = fileURLToPath(
  new URL('../test/fixtures/behaviour-baseline/doer-reviewer/records/', import.meta.url),
);
const REPOSITORY = 'rogo-mvp';

interface CrPick {
  crNumber: number;
  // Why these records: what of the baseline they stand for.
  why: string;
  // Every record of the CR, or these ids.
  ids: 'all' | readonly string[];
}

// One real record per level and side, each beside the records its gate pairs it with, so the
// readers that join a doer to its review (the audit's ledger, the gate models) see a real pair.
const MANIFEST: readonly CrPick[] = [
  {
    crNumber: 2,
    why: 'assurance L1 everywhere: two-round design and plan gates (L1 rejected, revise, approved), a phase developer and its L1 code review, the final review',
    ids: [
      '0054f263-7c07-468a-af20-ccc85b081a3a', // request_intake
      '357f59d8-a4c8-537c-8584-b7f636226ede', // design_triage
      'c886c3e0-bc19-5f6d-83de-5d9311a51781', // solution_architect c1
      '39bd1525-e5ae-55fe-97be-e0cb0f7a806b', // design_review_l1 c1 rejected
      '6ba31df7-88f1-5f75-b38b-6d8d4626f11c', // solution_architect c2 (revise)
      'e561fffa-5bb5-5ca2-adae-5ce251fb4394', // design_review_l1 c2 approved
      '3b7fdf3f-40eb-5c33-8311-e44b39565f0f', // release_planner c1
      '4ae491d7-6e4d-5703-9f86-47d00db5ce3b', // plan_review_l1 c1 rejected
      '8c774d3b-4d1e-52ab-9ddc-b528bc2c8632', // release_planner c2 (revise)
      '427b14e6-d789-5a34-b134-301d3dc51536', // plan_review_l1 c2 approved
      'e4304e98-3c15-5f32-a31f-6a521a6a0ea9', // developer phase 1 c1
      'b0a18508-f5a8-57c8-998f-1e73d653066d', // code_review_l1 phase 1 c1
      'a255523a-9ddd-5aa0-9a1e-611fc8e85fb8', // cr_reviewer c1
    ],
  },
  {
    crNumber: 13,
    why: 'assurance L2 everywhere: panel consolidators of both designs, developers with deliveredTree, a failed verification and two revises with fixes, the L2 code review, the final review',
    ids: [
      '65b7631b-ea3f-4b60-ae5f-e2fc530b2f6c', // request_intake
      'e5d03cd0-b6e5-475a-981d-a700889a4f01', // design_triage
      '7a839876-2369-41c4-85da-f23eb2f09bea', // solution_architect c1 consolidator
      'b52073a2-6300-4579-8b3c-a173dc67e0cc', // design_review_l2 c1
      'a2c2a2ea-5ea3-4886-b669-c5054bc52d4c', // detailed_design c1 consolidator
      'c92100a9-e381-465a-8e56-5fe1bd712b49', // detailed_design_review_l2 c1
      '922bab8d-2763-4de7-96fe-3f86a34270b6', // release_planner c1
      '0fa04e01-0c24-4653-9ef0-c8a23d04be50', // plan_review_l2 c1
      'caf41f60-0ece-44fb-a0bd-c15948ddc5d9', // developer phase 1 c1 (deliveredTree)
      'd1023b8b-d8fa-43b2-a7be-8d1e68583b89', // local_verification phase 1 c1 rejected
      '40875773-c6c8-41c9-ba40-8ef84be21b9d', // developer phase 1 c2 (revise, fixes)
      '58f16107-37f9-4e56-a196-98dfbacd7065', // developer phase 1 c3 (revise, fixes)
      '8c65576d-a3d4-4063-8c06-50897b51e983', // code_review_l2 phase 1 c3
      '6a478f71-8826-4bd5-9959-fb312f1b2792', // cr_reviewer c1
    ],
  },
  {
    crNumber: 16,
    why: "CR-16, whole: the panel's members (one failed) and consolidator of the solution design, its L3 design review",
    ids: 'all',
  },
  {
    crNumber: 17,
    why: 'assurance L3: the detailed design (consolidator) and its rejecting L3 review, the plan and its L3 review, an L3 code review that sent back and approved the revise, the final review that sent the developer back (finalFix) and approved',
    ids: [
      '34aa959b-585d-4605-8408-a08d85e89707', // detailed_design c1 consolidator
      'a4514467-37b0-409c-a20f-fc76f2e11ef6', // detailed_design_review_l3 c1 rejected
      'e4598f22-9e84-4256-b8a0-513257af358a', // release_planner c1
      '5e319d5e-ac13-4514-9c05-381b31543156', // plan_review_l3 c1
      'ab3589ce-c919-48af-93af-97fa35e39f46', // developer phase 1 c3
      '5edcc8c5-d557-4379-98f5-1b78381aaed8', // code_review_l3 phase 1 c3 rejected
      '07201e54-9190-4d3f-aaeb-515057e622ed', // developer phase 1 c4 (revise, fixes)
      '5d9ab081-aa6b-49cc-8954-9a2847e1ed67', // code_review_l3 phase 1 c4 approved
      'a996919e-a65b-4131-af03-8e94183b15a3', // cr_reviewer c1 rejected
      'c6d0a57c-409f-4727-b5ef-81492c5b340f', // developer final fix c2
      '1f5337e2-5977-4877-8916-52e365288402', // cr_reviewer c2 approved
    ],
  },
];

// ── reading the copy, read-only ─────────────────────────────────────────────

function argValue(flag: string, fallback: string): string {
  const at = process.argv.indexOf(flag);
  return at === -1 ? fallback : (process.argv[at + 1] ?? fallback);
}

const CONTAINER = argValue('--container', 'rogo-copy-postgres-1');

/** Each row of `sql` as one JSON value (`row_to_json`), in a read-only transaction. */
function rows(sql: string): Record<string, unknown>[] {
  const out = execFileSync(
    'docker',
    [
      'exec',
      '-e',
      'PGOPTIONS=-c default_transaction_read_only=on',
      CONTAINER,
      'psql',
      '-U',
      'rogo',
      '-d',
      'rogo',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `SELECT row_to_json(x)::text FROM (${sql}) x`,
    ],
    { encoding: 'utf8', maxBuffer: 1 << 30 },
  );
  return out
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function uuidList(ids: readonly string[]): string {
  for (const id of ids) if (!UUID.test(id)) throw new Error(`not a record id: ${id}`);
  return ids.map((id) => `'${id}'`).join(', ');
}

function crRow(crNumber: number): Record<string, unknown> {
  const [cr] = rows(`
    SELECT cr.id, cr.cr_number AS "crNumber", cr.title, cr.status, cr.kind,
           cr.assurance_level_pin AS "assuranceLevelPin", cr.definition_snapshot AS "definitionSnapshot"
    FROM change_requests.change_requests cr
    JOIN organization.repositories r ON r.id = cr.repository_id
    WHERE r.name = '${REPOSITORY}' AND cr.cr_number = ${String(crNumber)}`);
  if (cr === undefined) throw new Error(`no CR-${String(crNumber)} in ${REPOSITORY}`);
  return cr;
}

// Every column of the row a reader reads, by its Prisma name.
const RECORD_COLUMNS = `
  a.id, a.change_request_id AS "changeRequestId", a.phase_id AS "phaseId",
  a.activity_type AS "activityType", a.agent_id AS "agentId", a.status,
  a.attempt_number AS "attemptNumber", a.max_attempts AS "maxAttempts",
  a.input_data AS "inputData", a.output_data AS "outputData", a.error_message AS "errorMessage",
  a.correlation_id AS "correlationId", a.delivered_sha AS "deliveredSha",
  a.started_at AS "startedAt", a.completed_at AS "completedAt", a.created_at AS "createdAt",
  a.submit_attempts AS "submitAttempts", a.last_rejection AS "lastRejection",
  a.session_path AS "sessionPath", a.submit_rejections AS "submitRejections",
  a.head_at_start AS "headAtStart", a.timing, a.caps, a.trigger,
  a.documents_delivered AS "documentsDelivered", a.deploy_sha AS "deploySha",
  a.task_queue AS "taskQueue", a.capture_ready_at AS "captureReadyAt",
  a.delivery_error AS "deliveryError", a.failure_class AS "failureClass",
  a.error_detail AS "errorDetail", a.review_threads AS "reviewThreads",
  a.round_id AS "roundId", a.run_id AS "runId", a.seat_key AS "seatKey", a.seat_kind AS "seatKind"`;

function recordRows(crId: string, ids: CrPick['ids']): Record<string, unknown>[] {
  const which = ids === 'all' ? '' : `AND a.id IN (${uuidList(ids)})`;
  return rows(`
    SELECT ${RECORD_COLUMNS}
    FROM change_requests.activity_records a
    WHERE a.change_request_id = '${crId}' ${which}
    ORDER BY a.created_at, a.id`);
}

// The phases and runs are the CR store document's (`cr.doc`, one-cr-store 6.1, 6.2).
function phaseRows(crId: string): Record<string, unknown>[] {
  return rows(`
    SELECT p->>'id' AS id, (p->>'phaseNumber')::int AS "phaseNumber", p->>'phaseName' AS "phaseName",
           p->>'status' AS status, (p->>'generation')::int AS generation,
           (p->>'supersededAt')::timestamptz AS "supersededAt"
    FROM change_requests.cr d
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(d.doc->'phases', '[]'::jsonb)) AS p
    WHERE d.cr_id = '${crId}'
    ORDER BY 2, 5`);
}

function runRows(crId: string): Record<string, unknown>[] {
  return rows(`
    SELECT r->>'id' AS id, (r->>'number')::int AS number, r->>'reason' AS reason
    FROM change_requests.cr d
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(d.doc->'runs', '[]'::jsonb)) AS r
    WHERE d.cr_id = '${crId}'
    ORDER BY 2`);
}

function agentCaps(ids: readonly string[]): Record<string, unknown> {
  if (ids.length === 0) return {};
  const found = rows(`
    SELECT ag.id, ag.task_budget_tokens AS "taskBudgetTokens", ag.max_budget_usd AS "maxBudgetUsd"
    FROM agent_execution.agents ag
    WHERE ag.id IN (${uuidList(ids)})
    ORDER BY ag.id`);
  return Object.fromEntries(
    found.map((agent): [string, unknown] => [
      String(agent['id']),
      { taskBudgetTokens: agent['taskBudgetTokens'], maxBudgetUsd: agent['maxBudgetUsd'] },
    ]),
  );
}

// ── scrubbing ───────────────────────────────────────────────────────────────

const COPY_SOURCE = /\/Users\/[^/\s"'`]+\/_source\/shyfox\/rogo\/_copy\/source\//gu;
const HOME = /\/Users\/[^/\s"'`\\]+/gu;
const LOCAL_PART = /^[\w%+.-]+$/u;
const DOMAIN = /^[\w.-]+$/u;
const WORD_CHAR = /[\w%+.@-]/u;

// A token without the punctuation around it (quotes, brackets, a sentence's comma).
function wordOf(token: string): string {
  let start = 0;
  let end = token.length;
  while (start < end && !WORD_CHAR.test(token.charAt(start))) start += 1;
  while (end > start && !WORD_CHAR.test(token.charAt(end - 1))) end -= 1;
  return token.slice(start, end);
}

// An address — a local part, an `@`, a domain with a dot in it — read token by token.
function isEmail(token: string): boolean {
  const word = wordOf(token);
  const at = word.indexOf('@');
  if (at < 1) return false;
  const local = word.slice(0, at);
  const domain = word.slice(at + 1);
  return (
    LOCAL_PART.test(local) &&
    DOMAIN.test(domain) &&
    /[A-Za-z]{2}$/u.test(domain) &&
    domain.includes('.')
  );
}

function withoutEmails(text: string): string {
  if (!text.includes('@')) return text;
  return text
    .split(/(\s+)/u)
    .map((token) => (isEmail(token) ? token.replace(wordOf(token), '[scrubbed]') : token))
    .join('');
}
const CREDENTIALS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/gu,
  /\bgithub_pat_\w{20,}/gu,
  /\bsk-[A-Za-z0-9_-]{20,}/gu,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/gu,
  /\bAKIA[0-9A-Z]{16}\b/gu,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/gu,
  /\bBearer [A-Za-z0-9._~+/=-]{20,}/gu,
];

function scrubText(text: string): string {
  let out = text.replaceAll(COPY_SOURCE, '/srv/rogo/source/').replaceAll(HOME, '/home/operator');
  out = withoutEmails(out);
  for (const pattern of CREDENTIALS) out = out.replaceAll(pattern, '[scrubbed]');
  return out;
}

function scrub(value: unknown): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) return value.map((item) => scrub(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [scrubText(key), scrub(item)]),
    );
  }
  return value;
}

// A timestamp as the api's JSON writes it (ISO, `Z`); anything else as it is.
const TIMESTAMP_KEYS = new Set([
  'startedAt',
  'completedAt',
  'createdAt',
  'captureReadyAt',
  'supersededAt',
]);

function isoDates(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      TIMESTAMP_KEYS.has(key) && typeof value === 'string' ? new Date(value).toISOString() : value,
    ]),
  );
}

// The draft's tool calls: each keeps its tool, its input reads `{}`.
function withoutToolInputs(output: unknown): unknown {
  if (output === null || typeof output !== 'object' || Array.isArray(output)) return output;
  const calls: unknown = Reflect.get(output, 'toolCalls');
  if (!Array.isArray(calls)) return output;
  return {
    ...output,
    toolCalls: calls.map((call: unknown) => {
      if (call === null || typeof call !== 'object') return call;
      const tool: unknown = Reflect.get(call, 'tool');
      return { tool, input: {} };
    }),
  };
}

// ── naming ──────────────────────────────────────────────────────────────────

// `<activityType>.[r<run>-][p<phase>-]c<cycle>[-<seat>][-<status>]`, from the record's own step
// key; the run's number only on a CR that ran more than once (a redo starts a run).
function labelOf(
  record: Record<string, unknown>,
  phases: Map<string, number>,
  runs: Map<string, number> | null,
): string {
  const stepKey = (record['inputData'] as { stepKey?: unknown } | null)?.stepKey;
  const cycle = typeof stepKey === 'string' ? (/\/cycle-(\d+)$/u.exec(stepKey)?.[1] ?? '1') : '1';
  const phaseId = record['phaseId'];
  const phase = typeof phaseId === 'string' ? phases.get(phaseId) : undefined;
  const seat = record['seatKey'];
  const status = record['status'];
  const runId = record['runId'];
  const run = runs === null || typeof runId !== 'string' ? undefined : runs.get(runId);
  return [
    `${String(record['activityType'])}.`,
    run === undefined ? '' : `r${String(run)}-`,
    phase === undefined ? '' : `p${String(phase)}-`,
    `c${cycle}`,
    typeof seat === 'string' && seat !== 'main' ? `-${seat}` : '',
    status === 'success' ? '' : `-${String(status)}`,
  ].join('');
}

function write(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function main(): void {
  rmSync(OUT_DIR, { recursive: true, force: true });
  const index: { crNumber: number; why: string; records: { file: string; id: string }[] }[] = [];
  for (const pick of MANIFEST) {
    const cr = crRow(pick.crNumber);
    const crId = String(cr['id']);
    const phases = phaseRows(crId).map((row) => isoDates(row));
    const phaseNumbers = new Map(
      phases.map((phase) => [String(phase['id']), Number(phase['phaseNumber'])]),
    );
    const records = recordRows(crId, pick.ids).map((row) => isoDates(row));
    if (pick.ids !== 'all' && records.length !== pick.ids.length) {
      throw new Error(
        `CR-${String(pick.crNumber)}: found ${String(records.length)} of ${String(pick.ids.length)} records`,
      );
    }
    const agentIds = [
      ...new Set(records.flatMap((r) => (typeof r['agentId'] === 'string' ? [r['agentId']] : []))),
    ];
    const runs = runRows(crId);
    const runNumbers =
      runs.length > 1
        ? new Map(runs.map((run) => [String(run['id']), Number(run['number'])]))
        : null;
    const dir = path.join(OUT_DIR, `cr-${String(pick.crNumber)}`);
    write(path.join(dir, 'cr.json'), {
      capturedFrom: `the copy of prod (${CONTAINER}), ${REPOSITORY} CR-${String(pick.crNumber)}`,
      why: pick.why,
      changeRequest: scrub(cr),
      phases: scrub(phases),
      runs,
      agents: agentCaps(agentIds),
    });
    const names = new Set<string>();
    const listed: { file: string; id: string }[] = [];
    for (const record of records) {
      const label = labelOf(record, phaseNumbers, runNumbers);
      if (names.has(label))
        throw new Error(`CR-${String(pick.crNumber)}: two records named ${label}`);
      names.add(label);
      const file = `${label}.json`;
      write(
        path.join(dir, file),
        scrub({ ...record, outputData: withoutToolInputs(record['outputData']) }),
      );
      listed.push({ file, id: String(record['id']) });
    }
    index.push({ crNumber: pick.crNumber, why: pick.why, records: listed });
    console.log(`CR-${String(pick.crNumber)}: ${String(listed.length)} records`);
  }
  write(path.join(OUT_DIR, 'index.json'), {
    capturedFrom: `the copy of prod (${CONTAINER})`,
    script: 'apps/api/scripts/capture-doer-reviewer-baseline.ts',
    crs: index,
  });
}

main();
