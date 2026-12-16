// Scripted-owner change request intake test (_plans/initiatives-and-epics/
// detailed-design-stage2.md, chunk 4g; formerly the in-CR request intake):
// file a throwaway Request on sample-repo, run intake on it as a HOSTED
// session with a REAL model, answer every question batch from the scenario's
// canned answers, optionally comment once, approve without starting, then
// assert on the submitted proposal and on the intake result each change
// request was created with.
//
//   pnpm assess:test                        # default scenario
//   pnpm assess:test -- --scenario <name>   # scripts/assess-scenarios/<name>.json
//   pnpm assess:test -- --list
//
// Verdict is the LAST LINE (JSON); exit 0 = PASS. Same contract as cr:test.
// Dev-only: targets sample-repo, registering it when the stack has none
// (`scripts/sample-repo.ts`); never rogo-mvp-test.

/* eslint-disable security/detect-non-literal-fs-filename -- scenario paths are operator-supplied dev inputs */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { type Proposal, submitAssessmentSchema } from '@rogo/api-schemas';

import { lintRequirements } from '../src/change-requests/core/intake/assessment/lint.js';

import { ensureSampleRepository, type ListedRepository, SAMPLE_REPO } from './sample-repo.js';

const API_BASE = process.env['ROGO_API_URL'] ?? 'http://localhost:4500/api';
const SCENARIO_DIR = fileURLToPath(new URL('assess-scenarios/', import.meta.url));
const POLL_MS = 3000;
const TIMEOUT_MS = 12 * 60 * 1000;

interface Scenario {
  title: string;
  crText: string;
  // By question id (Q1…), plus `*` for every other question.
  answers: Record<string, string>;
  asserts: string[];
  // A comment on the submitted proposal, sent once before approving: the
  // analyst revises and submits again.
  amend?: string;
}

interface IntakeDetail {
  intake: {
    id: string;
    status: string;
    mode: string;
    verdict: string | null;
    submittedVersion: number | null;
  };
  proposal: { version: number; submitted: boolean; proposal: Proposal } | null;
  questions: { id: string; batch: number; answer: unknown }[];
  decisions: { id: string; questionId: string | null }[];
}

function now(): string {
  return new Date().toISOString().slice(11, 19);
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
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

function verdict(code: 'PASS' | 'FAIL', detail: Record<string, unknown>): never {
  console.log(JSON.stringify({ verdict: code, ...detail }));
  process.exit(code === 'PASS' ? 0 : 1);
}

function loadScenario(name: string): Scenario {
  const file = path.join(SCENARIO_DIR, `${name}.json`);
  return JSON.parse(readFileSync(file, 'utf8')) as Scenario;
}

// The latest batch while any of it is unanswered, answered whole.
async function answerWaiting(
  detail: IntakeDetail,
  customerId: string,
  answers: Record<string, string>,
): Promise<void> {
  if (detail.intake.status !== 'asking') return;
  const last = Math.max(0, ...detail.questions.map((q) => q.batch));
  const batch = detail.questions.filter((q) => q.batch === last);
  if (batch.every((q) => q.answer !== null)) return;
  await api(`/cr-intake/intakes/${detail.intake.id}/answers`, {
    method: 'POST',
    body: JSON.stringify({
      customerId,
      answers: batch.map((q) => ({
        questionId: q.id,
        text: answers[q.id] ?? answers['*'] ?? 'Use your recommendation.',
      })),
    }),
  });
  log(`answered ${String(batch.length)} question(s): ${batch.map((q) => q.id).join(', ')}`);
}

function assertParameterized(assert: string, detail: IntakeDetail): string[] {
  if (assert.startsWith('question_count<=')) {
    const max = Number(assert.slice('question_count<='.length));
    const asked = detail.questions.length;
    return asked > max ? [`question_count: asked ${String(asked)} > ${String(max)}`] : [];
  }
  if (assert.startsWith('answer_used:')) {
    const questionId = assert.slice('answer_used:'.length);
    const used = detail.decisions.some((d) => d.questionId === questionId);
    return used ? [] : [`answer_used: no decision references question ${questionId}`];
  }
  return [`unknown assert: ${assert}`];
}

// The contract asserts re-parse the intake result each change request was
// created with STRICTLY against the current schema: it is what every step
// after intake reads.
function parsedResult(result: unknown): ReturnType<typeof submitAssessmentSchema.safeParse> {
  return submitAssessmentSchema.safeParse(result);
}

// Phase 2/3 contract asserts — all four need the strict parse first, so they
// share one branch (and keep assertOne inside the complexity budget).
const CONTRACT_ASSERTS = new Set([
  'typed_requirements',
  'structured_acs',
  'nfr_present',
  'lint_clean',
  'titles_short',
  'entries_atomic',
]);

function assertContract(assert: string, result: unknown): string[] {
  const parsed = parsedResult(result);
  if (!parsed.success) {
    return [
      `${assert}: the intake result fails the current schema — ${parsed.error.issues[0]?.message ?? 'parse error'}`,
    ];
  }
  // typed_requirements needs nothing beyond the parse: it enforces type on
  // every requirement, nfrCategory-iff-nonfunctional, and request.kind.
  if (assert === 'structured_acs') {
    const bad = parsed.data.requirements.flatMap((r) =>
      r.acceptanceCriteria.filter((c) => !c.id.startsWith(`${r.id}-AC`)).map((c) => c.id),
    );
    return bad.length > 0 ? [`structured_acs: mis-prefixed AC ids ${bad.join(', ')}`] : [];
  }
  if (assert === 'nfr_present') {
    const nfrs = parsed.data.requirements.filter((r) => r.type === 'nonfunctional');
    return nfrs.length === 0 ? ['nfr_present: no nonfunctional requirement submitted'] : [];
  }
  if (assert === 'lint_clean') {
    return lintRequirements(parsed.data.requirements).map(
      (f) => `lint_clean: ${f.requirementId} tripped ${f.code} — the gate should have bounced it`,
    );
  }
  // lists-not-paragraphs: a title is a label (≤ 80 chars, no `;`, no trailing
  // period) and every list entry is one fact (no `;` smuggling a second one).
  if (assert === 'titles_short') {
    return parsed.data.requirements
      .filter(
        (r) => r.title.length > 80 || r.title.includes(';') || r.title.trimEnd().endsWith('.'),
      )
      .map((r) => `titles_short: ${r.id} title is not a label — "${r.title}"`);
  }
  if (assert === 'entries_atomic') {
    const { request, verdict, requirements, constraints } = parsed.data;
    const lists: [string, readonly string[]][] = [
      ['request.restated', request.restated],
      ['verdict.reason', verdict.reason],
      ...requirements.map((r): [string, readonly string[]] => [`${r.id}.statement`, r.statement]),
      ...constraints.map((c, i): [string, readonly string[]] => [
        `constraints[${String(i)}].why`,
        c.why,
      ]),
    ];
    return lists.flatMap(([name, entries]) =>
      entries
        .filter((entry) => entry.includes(';'))
        .map((entry) => `entries_atomic: ${name} entry joins facts with ';' — "${entry}"`),
    );
  }
  return [];
}

function assertOne(
  assert: string,
  detail: IntakeDetail,
  results: unknown[],
  toolNames: string[],
): string[] {
  if (CONTRACT_ASSERTS.has(assert)) return results.flatMap((r) => assertContract(assert, r));
  const proposal = detail.proposal?.proposal;
  switch (assert) {
    case 'submitted': {
      return detail.proposal?.submitted === true ? [] : ['submitted: no submitted proposal'];
    }
    // Each change request was created with an intake result every step after
    // intake reads; its documents are rendered from it when it starts.
    case 'docs_rendered':
    case 'intake_result_valid': {
      return results.length === 0
        ? [`${assert}: no change request was created`]
        : results.flatMap((r, i) =>
            parsedResult(r).success
              ? []
              : [`${assert}: change request ${String(i + 1)}'s result fails its schema`],
          );
    }
    case 'open_questions_empty': {
      const open = (proposal?.changeRequests ?? []).flatMap((cr) => cr.openQuestions);
      return open.length > 0 ? [`open_questions_empty: ${String(open.length)} open`] : [];
    }
    case 'no_forbidden_tools': {
      const forbidden = toolNames.filter((n) => /^(Bash|Write|Edit|NotebookEdit)$/.test(n));
      return forbidden.length > 0 ? [`no_forbidden_tools: used ${forbidden.join(', ')}`] : [];
    }
    default: {
      return assertParameterized(assert, detail);
    }
  }
}

// The client, customer and project the repository belongs to.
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
  throw new Error(`repository ${repoId} is in no project of any customer`);
}

async function detailOf(intakeId: string, customerId: string): Promise<IntakeDetail> {
  const { data } = await api<{ data: IntakeDetail }>(
    `/cr-intake/intakes/${intakeId}?customerId=${customerId}`,
  );
  return data;
}

// Answer every batch until the analyst submits; comment once when the
// scenario says so, then wait for the next submit.
async function driveConversation(
  intakeId: string,
  customerId: string,
  scenario: Scenario,
  deadline: number,
): Promise<{ detail: IntakeDetail; amended: boolean }> {
  let amended = false;
  let submittedVersion: number | null = null;
  for (;;) {
    if (Date.now() > deadline) verdict('FAIL', { reason: 'timeout during conversation', intakeId });
    await sleep(POLL_MS);
    const detail = await detailOf(intakeId, customerId);
    const { status } = detail.intake;
    if (status === 'failed' || status === 'cancelled') {
      verdict('FAIL', { reason: `the intake ended ${status}`, intakeId });
    }
    if (status !== 'submitted' || detail.intake.submittedVersion === submittedVersion) {
      await answerWaiting(detail, customerId, scenario.answers);
      continue;
    }
    if (scenario.amend !== undefined && !amended) {
      amended = true;
      submittedVersion = detail.intake.submittedVersion;
      log('commenting once (scenario.amend)');
      await api(`/cr-intake/intakes/${intakeId}/comments`, {
        method: 'POST',
        body: JSON.stringify({ customerId, anchor: 'understood', text: scenario.amend }),
      });
      continue;
    }
    return { detail, amended };
  }
}

// The tools the analyst's session called, from its transcript.
async function sessionToolNames(intakeId: string): Promise<string[]> {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] ?? '' }),
  });
  try {
    const rows = await prisma.agentSessionEvent.findMany({
      where: { sessionKey: `cr-intake:${intakeId}` },
      select: { event: true },
    });
    return rows.flatMap(({ event }) => {
      const e = event as { kind?: unknown; toolName?: unknown };
      return e.kind === 'tool.started' && typeof e.toolName === 'string' ? [e.toolName] : [];
    });
  } finally {
    await prisma.$disconnect();
  }
}

// The intake result each created change request carries: its
// `request_intake` record, as every step after intake reads it.
async function intakeResults(changeRequestIds: string[]): Promise<unknown[]> {
  const results: unknown[] = [];
  for (const id of changeRequestIds) {
    const { data } = await api<{
      data: {
        crActivityRecords: { activityType: string; outputData: { submitted?: unknown } | null }[];
      };
    }>(`/change-requests/${id}/snapshot`);
    const record = data.crActivityRecords.findLast((r) => r.activityType === 'request_intake');
    results.push(record?.outputData?.submitted);
  }
  return results;
}

// A proceed proposal approved, its change requests created and not started;
// nothing for any other verdict.
async function approved(
  intakeId: string,
  customerId: string,
  detail: IntakeDetail,
): Promise<{ changeRequestId: string }[]> {
  const version = detail.intake.submittedVersion;
  if (detail.intake.verdict !== 'proceed' || version === null) return [];
  const res = await api<{ data: { changeRequestId: string }[] }>(
    `/dev/cr-intake/intakes/${intakeId}/approve`,
    { method: 'POST', body: JSON.stringify({ customerId, version, start: false }) },
  );
  return res.data;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    allowPositionals: true, // tolerate the '--' pnpm forwards
    options: {
      scenario: { type: 'string', default: 'readme-cli' },
      list: { type: 'boolean', default: false },
      repository: { type: 'string', default: 'sample-repo' },
    },
  });
  if (values.list) {
    for (const f of readdirSync(SCENARIO_DIR).filter((f) => f.endsWith('.json'))) {
      console.log(f.replace(/\.json$/, ''));
    }
    return;
  }

  const scenario = loadScenario(values.scenario);
  const stamp = Date.now().toString(36);
  const crText = scenario.crText.replaceAll('{stamp}', stamp);
  log(`scenario: ${scenario.title}`);

  // 1. A throwaway Request on the repository, and intake started on it.
  const listRepositories = async (): Promise<ListedRepository[]> => {
    const { data } = await api<{ data: ListedRepository[] }>('/repositories');
    return data;
  };
  // Local does not seed the fixture: register it when it is missing. It stays
  // for the run's records to be read; `tsx scripts/sample-repo.ts remove`
  // takes it away.
  if (values.repository === SAMPLE_REPO) {
    const { owned } = await ensureSampleRepository(listRepositories);
    if (owned) log(`${SAMPLE_REPO} registered — remove it with: tsx scripts/sample-repo.ts remove`);
  }
  const listed = await listRepositories();
  const repo = listed.find((r) => r.name === values.repository);
  if (repo === undefined) verdict('FAIL', { reason: `repository ${values.repository} not found` });
  const tenant = await tenantOf(repo.id);
  const { data: workItem } = await api<{ data: { id: string; displayNumber: string } }>(
    '/work-items',
    {
      method: 'POST',
      body: JSON.stringify({
        clientId: tenant.clientId,
        customerId: tenant.customerId,
        kind: 'request',
        title: `${scenario.title} ${stamp}`,
        description: crText,
        projectIds: [tenant.projectId],
      }),
    },
  );
  const { data: started } = await api<{ data: { id: string; mode: string } }>(
    '/dev/cr-intake/intakes',
    {
      method: 'POST',
      body: JSON.stringify({ customerId: tenant.customerId, workItemId: workItem.id }),
    },
  );
  log(`${workItem.displayNumber}: intake ${started.id} (${started.mode})`);
  if (started.mode !== 'auto_session') {
    verdict('FAIL', {
      reason: 'cr_intake is not assigned to a hosted-session agent',
      mode: started.mode,
    });
  }

  // 2. Drive: answer every batch until submit; comment once; approve.
  const deadline = Date.now() + TIMEOUT_MS;
  const { detail, amended } = await driveConversation(
    started.id,
    tenant.customerId,
    scenario,
    deadline,
  );
  log(`submitted v${String(detail.intake.submittedVersion)} (${String(detail.intake.verdict)})`);
  const created = await approved(started.id, tenant.customerId, detail);

  // 3. Assert.
  const results = await intakeResults(created.map((c) => c.changeRequestId));
  const toolNames = await sessionToolNames(started.id);
  const failures = scenario.asserts.flatMap((assert) =>
    assertOne(assert, detail, results, toolNames),
  );
  if (failures.length > 0) verdict('FAIL', { intakeId: started.id, failures });
  verdict('PASS', {
    intakeId: started.id,
    workItem: workItem.displayNumber,
    scenario: values.scenario,
    questions: detail.questions.length,
    decisions: detail.decisions.length,
    changeRequests: created.map((c) => c.changeRequestId),
    amended,
  });
}

try {
  await main();
} catch (error) {
  console.error(error);
  console.log(JSON.stringify({ verdict: 'FAIL', reason: String(error) }));
  process.exit(1);
}
