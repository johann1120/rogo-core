// The design split baseline (_plans/mvp-rework/07-design-split.md, 7.1), taken before any of the
// split's changes. What it pins is what the split moves or must leave alone; a later step that
// changes one of these names it as an intended diff and edits it here, in the same step.
//
//   - the CR-3 old design re-judged by today's gate (refused, `component_key_missing` among its
//     findings);
//   - which `_rogo` documents reach which activity, for Rogo's catalog and the rig's (a copy of
//     `rogo-mvp-test`'s `_rogo/` at 6f613e34, in `rig-rogo/`);
//   - the architect review's state (`GET …/design-review/state`) on the CR-3 design.
//
// What it pinned and others now hold (Phase 9 of _plans/faster-check-gates.md): the global
// coverage set, every live activity type with its agent and the level-keyed rows
// (unit/agent-execution/global-coverage.spec.ts), the table's seed boundaries (seeds.spec.ts) and
// step ids (cr-step-routing.spec.ts), `plannerOutput` over the table
// (integration/shared-steps.spec.ts), a whole pre-split design passing the gate
// (detailed-design.spec.ts, on `whole-design.json` here), the CR-3 documents `renderDesignDocs`
// writes (high-level-design-old-design-baseline.spec.ts) and a verdict approving through the route
// (integration/design-review.int.spec.ts).
//
// Intended diffs, by step:
//   - 7.3: `detailed_design` joins the live types (on the Null agent until 7.7 gives it a default)
//     and the profile list, where it reads what the architect reads — both are role `designer`.
//   - 7.4: its three reviewers, `detailed_design_review_l1..l3`, join the live types (on the Null
//     agent until 7.7).
//   - 7.6: the table gains the detailed design (4) and its gate (5); planning and everything
//     after it move down by two — step ids from `default-cr-4` on, and the seed boundaries, with
//     gate 5 named `detailed_design_review`. `plannerOutput` still hands the phases step the
//     release planner's output.
//   - 7.7: the global coverage set gives `detailed_design` the headless producer and its reviewers
//     the headless reviewer, and the level-keyed rows gain `detailed_design` at L3 on a person's
//     own session.
//   - 7.9: the file-level documents move to the detailed design by name, the architect excluded —
//     Rogo's `check.harness-change`, `check.side-effects`, `check.observability-design`, the rig's
//     `rule.status-vocabulary-in-sync`, `std.api-conventions`, `std.web-conventions` (the rig
//     copy in `rig-rogo/` carries the change committed to `rogo-mvp-test`) — and
//     `check.map-proposal`, in both catalogs, to the architect alone, the detail excluded.
//   - mvp-rework 15 (functional domain gates) 15.12: Rogo's `check.map-proposal` becomes
//     `check.functional-area-list`, and reaches the detailed design too (it refines the list); the
//     rig's copy in `rig-rogo/` stays as it is until the operator commits the rig's documents.
//   - design-levels-adoption 5.2: the architect's submit schema no longer has the interface and
//     data-model changes, the verification and the analyses; the CR-3 design is read as a stored
//     one (`storedSubmitDesignSchema`, which still has them), so the gate judges what it did.
//   - architecture-base-documents Phases 3–4: Rogo's catalog gains the base set's rule documents
//     `arch.structure`, `arch.quality-goals`, `arch.constraints` and `std.web-styling`, and loses
//     the two references retired to `_docs` (`ref.code-harness`, `ref.observability-framework`,
//     deprecated) and the seven rules folded into their architecture documents
//     (`rule.acp-launch-profile-only`, `rule.harness-config-per-run`, `rule.harness-id-not-branched`,
//     `rule.harness-state-under-data-dir` into `arch.code-harness`; `rule.alloy-keeps-query-labels`,
//     `rule.audit-emit-never-fails-step`, `rule.no-changerequestid-loki-label` into
//     `arch.observability-framework`; superseded). The fates are pinned by
//     `test/unit/governance/delivered-obligations-baseline.spec.ts`.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { DesignGateContext } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { designGateFindings } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import {
  type SubmitDesignInput,
  storedSubmitDesignSchema,
} from '../../../src/change-requests/core/activities/solution-design/schema.js';
import { DesignSessionState } from '../../../src/change-requests/core/activities/solution-design/state.js';
import { SOLUTION_DESIGN_CONTRACT_ID } from '../../../src/change-requests/core/activities/solution-design/tools.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { getPriorOutputReader } from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/index.js';
import { compileDocumentIndex } from '../../../src/governance/core/document-driven-governance/compile.js';
import { documentReaches } from '../../../src/governance/core/document-driven-governance/select.js';
import type { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CR3 = path.join(HERE, '../../fixtures/prior-outputs/cr-3');
const BASELINE = path.join(HERE, '../../fixtures/change-requests/design-split-baseline');
const REPO_ROOT = path.join(HERE, '../../../../..');

function json(file: string): Record<string, unknown> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
}

function cr3(type: string): Record<string, unknown> {
  return json(path.join(CR3, `${type}.json`));
}

function cr3Payload(): SubmitDesignInput {
  return storedSubmitDesignSchema.parse(cr3('solution_architect')['payload']);
}

// ── the gate on an old design ─────────────────────────────────────────────────

function gateContext(over: Partial<DesignGateContext> = {}): DesignGateContext {
  return {
    triage: { depth: 'full', mustCover: [], requiredAnalyses: [] },
    requirementIds: [],
    draft: new DesignSessionState(SOLUTION_DESIGN_CONTRACT_ID),
    listing: null,
    knownDecisionMemoryIds: [],
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    presentation: {
      revision: null,
      coChange: { partners: [], commitsScanned: 0 },
      adoptedAssumptions: [],
    },
    ...over,
  };
}

describe("today's design gate", () => {
  it('refuses the CR-3 old design re-judged, unchanged', () => {
    expect(
      designGateFindings(cr3Payload(), gateContext()).map((f) => f.code),
    ).toMatchInlineSnapshot(`
      [
        "component_key_missing",
        "component_kind_missing",
        "high_level_missing",
      ]
    `);
  });
});

// ── which documents reach which activity ──────────────────────────────────────

// The design, planning and review activities the split touches, and the coder beside them.
const PROFILE_ACTIVITIES = [
  'design_triage',
  'solution_architect',
  'design_review_l1',
  'design_review_l2',
  'design_review_l3',
  // 7.3: the new activity, role `designer` like the architect.
  'detailed_design',
  'planning_triage',
  'release_planner',
  'plan_review_l1',
  'developer',
  'code_review_l1',
];

async function profilePerActivity(root: string): Promise<string[]> {
  const index = await compileDocumentIndex(root);
  // The superset: no area, no diff, no kind, no floor yet — every axis admits.
  const cr = { areas: null, changedPaths: null, requestKind: null, rigor: null };
  return PROFILE_ACTIVITIES.map((type) => {
    const def = activityTypeDefinition(type);
    if (def === null) throw new Error(`no definition for ${type}`);
    const ids = index.documents
      .filter((doc) => documentReaches(doc, { type, role: def.role, concerns: def.concerns }, cr))
      .map((doc) => doc.id)
      .toSorted((a, b) => a.localeCompare(b));
    return `${type}: ${ids.join(', ')}`;
  });
}

describe('the documents each activity reads', () => {
  it("in Rogo's catalog", async () => {
    expect(await profilePerActivity(REPO_ROOT)).toMatchInlineSnapshot(`
      [
        "design_triage: arch.attachments, arch.bot-integration, arch.code-harness, arch.constraints, arch.conversations, arch.cr-state, arch.decision-model, arch.improvement-suggestions, arch.observability-framework, arch.product, arch.quality-goals, arch.run-audit, arch.run-record-and-analysis, arch.run-retrospectives, arch.storage-layer, arch.structure, arch.target-chat, arch.work-chains-and-dispatcher, check.functional-area-list, check.harness-change, check.proven-before-merge, rule.actor-from-req-actor, rule.chat-proposes-never-writes, rule.conversation-toolsets-one-guard, rule.decision-model-never-sole-gate, rule.dispatcher-acts-only-on-its-list, rule.people-default-deny, rule.readiness-decided-once, rule.recording-off-the-step-path, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.rule-checks-are-pure, rule.run-record-read-only-by-analysis, rule.start-goes-through-the-chain, rule.systems-default-deny, rule.tables-live-in-their-domain-schema, std.docker-objects-in-a-change-request, std.harness-runtimes-and-launch-profiles, std.solid-in-run-services",
        "solution_architect: arch.attachments, arch.bot-integration, arch.code-harness, arch.constraints, arch.conversations, arch.cr-state, arch.decision-model, arch.improvement-suggestions, arch.product, arch.run-audit, arch.run-record-and-analysis, arch.run-retrospectives, arch.storage-layer, arch.structure, arch.target-chat, arch.work-chains-and-dispatcher, check.functional-area-list, check.harness-change, check.proven-before-merge, rule.analysis-on-subscriptions-only, rule.bot-files-only-on-approval, rule.bot-hooks-signed-and-scoped, rule.chat-proposes-never-writes, rule.conversation-toolsets-one-guard, rule.decision-model-never-sole-gate, rule.dispatcher-acts-only-on-its-list, rule.functional-area-in-full, rule.grafana-reads-run-audit-only, rule.people-default-deny, rule.readiness-decided-once, rule.recording-off-the-step-path, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.retrospectives-never-file-work, rule.run-analysis-read-only, rule.run-record-immutable, rule.run-record-read-only-by-analysis, rule.session-tool-host-per-session-token, rule.start-goes-through-the-chain, rule.systems-default-deny, std.solid-in-run-services",
        "design_review_l1: arch.attachments, arch.bot-integration, arch.code-harness, arch.constraints, arch.conversations, arch.cr-state, arch.decision-model, arch.improvement-suggestions, arch.observability-framework, arch.product, arch.quality-goals, arch.run-audit, arch.run-record-and-analysis, arch.run-retrospectives, arch.storage-layer, arch.structure, arch.target-chat, arch.work-chains-and-dispatcher, check.functional-area-list, check.harness-change, check.observability-design, check.proven-before-merge, check.side-effects, rule.actor-from-req-actor, rule.analysis-on-subscriptions-only, rule.audit-fixture-append-only, rule.bot-files-only-on-approval, rule.bot-hooks-signed-and-scoped, rule.chat-proposes-never-writes, rule.conversation-toolsets-one-guard, rule.decision-model-never-sole-gate, rule.dispatcher-acts-only-on-its-list, rule.functional-area-in-full, rule.grafana-reads-run-audit-only, rule.log-through-getlogger, rule.people-default-deny, rule.readiness-decided-once, rule.recording-off-the-step-path, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.retrospectives-never-file-work, rule.rule-checks-are-pure, rule.run-analysis-read-only, rule.run-record-immutable, rule.run-record-read-only-by-analysis, rule.session-tool-host-per-session-token, rule.start-goes-through-the-chain, rule.systems-default-deny, rule.tables-live-in-their-domain-schema, std.docker-objects-in-a-change-request, std.harness-runtimes-and-launch-profiles, std.solid-in-run-services, std.telemetry-conventions, std.web-styling",
        "design_review_l2: arch.attachments, arch.bot-integration, arch.code-harness, arch.constraints, arch.conversations, arch.cr-state, arch.decision-model, arch.improvement-suggestions, arch.observability-framework, arch.product, arch.quality-goals, arch.run-audit, arch.run-record-and-analysis, arch.run-retrospectives, arch.storage-layer, arch.structure, arch.target-chat, arch.work-chains-and-dispatcher, check.functional-area-list, check.harness-change, check.observability-design, check.proven-before-merge, check.side-effects, rule.actor-from-req-actor, rule.analysis-on-subscriptions-only, rule.audit-fixture-append-only, rule.bot-files-only-on-approval, rule.bot-hooks-signed-and-scoped, rule.chat-proposes-never-writes, rule.conversation-toolsets-one-guard, rule.decision-model-never-sole-gate, rule.dispatcher-acts-only-on-its-list, rule.functional-area-in-full, rule.grafana-reads-run-audit-only, rule.log-through-getlogger, rule.people-default-deny, rule.readiness-decided-once, rule.recording-off-the-step-path, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.retrospectives-never-file-work, rule.rule-checks-are-pure, rule.run-analysis-read-only, rule.run-record-immutable, rule.run-record-read-only-by-analysis, rule.session-tool-host-per-session-token, rule.start-goes-through-the-chain, rule.systems-default-deny, rule.tables-live-in-their-domain-schema, std.docker-objects-in-a-change-request, std.harness-runtimes-and-launch-profiles, std.solid-in-run-services, std.telemetry-conventions, std.web-styling",
        "design_review_l3: arch.attachments, arch.bot-integration, arch.code-harness, arch.constraints, arch.conversations, arch.cr-state, arch.decision-model, arch.improvement-suggestions, arch.observability-framework, arch.product, arch.quality-goals, arch.run-audit, arch.run-record-and-analysis, arch.run-retrospectives, arch.storage-layer, arch.structure, arch.target-chat, arch.work-chains-and-dispatcher, check.functional-area-list, check.harness-change, check.observability-design, check.proven-before-merge, check.side-effects, rule.actor-from-req-actor, rule.analysis-on-subscriptions-only, rule.audit-fixture-append-only, rule.bot-files-only-on-approval, rule.bot-hooks-signed-and-scoped, rule.chat-proposes-never-writes, rule.conversation-toolsets-one-guard, rule.decision-model-never-sole-gate, rule.dispatcher-acts-only-on-its-list, rule.functional-area-in-full, rule.grafana-reads-run-audit-only, rule.log-through-getlogger, rule.people-default-deny, rule.readiness-decided-once, rule.recording-off-the-step-path, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.retrospectives-never-file-work, rule.rule-checks-are-pure, rule.run-analysis-read-only, rule.run-record-immutable, rule.run-record-read-only-by-analysis, rule.session-tool-host-per-session-token, rule.start-goes-through-the-chain, rule.systems-default-deny, rule.tables-live-in-their-domain-schema, std.docker-objects-in-a-change-request, std.harness-runtimes-and-launch-profiles, std.solid-in-run-services, std.telemetry-conventions, std.web-styling",
        "detailed_design: arch.attachments, arch.bot-integration, arch.code-harness, arch.constraints, arch.conversations, arch.cr-state, arch.decision-model, arch.improvement-suggestions, arch.observability-framework, arch.product, arch.quality-goals, arch.run-audit, arch.run-record-and-analysis, arch.run-retrospectives, arch.storage-layer, arch.structure, arch.target-chat, arch.work-chains-and-dispatcher, check.functional-area-list, check.harness-change, check.observability-design, check.proven-before-merge, check.side-effects, rule.actor-from-req-actor, rule.analysis-on-subscriptions-only, rule.audit-fixture-append-only, rule.bot-files-only-on-approval, rule.bot-hooks-signed-and-scoped, rule.chat-proposes-never-writes, rule.conversation-toolsets-one-guard, rule.decision-model-never-sole-gate, rule.dispatcher-acts-only-on-its-list, rule.functional-area-in-full, rule.grafana-reads-run-audit-only, rule.log-through-getlogger, rule.people-default-deny, rule.readiness-decided-once, rule.recording-off-the-step-path, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.retrospectives-never-file-work, rule.rule-checks-are-pure, rule.run-analysis-read-only, rule.run-record-immutable, rule.run-record-read-only-by-analysis, rule.session-tool-host-per-session-token, rule.start-goes-through-the-chain, rule.systems-default-deny, rule.tables-live-in-their-domain-schema, std.docker-objects-in-a-change-request, std.harness-runtimes-and-launch-profiles, std.solid-in-run-services, std.telemetry-conventions, std.web-styling",
        "planning_triage: arch.work-chains-and-dispatcher, check.harness-change, check.proven-before-merge, rule.dispatcher-acts-only-on-its-list, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.start-goes-through-the-chain, std.docker-objects-in-a-change-request",
        "release_planner: arch.attachments, arch.bot-integration, arch.code-harness, arch.constraints, arch.conversations, arch.cr-state, arch.decision-model, arch.improvement-suggestions, arch.observability-framework, arch.product, arch.run-audit, arch.run-record-and-analysis, arch.run-retrospectives, arch.structure, arch.target-chat, arch.work-chains-and-dispatcher, check.harness-change, check.observability-design, check.proven-before-merge, check.side-effects, rule.actor-from-req-actor, rule.analysis-on-subscriptions-only, rule.chat-proposes-never-writes, rule.conversation-toolsets-one-guard, rule.decision-model-never-sole-gate, rule.dispatcher-acts-only-on-its-list, rule.functional-area-in-full, rule.people-default-deny, rule.readiness-decided-once, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.start-goes-through-the-chain, rule.systems-default-deny, std.docker-objects-in-a-change-request, std.harness-runtimes-and-launch-profiles, std.solid-in-run-services",
        "plan_review_l1: arch.attachments, arch.bot-integration, arch.code-harness, arch.constraints, arch.conversations, arch.cr-state, arch.decision-model, arch.improvement-suggestions, arch.observability-framework, arch.product, arch.quality-goals, arch.run-audit, arch.run-record-and-analysis, arch.run-retrospectives, arch.storage-layer, arch.structure, arch.target-chat, arch.work-chains-and-dispatcher, check.functional-area-list, check.harness-change, check.observability-design, check.proven-before-merge, check.side-effects, rule.actor-from-req-actor, rule.analysis-on-subscriptions-only, rule.audit-fixture-append-only, rule.bot-files-only-on-approval, rule.bot-hooks-signed-and-scoped, rule.chat-proposes-never-writes, rule.conversation-toolsets-one-guard, rule.decision-model-never-sole-gate, rule.dispatcher-acts-only-on-its-list, rule.functional-area-in-full, rule.grafana-reads-run-audit-only, rule.log-through-getlogger, rule.people-default-deny, rule.readiness-decided-once, rule.recording-off-the-step-path, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.retrospectives-never-file-work, rule.rule-checks-are-pure, rule.run-analysis-read-only, rule.run-record-immutable, rule.run-record-read-only-by-analysis, rule.session-tool-host-per-session-token, rule.start-goes-through-the-chain, rule.systems-default-deny, rule.tables-live-in-their-domain-schema, std.docker-objects-in-a-change-request, std.harness-runtimes-and-launch-profiles, std.solid-in-run-services, std.telemetry-conventions, std.web-styling",
        "developer: arch.attachments, arch.bot-integration, arch.code-harness, arch.constraints, arch.conversations, arch.cr-state, arch.decision-model, arch.improvement-suggestions, arch.observability-framework, arch.product, arch.quality-goals, arch.run-audit, arch.run-record-and-analysis, arch.run-retrospectives, arch.storage-layer, arch.structure, arch.target-chat, arch.work-chains-and-dispatcher, check.harness-change, check.observability-design, check.proven-before-merge, check.side-effects, rule.actor-from-req-actor, rule.analysis-on-subscriptions-only, rule.audit-fixture-append-only, rule.bot-files-only-on-approval, rule.bot-hooks-signed-and-scoped, rule.chat-proposes-never-writes, rule.conversation-toolsets-one-guard, rule.decision-model-never-sole-gate, rule.dispatcher-acts-only-on-its-list, rule.functional-area-in-full, rule.grafana-reads-run-audit-only, rule.log-through-getlogger, rule.people-default-deny, rule.readiness-decided-once, rule.recording-off-the-step-path, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.retrospectives-never-file-work, rule.rule-checks-are-pure, rule.run-analysis-read-only, rule.run-record-immutable, rule.run-record-read-only-by-analysis, rule.session-tool-host-per-session-token, rule.start-goes-through-the-chain, rule.systems-default-deny, rule.tables-live-in-their-domain-schema, std.docker-objects-in-a-change-request, std.harness-runtimes-and-launch-profiles, std.solid-in-run-services, std.telemetry-conventions, std.web-styling",
        "code_review_l1: arch.attachments, arch.bot-integration, arch.code-harness, arch.constraints, arch.conversations, arch.cr-state, arch.decision-model, arch.improvement-suggestions, arch.observability-framework, arch.product, arch.quality-goals, arch.run-audit, arch.run-record-and-analysis, arch.run-retrospectives, arch.storage-layer, arch.structure, arch.target-chat, arch.work-chains-and-dispatcher, check.functional-area-list, check.harness-change, check.observability-design, check.proven-before-merge, check.side-effects, rule.actor-from-req-actor, rule.analysis-on-subscriptions-only, rule.audit-fixture-append-only, rule.bot-files-only-on-approval, rule.bot-hooks-signed-and-scoped, rule.chat-proposes-never-writes, rule.conversation-toolsets-one-guard, rule.decision-model-never-sole-gate, rule.dispatcher-acts-only-on-its-list, rule.functional-area-in-full, rule.grafana-reads-run-audit-only, rule.log-through-getlogger, rule.people-default-deny, rule.readiness-decided-once, rule.recording-off-the-step-path, rule.redo-returns-the-branch, rule.redo-through-a-request, rule.retrospectives-never-file-work, rule.rule-checks-are-pure, rule.run-analysis-read-only, rule.run-record-immutable, rule.run-record-read-only-by-analysis, rule.session-tool-host-per-session-token, rule.start-goes-through-the-chain, rule.systems-default-deny, rule.tables-live-in-their-domain-schema, std.docker-objects-in-a-change-request, std.harness-runtimes-and-launch-profiles, std.solid-in-run-services, std.telemetry-conventions, std.web-styling",
      ]
    `);
  });

  it("in the rig's catalog", async () => {
    expect(await profilePerActivity(path.join(BASELINE, 'rig-rogo'))).toMatchInlineSnapshot(`
      [
        "design_triage: arch.layering, check.map-proposal, checklist.pr-review, ref.known-limitations, ref.repo-purpose",
        "solution_architect: arch.layering, check.map-proposal, ref.known-limitations, rule.api-change-has-test, rule.auth-on-every-route, rule.fixture-data-fictional, rule.no-new-dependencies",
        "design_review_l1: arch.layering, check.map-proposal, ref.known-limitations, rule.api-change-has-test, rule.auth-on-every-route, rule.fixture-data-fictional, rule.no-new-dependencies, rule.status-vocabulary-in-sync, std.api-conventions, std.code-style, std.markdown-docs, std.web-conventions",
        "design_review_l2: arch.layering, check.map-proposal, ref.known-limitations, rule.api-change-has-test, rule.auth-on-every-route, rule.fixture-data-fictional, rule.no-new-dependencies, rule.status-vocabulary-in-sync, std.api-conventions, std.code-style, std.markdown-docs, std.web-conventions",
        "design_review_l3: arch.layering, check.map-proposal, ref.known-limitations, rule.api-change-has-test, rule.auth-on-every-route, rule.fixture-data-fictional, rule.no-new-dependencies, rule.status-vocabulary-in-sync, std.api-conventions, std.code-style, std.markdown-docs, std.web-conventions",
        "detailed_design: arch.layering, ref.known-limitations, rule.api-change-has-test, rule.auth-on-every-route, rule.fixture-data-fictional, rule.no-new-dependencies, rule.status-vocabulary-in-sync, std.api-conventions, std.web-conventions",
        "planning_triage: checklist.pr-review, ref.known-limitations, ref.repo-purpose",
        "release_planner: checklist.pr-review, ref.known-limitations, rule.api-change-has-test, rule.no-new-dependencies",
        "plan_review_l1: arch.layering, check.map-proposal, checklist.pr-review, ref.known-limitations, rule.api-change-has-test, rule.auth-on-every-route, rule.fixture-data-fictional, rule.no-new-dependencies, rule.status-vocabulary-in-sync, std.api-conventions, std.code-style, std.markdown-docs, std.web-conventions",
        "developer: arch.layering, checklist.pr-review, ref.known-limitations, ref.repo-purpose, rule.api-change-has-test, rule.auth-on-every-route, rule.fixture-data-fictional, rule.no-new-dependencies, rule.status-vocabulary-in-sync, std.api-conventions, std.code-style, std.markdown-docs, std.web-conventions",
        "code_review_l1: arch.layering, check.map-proposal, checklist.pr-review, ref.known-limitations, rule.api-change-has-test, rule.auth-on-every-route, rule.fixture-data-fictional, rule.no-new-dependencies, rule.status-vocabulary-in-sync, std.api-conventions, std.code-style, std.markdown-docs, std.web-conventions",
      ]
    `);
  });
});

// ── the architect review's state and verdict ──────────────────────────────────

const auth = { 'x-test-user': 'operator' };
const TICKET_ID = '00000000-0000-4000-8000-00000000d501';
const REVIEW_RECORD_ID = 'record-design-split-review';

describe("the architect review's surface on the CR-3 design", () => {
  let harness: TestHarness;
  let crId: string;

  beforeAll(() => {
    resetStructuredContracts();
    registerActivityContracts();
  });
  afterAll(() => {
    resetStructuredContracts();
  });

  beforeEach(async () => {
    harness = buildTestApp();
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Record a payment', requirements: '# reqs' },
      'tester',
    );
    crId = cr.id;
    const design = cr3('solution_architect');
    seedRecord(harness, {
      id: 'record-cr3-design',
      changeRequestId: crId,
      activityType: 'solution_architect',
      createdAt: new Date(1000),
      outputData: design,
    });
    seedRecord(harness, {
      id: REVIEW_RECORD_ID,
      changeRequestId: crId,
      activityType: 'design_review_l1',
      status: 'in_progress',
      inputData: { parameters: { cycle: 1 } },
      createdAt: new Date(2000),
      outputData: { shape: 'human_task', summary: 'Waiting on human verdict' },
    });
    seedTicket(harness, crId);
    const reader = getPriorOutputReader() as FakePriorOutputReader;
    reader.set(crId, 'design_triage', cr3('design_triage'));
    reader.set(crId, 'solution_architect', design);
    const review = harness.store.activities.get('design_review_l1');
    if (!review) throw new Error('harness has no design_review_l1');
    review.structuredContract = 'design_review@1';
    review.role = 'reviewer';
    review.contextRequirements = [
      { kind: 'prior_output', activity_type: 'design_triage' },
      { kind: 'prior_output', activity_type: 'solution_architect' },
    ] as unknown as Record<string, unknown>;
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('GET state reads the architect’s revision', async () => {
    const res = await request(harness.app)
      .get(`/api/change-requests/${crId}/tickets/${TICKET_ID}/design-review/state`)
      .set(auth);
    expect(res.status).toBe(200);
    const data = res.body.data as {
      revisionId: number;
      priorRevisionId: number | null;
      documents: string[];
      sections: { id: string }[];
      mustAnswer: { id: string }[];
      traceability: { rows: { requirementId: string }[] };
      highLevelDesign: unknown;
    };
    expect({
      revisionId: data.revisionId,
      priorRevisionId: data.priorRevisionId,
      documents: data.documents,
      sections: data.sections.map((section) => section.id),
      mustAnswer: data.mustAnswer.map((question) => question.id),
      traceability: data.traceability.rows.map((row) => row.requirementId),
      highLevelDesign: data.highLevelDesign,
    }).toMatchInlineSnapshot(`
      {
        "documents": [
          "risks.md",
          "design.md",
          "decisions.md",
          "alternatives.md",
          "traceability.md",
          "open-questions.md",
          "review-summary.md",
        ],
        "highLevelDesign": null,
        "mustAnswer": [
          "dq-1",
          "dq-2",
          "dq-3",
        ],
        "priorRevisionId": null,
        "revisionId": 1,
        "sections": [
          "risks#risk-register",
          "risks#threat-model-stride",
          "risks#failure-matrix",
          "risks#capacity-math",
          "design#context",
          "design#goals",
          "design#non-goals",
          "design#approach",
          "design#components",
          "design#map-proposal",
          "design#interface-changes",
          "design#data-model-changes",
          "design#assumptions",
          "decisions#one-way-doors",
          "decisions#two-way-doors",
          "alternatives#do-nothing",
          "alternatives#alternatives-considered",
          "traceability#coverage",
          "traceability#not-addressed",
          "traceability#verification",
          "traceability#impact-neighbors",
          "open-questions#open-questions",
          "review-summary#summary",
          "review-summary#coverage-state",
          "review-summary#must-read",
          "review-summary#audit-trail",
          "review-summary#what-changed",
          "review-summary#critic-findings",
        ],
        "traceability": [
          "D1",
          "D2",
          "D3",
          "D4",
          "D5",
          "D6",
          "R1",
          "R2",
          "R3",
          "R4",
          "R5",
        ],
      }
    `);
  });
});

function seedRecord(harness: TestHarness, over: Partial<ActivityRecordRow> & { id: string }): void {
  const now = new Date();
  harness.store.activityRecords.set(over.id, {
    changeRequestId: '',
    phaseId: null,
    activityType: 'solution_architect',
    agentId: null,
    status: 'completed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-ds',
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
    ...over,
  });
}

function seedTicket(harness: TestHarness, changeRequestId: string): void {
  const row: InteractiveTicketRow = {
    id: TICKET_ID,
    changeRequestId,
    phaseId: null,
    activityType: 'design_review_l1',
    activityRecordId: REVIEW_RECORD_ID,
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 3,
    crSlug: 'record-a-payment',
    repositoryId: TEST_IDS.repositoryId,
    worktreePath: '/data/rogo/worktrees/cr-3',
    branch: 'cr-record-a-payment',
    promptSeed: null,
    priorComments: [],
    stepKey: 'step-3/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-ds',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
  harness.store.interactiveTickets.set(row.id, row);
}
