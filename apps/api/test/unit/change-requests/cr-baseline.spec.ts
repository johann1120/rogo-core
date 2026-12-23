// The CR baseline (_plans/one-cr-store.md, Phase 1): today's behaviour of everything that reads a
// change request, captured before the store changes it, so every later phase is checked against
// these goldens rather than against tests rewritten alongside the code.
//
// Seven change requests are seeded on the fakes (`test/fixtures/cr-baseline/seeds.ts`): asks and
// answers, a redo, a step-in, two runs, a multi-phase plan, parallel deliveries and a recovered
// (restarted) generation. For each, what the UI and the MCP tools serve is read and compared with
// `test/fixtures/cr-baseline/<scenario>/<read model>.json` (`capture.ts` lists the read models).
//
// Dispatch strategy: facts gain persisted scoring identities/map versions and live step-in /
// predecessor flags. Designing comes from station before build, including runs with no stop;
// this intentionally changes only those facts goldens, preserving their other read models.
// Overlap evidence snapshots, Phase 4: facts.json alone gains selected source metadata,
// sourceVersion and the Dispatcher's snapshotId. Unavailable accepted sources stay null; every
// other read model and every existing fact keeps its baseline.
// Registered resource policy, Phase 9: only snapshotId changes in facts.json because the
// extractor/rule registry now contributes its versioned identity. Other facts remain unchanged.
// API-freeze Phase 11: only facts.json gains the saved stop source; legacy selections
// read unknown. A selected stop also gains the shared live explanation.
// Completion-policy Phase 1: new definitions freeze completionPolicy declarations. Only their
// snapshot/facts fields, derived definition hashes in saved events/explanations/audit, and the
// run-record event-part digests change. Runtime outcomes and every other fact remain unchanged.
// Completion-policy Phase 3: frozen completionInput declares exact system/aggregate consumers;
// only those definition fields, their hashes and derived event digests move. Historical pins
// captured before this plan remain unchanged.
// Completion-policy Phase 4 also declares the committer's accepted input, so its mandatory
// post-commit code-map consistency check reads the same plan revision. Only that additive
// capability/policy and the same derived hashes/event digests change in this phase.
// Early lint and lint limits, Phase 4 (4.1): `base_verification` is a registered system activity
// with a seeded global assignment. Its row appears in every snapshot's activities; the seeded row
// takes one more id and one more correlation id, so every id, correlation id and digest after it
// moves by one. Nothing else in any read model changes.
// Designed tests decide, Phase 2 (2.3): the merge gate's validators are `local_verification`
// alone and its label reads "Final check (merge gate)". Only that gate's two fields, the resolved
// `cr_reviewer` agent row a snapshot no longer lists, the definition hashes and the run record's
// digests move. Nothing else in any read model changes.
// The intended differences. A later phase may move a golden only where this list says, and says
// so in its own section here when it does; any other difference is a bug.
//
//   - Phase 2 (B-23), CR-wide answers: `asks.json` — `runs[<step key>].priorItems` holds every
//     answer of the change request, not only those of the asking step's id (today
//     `asks/asks.json` tells `default-cr-4--detailed_design/cycle-1` nothing of the solution
//     design's answer), and `listed` keeps the asks of every run (today `two-runs/asks.json`
//     lists none: run 1's answered ask is dropped once run 2 is current, and run 2's architect is
//     told nothing). `redo/asks.json` already keeps the answer across the redo; it must stay.
//     APPLIED (Phase 2): `asks`, `redo` and `two-runs` `asks.json` — every step's `priorItems` holds
//     the change request's answers, `two-runs` lists run 1's ask (and, read without rounds, counts
//     it in `askedSoFar`, as before rounds).
//   - Phase 3, the CR store's durable event: a recovery restart applies `recoveryStarted`, which
//     appends `cr.fact.changed` (`cr-store:<crId>:v<n>`) beside the projection's event. APPLIED:
//     `two-runs` and `recovered-generation` `events.json` and `run-record.json` (the event log
//     part and its digest) carry it; nothing else moved.
//   - Phase 7.6, designing read from `stopAfter`: `facts.json` — the pipeline's `stop` and the
//     Dispatcher's `stop`, `designing` and `waiting` read from the one stored `stopAfter`, not from
//     the run's state (which names its stop only once the run arrives there). Today
//     `parallel-deliveries` — started with `stopAfter: detailed_design`, still at the detailed
//     design — reads `pipeline.stop.stopAfter: null`, `dispatch.changeRequest.stop: null` and
//     `designing: false`; its `detail.json` row says `stopAfter: "detailed_design"`.
//     APPLIED (Phase 7.6): `parallel-deliveries/facts.json` reads the stop from the start
//     (`stop.after: detailed_design`, `designing: true`); every start applies `stopSet` through
//     the store, so every scenario's `events.json` and `run-record.json` carry its
//     `cr.fact.changed`.
//   - Phase 8, the progress through the store (`doc.progress`): APPLIED. Every progress write is a
//     store change now, so it moves the document's version: a recovery restart's `recoveryStarted`
//     (`cr-store:<crId>:v<n>`) is written at a later version (`two-runs`, `recovered-generation`:
//     v2 → v3), and in the same write as the reserved progress, before it, so its `cr.fact.changed`
//     now precedes the restart's `cr.state.changed` in `events.json` (and the event log part and
//     digest of `run-record.json`). Every `cr.state.changed` keeps its id, data and order. Every
//     scenario's `folder.json` names a new `state.json` digest of the same bytes: the state is read
//     back through its schema, so its keys are in the schema's order (as Postgres' jsonb reorders
//     them on every stack) — Phase 9 replaces `state.json` with the exporter's anyway.
//   - Phase 8.4, the record ids read from the attempts' placement: APPLIED. The progress names no
//     attempt; the snapshot's steps', gates' and park's record ids are derived from where the store
//     placed each attempt (`core/state/progress-records.ts`), as the workflow wrote them. Two goldens
//     move, both where the seeds had stated ids no workflow writes: `two-runs` `snapshot.json` and
//     `facts.json` — run 2's design triage and architect name only run 2's attempts (`…311`,
//     `…312`), not run 1's (`…301`, `…308`, `…302`): a start-over clears the steps and the new run
//     never names an earlier run's attempt; and `folder.json` of `two-runs` and `redo` — the
//     exported `state.json` holds the derived ids: in `redo`, the design gate's `recordIds` are every
//     attempt of its entry (`…303`, `…304`, `…305`, as `applyGate` writes `recordIds` and
//     `accumulatedRecordIds` alike), its accepted revise `…304` is in `reviseRecordIds` and hoisted
//     onto the architect's step (`hoistGate`), where the seed had the gate's current cycle alone and
//     no revise. Every event, ask, timing, audit, run record and every other snapshot is unchanged.
//   - Phase 9, the exported CR folder: `folder.json` — the files are written by the exporter from
//     the store, so `state.json` and `.retained/` change shape and each step's files are the
//     export's; every other read model keeps its content. APPLIED (Phase 9.1, 9.5): every
//     scenario's `folder.json` lost `state.json` and every `.retained/<digest>` (9.5: neither is
//     written, nothing read them); every other file — `requirements.md`, `plan.yaml`, each step's
//     `result.*` — has the digest, size and committed mark it had (the exporter writes each
//     delivery's own attempt's revisions from the store's outbox, byte for byte). A document
//     revision's export entry takes no version and appends no event, so every `events.json`,
//     `run-record.json` and other golden is unchanged.
//   - _plans/next-actions.md 4.5, the next action's offers: `explain-cr.json` — every
//     `nextAction` carries `offers` (what the subject it waits on offers, keep-first). APPLIED: none
//     of the seeds waits on a park the offers read here (the fakes register no next-actions
//     subject), so every `offers` is `[]`; nothing else moved.
//   - _plans/agent-cr-wait-note-and-step-handoff.md 5.1, the skipped plan steps: `snapshot.json` —
//     every snapshot carries `planSkips` (the steps its phases no longer owe). APPLIED: no seed
//     skips a step, so every `planSkips` is `[]`; nothing else moved.
//   - _plans/tokens-and-cost-everywhere.md 5.0, one usage shape: `snapshot.json` — every record
//     cost and cost rollup of the run tree, and every activity's session footer, carries `usage`
//     (a `UsageSummary` of the same sessions). APPLIED: only `usage` was added; no amount, count or
//     token total moved.
//   - _plans/tokens-and-cost-everywhere.md 5.5, cr_timing's split by session route:
//     `cr-timing.json` — the totals gain `costEstimatedUsd` and each activity `costUsd`,
//     `costEstimated` and `costEstimatedUsd` (null where it filed no session). APPLIED: only those
//     fields were added; nothing else moved.
//   - _plans/cr-lands-as-one-commit.md 1.1, step records out of git: `folder.json` — every file
//     reads `committed: false` (a step's delivery is a store revision written into the worktree,
//     never a commit), and the CR ids move by an offset (the fake mints no commit shas for step
//     deliveries any more). APPLIED: nothing else moved.
//
// Rewrite: `ROGO_BASELINE_WRITE=1 pnpm exec vitest run --project default
// test/unit/change-requests/cr-baseline.spec.ts` (from `apps/api`), then
// `pnpm exec biome format --write test/fixtures/cr-baseline`. Compared by value, so biome's
// whitespace does not count. Normalised: every id a fake mints with `randomUUID` reads
// `<random-n>` (`capture.ts`, `normalised`) — none does today; the clock is fixed at `NOW`, so no
// time is rewritten. The CR ids, the intake records' and the fake commit shas are the fakes'
// counter's (`fakeUuid`, `fakeSha`): deterministic, so kept, but a change in how many ids the
// harness mints before a seed moves them all at once — such a diff is an offset, not behaviour.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { resetStepIns } from '../../../src/change-requests/core/ports/StepIns.port.js';
import { resetRunAuditService } from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import {
  normalised,
  READ_MODELS,
  type ReadModels,
  readModels,
  wireReaders,
} from '../../fixtures/cr-baseline/capture.js';
import { SCENARIOS } from '../../fixtures/cr-baseline/seeds.js';
import { NOW, openWorld } from '../../fixtures/cr-baseline/world.js';
import { resetAllPorts } from '../../integration/_setup.js';

const GOLDENS = fileURLToPath(new URL('../../fixtures/cr-baseline/', import.meta.url));
const byName = (a: string, b: string): number => a.localeCompare(b);
const WRITE = process.env['ROGO_BASELINE_WRITE'] === '1';

const captured = new Map<string, ReadModels>();
// Every commit the scenarios' worktrees made, as the fake git recorded them.
let commits: { message: string; paths: readonly string[] }[] = [];

beforeAll(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const world = openWorld();
  const readers = wireReaders(world);
  // Seeded first, in order, then read: one world holds them all, as one database would.
  const seeded = [];
  for (const scenario of SCENARIOS) seeded.push({ scenario, cr: await scenario.seed(world) });
  for (const { scenario, cr } of seeded) {
    captured.set(scenario.name, normalised(await readModels(world, readers, cr)) as ReadModels);
  }
  commits = [...world.h.store.worktrees.values()].flatMap((wt) => wt.commits);
});

afterAll(() => {
  vi.useRealTimers();
  resetStepIns();
  resetRunAuditService();
  resetAllPorts();
});

function golden(file: string, value: unknown): void {
  if (WRITE) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
    return;
  }
  expect(existsSync(file), `missing golden ${path.relative(GOLDENS, file)}`).toBe(true);
  expect(value).toEqual(JSON.parse(readFileSync(file, 'utf8')));
}

describe('the CR baseline', () => {
  for (const scenario of SCENARIOS) {
    describe(scenario.name, () => {
      it.each(READ_MODELS)('%s is its golden', (name) => {
        const models = captured.get(scenario.name);
        if (models === undefined) throw new Error(`${scenario.name} was not captured`);
        golden(
          path.join(GOLDENS, scenario.name, `${name}.json`),
          new Map(Object.entries(models)).get(name),
        );
      });
    });
  }

  // _plans/cr-lands-as-one-commit.md Phase 1: every scenario's steps delivered, and not one of them
  // became a commit — no `rogo:` step commit, no CR-folder path in any commit.
  it('no step became a commit, and no commit carries the CR folder', () => {
    expect(commits.filter((c) => c.message.startsWith('rogo:'))).toEqual([]);
    expect(
      commits.flatMap((c) => c.paths).filter((p) => p.startsWith('_rogo/change-requests/')),
    ).toEqual([]);
  });

  // A golden no read model writes any more is a baseline nobody checks.
  it('holds no golden it does not read', () => {
    const expected = SCENARIOS.flatMap((s) => READ_MODELS.map((m) => `${s.name}/${m}.json`));
    const present = readdirSync(GOLDENS, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((dir) =>
        readdirSync(path.join(GOLDENS, dir.name)).map((file) => `${dir.name}/${file}`),
      );
    expect(present.toSorted(byName)).toEqual(expected.toSorted(byName));
  });
});
