// Phase 5 end-to-end demo as a vitest run. Mirrors the "Demo" section of
// _plans/mvp-phase-5-design.md:
//   POST /api/change-requests/:id/start → poll until CR row is `completed`
//   → assert the CR left `draft`, activity_records, implementation_phases,
//   and the rogo:events Redis stream.
//
// Drives the live api container; assumes Docker is up (the e2e
// globalSetup already enforced that).
/* eslint-disable sonarjs/publicly-writable-directories, sonarjs/os-command */

import { execSync } from 'node:child_process';

import { type ChangeRequest, changeRequestSchema } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  API_CONTAINER,
  dataDir,
  expectOk,
  http,
  PG_CONTAINER,
  REDIS_CONTAINER,
  setupApiE2eSuite,
} from './_setup.js';

setupApiE2eSuite();

// Local bare repo inside the api container — same trick the
// change-requests e2e uses so we never touch the network.
// Under DATA_DIR, not /tmp: the bare is cloned by `docker exec` in the api
// container but pushed to by the system agents in the WORKER container, and
// DATA_DIR is the one path both share (architecture-review Phase 4).
const FIXTURE_BARE = `${dataDir()}/fixtures/rogo-wf-fixture.git`;

function dockerExec(container: string, cmd: string): string {
  return execSync(`docker exec ${container} sh -c ${JSON.stringify(cmd)}`, {
    encoding: 'utf8',
  });
}

function seedFixtureRepo(): void {
  const seed = '/tmp/rogo-wf-seed';
  dockerExec(API_CONTAINER, `rm -rf ${seed} ${FIXTURE_BARE}`);
  dockerExec(
    API_CONTAINER,
    `mkdir -p ${seed} && cd ${seed} && \
     git init -b develop -q && \
     git config user.email rogo-bot@example.com && \
     git config user.name 'Rogo Bot' && \
     echo 'fixture' > README.md && \
     git add . && \
     git commit -m 'init' -q && \
     git clone --bare ${seed} ${FIXTURE_BARE} -q`,
  );
}

function psql(sql: string): string {
  return dockerExec(PG_CONTAINER, `psql -U rogo -d rogo -tA -c "${sql}"`).trim();
}

function trimEventsStream(): void {
  // `XTRIM ... MAXLEN 0` empties the stream so this run's assertions don't
  // see leftovers from previous CRs. (Phase 6 will own durable archiving.)
  try {
    dockerExec(REDIS_CONTAINER, 'redis-cli XTRIM rogo:events MAXLEN 0 >/dev/null');
  } catch {
    // stream may not exist yet on a fresh stack — ignore
  }
}

async function waitForFinalStatus(crId: string, timeoutMs: number): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const status = psql(`SELECT status FROM change_requests.change_requests WHERE id='${crId}'`);
    if (['completed', 'failed', 'cancelled'].includes(status)) return status;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`CR ${crId} did not reach a terminal status within ${String(timeoutMs)}ms`);
}

describe('workflow end-to-end (live, all-Null pipeline)', () => {
  let repositoryId: string;
  let clientId: string;

  beforeAll(async () => {
    seedFixtureRepo();
    trimEventsStream();

    const ts = Date.now();
    const client = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/clients', {
        name: `wf-e2e client ${String(ts)}`,
      }),
    );
    clientId = client.data.id;
    const customer = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/customers', {
        clientId: client.data.id,
        name: `cust ${String(ts)}`,
      }),
    );
    const product = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/products', {
        customerId: customer.data.id,
        name: `prod ${String(ts)}`,
      }),
    );
    const project = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/projects', {
        productId: product.data.id,
        name: `proj ${String(ts)}`,
      }),
    );
    const repo = expectOk(
      await http<{ data: { id: string } }>('POST', '/api/repositories', {
        projectId: project.data.id,
        name: `repo ${String(ts)}`,
        repoUrl: FIXTURE_BARE,
        defaultBranch: 'develop',
      }),
    );
    repositoryId = repo.data.id;
  });

  afterAll(async () => {
    if (clientId) await http('DELETE', `/api/clients/${clientId}`);
  });

  it('POST /start → CR walks the seeded default definition to completed', async () => {
    // Made with its intake result (`/dev/change-requests`): from stage 2's
    // chunk 4c that is the only CR that starts, and the definition it runs
    // begins at design triage.
    const created = expectOk(
      await http<{ data: ChangeRequest }>('POST', '/api/dev/change-requests', {
        repositoryId,
        title: 'wf demo CR',
        requirements: '# wf demo\n\nphase 5 end-to-end\n',
      }),
    );
    changeRequestSchema.parse(created.data);
    const crId = created.data.id;

    const startRes = await http<{ workflowId: string; correlationId: string }>(
      'POST',
      `/api/change-requests/${crId}/start`,
    );
    expect(startRes.status).toBe(202);
    expect(startRes.body.workflowId).toBe(`cr-${crId}`);
    expect(startRes.body.correlationId).toMatch(/^[0-9a-f-]{36}$/);

    const finalStatus = await waitForFinalStatus(crId, 90_000);
    expect(finalStatus).toBe('completed');

    // Nothing stores the workflow id (it is `cr-<id>`, derived); the row
    // itself shows the workflow ran — it left `draft` and got its snapshot.
    const rowStatus = psql(`SELECT status FROM change_requests.change_requests WHERE id='${crId}'`);
    expect(rowStatus).toBe('completed');

    // `completed` alone is what a closer that landed nothing also reaches (prod nexus-pipeline
    // CR-5): the Null pipeline's integration_review auto-approves, so its closer merges the branch
    // into the bare fixture's develop (LocalGitIntegrator, autoMerge's default).
    const closed = psql(
      `SELECT (output_data->>'integrated') || ',' || (output_data->>'merged') FROM change_requests.activity_records WHERE change_request_id='${crId}' AND activity_type='cr_closer' AND status='success' ORDER BY created_at DESC LIMIT 1`,
    );
    expect(closed).toBe('true,true');

    // It landed as exactly ONE commit on the target (_plans/cr-lands-as-one-commit.md 2.1, 2.6):
    // origin's develop is the fixture's `init` and one squash commit past it — one parent, titled
    // `[CR-N] <title>`, the closer's mergeSha — and the CR branch is gone from origin.
    const landedSha = psql(
      `SELECT output_data->>'mergeSha' FROM change_requests.activity_records WHERE change_request_id='${crId}' AND activity_type='cr_closer' AND status='success' ORDER BY created_at DESC LIMIT 1`,
    );
    const developLog = dockerExec(
      API_CONTAINER,
      `git -C ${FIXTURE_BARE} log --format='%H %P|%s' develop`,
    )
      .trim()
      .split('\n');
    expect(developLog).toHaveLength(2);
    expect(developLog[1]).toMatch(/\|init$/);
    const [landedHead = '', landedSubject = ''] = (developLog[0] ?? '').split('|');
    const [headSha, ...headParents] = landedHead.trim().split(' ');
    expect(headSha).toBe(landedSha);
    expect(headParents).toHaveLength(1);
    const landedNumber = psql(
      `SELECT cr_number FROM change_requests.change_requests WHERE id='${crId}'`,
    );
    expect(landedSubject).toBe(`[CR-${landedNumber}] wf demo CR`);
    const crBranch = psql(
      `SELECT feature_branch_name FROM change_requests.change_requests WHERE id='${crId}'`,
    );
    expect(crBranch).not.toBe('');
    expect(
      dockerExec(API_CONTAINER, `git -C ${FIXTURE_BARE} branch --list '${crBranch}'`).trim(),
    ).toBe('');

    // cr-live-updates — every persisting seam bumped the revision, and the
    // cheap poll endpoint reports the same number the row holds.
    const revision = Number.parseInt(
      psql(`SELECT revision FROM change_requests.change_requests WHERE id='${crId}'`),
      10,
    );
    expect(revision).toBeGreaterThan(0);
    const row = await http<{ data: ChangeRequest }>('GET', `/api/change-requests/${crId}`);
    expect(row.status).toBe(200);
    expect(row.body.data.revision).toBe(revision);

    // Exactly one implementation phase, status=completed (Null release_planner
    // produces no phases array → synthesizer falls back to one default). The phases are the CR
    // store document's (one-cr-store 6.2).
    const phaseRows = psql(
      `SELECT (p->>'phaseNumber') || ':' || (p->>'status') FROM change_requests.cr d CROSS JOIN LATERAL jsonb_array_elements(COALESCE(d.doc->'phases', '[]'::jsonb)) AS p WHERE d.cr_id='${crId}' ORDER BY (p->>'phaseNumber')::int`,
    );
    expect(phaseRows).toBe('1:completed');

    // ≥10 activity_records (CR steps + phase steps), all success, all share
    // the workflow's correlationId. The `request_intake` record counts among
    // them but was written when the CR was made, before any workflow: it
    // carries no correlation id, and `COUNT(DISTINCT …)` skips the NULL.
    const arSummary = psql(
      `SELECT COUNT(*)::text || ',' || COUNT(*) FILTER (WHERE status='success')::text || ',' || COUNT(DISTINCT correlation_id)::text FROM change_requests.activity_records WHERE change_request_id='${crId}'`,
    );
    const [totalStr, successStr, distinctCorrStr] = arSummary.split(',');
    const total = Number.parseInt(totalStr ?? '0', 10);
    const success = Number.parseInt(successStr ?? '0', 10);
    const distinctCorr = Number.parseInt(distinctCorrStr ?? '0', 10);
    expect(total).toBeGreaterThanOrEqual(10);
    expect(success).toBe(total);
    expect(distinctCorr).toBe(1);

    // mvp-rework 07 (design split): the detailed design and its review ran on the canned payloads —
    // the review at whatever level the triage set (the Null design's one-way door raises it).
    const detailRuns = psql(
      `SELECT COUNT(*) FILTER (WHERE activity_type='detailed_design')::text || ',' || COUNT(*) FILTER (WHERE activity_type LIKE 'detailed_design_review_%')::text FROM change_requests.activity_records WHERE change_request_id='${crId}'`,
    );
    const [detailStr, detailReviewStr] = detailRuns.split(',');
    expect(Number.parseInt(detailStr ?? '0', 10)).toBeGreaterThanOrEqual(1);
    expect(Number.parseInt(detailReviewStr ?? '0', 10)).toBeGreaterThanOrEqual(1);
    expect(
      psql(
        `SELECT COUNT(*)::text FROM change_requests.activity_records WHERE change_request_id='${crId}' AND activity_type='test_determination' AND status='success'`,
      ),
    ).not.toBe('0');
    // Its document is in Rogo's store, and the high-level design says where its detail is: its
    // design names the interfaces (design-levels-adoption 5.1), their shapes are the detail's, and
    // its traceability points at the detail's verification. None of the CR folder is in git, and
    // no step became a commit (_plans/cr-lands-as-one-commit.md 1.3).
    const [crNumber, slug] = psql(
      `SELECT cr_number::text || ',' || slug FROM change_requests.change_requests WHERE id='${crId}'`,
    ).split(',');
    const folder = `_rogo/change-requests/CR-${crNumber ?? ''}-${slug ?? ''}`;
    const inGit = dockerExec(
      API_CONTAINER,
      `git -C ${FIXTURE_BARE} log --all --name-only --format=`,
    )
      .split('\n')
      .filter((file) => file.startsWith('_rogo/change-requests/'));
    expect(inGit).toEqual([]);
    const subjects = dockerExec(API_CONTAINER, `git -C ${FIXTURE_BARE} log --all --format=%s`)
      .split('\n')
      .filter((subject) => subject.startsWith('rogo:'));
    expect(subjects).toEqual([]);
    const stored = (rel: string): Promise<string | null> => {
      const path = encodeURIComponent(`${folder}/${rel}`);
      return http<{ data: { content: string | null } }>(
        'GET',
        `/api/change-requests/${crId}/file?path=${path}`,
      ).then((res) => expectOk(res).data.content);
    };
    expect(await stored('design/detailed-design.md')).not.toBeNull();
    expect(await stored('design/design.md')).toContain('## Interfaces');
    expect(await stored('design/traceability.md')).toContain('In the detailed design');

    // Redis stream carries the expected event types — at minimum
    // cr.state.changed + cr.phase.started + cr.phase.completed +
    // cr.workflow.completed. The whole stream, not a 100-entry window:
    // `cr.changed` rides beside every persisting write, so a run's last
    // event sits well past entry 100.
    const eventTypes = dockerExec(
      REDIS_CONTAINER,
      // grep just the 'type' values from the XRANGE output
      `redis-cli XRANGE rogo:events - + COUNT 100000 | awk '/^type$/{getline; print}' | sort -u`,
    ).trim();
    expect(eventTypes).toContain('cr.changed');
    expect(eventTypes).toContain('cr.state.changed');
    expect(eventTypes).toContain('cr.phase.started');
    expect(eventTypes).toContain('cr.phase.completed');
    expect(eventTypes).toContain('cr.workflow.completed');

    // Idempotency: a second /start after completion is a 409.
    const dupe = await http(`POST`, `/api/change-requests/${crId}/start`);
    expect(dupe.status).toBe(409);
  }, 120_000);
});
