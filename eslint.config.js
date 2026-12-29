// Root ESLint flat config — single source of truth for the monorepo.
//
// Flat config does NOT walk up the tree; one root file governs everything.
// We layer:
//   1. base       — typescript-eslint strict + stylistic + security + sonarjs + unicorn + import-x
//   2. node-only  — applied to apps/api + scripts
//   3. nextjs-only — applied to apps/web

import base from '@rogo/eslint-config/base';
import nextjsExtras from '@rogo/eslint-config/nextjs';
import nodeExtras from '@rogo/eslint-config/node';
import crFacts from './eslint-rules/cr-facts.json' with { type: 'json' };
import rogo from './eslint-rules/index.js';
import levelActivityNames from './eslint-rules/level-activity-names.json' with { type: 'json' };

// ── No `NEXT_PUBLIC_*` under apps/web ──
//
// `next build` inlines every `NEXT_PUBLIC_*` it can see into the bundle, so a
// value read that way is frozen into the image and one web image could serve
// only one environment (_plans/image-oriented-deploy.md Phase 2). Browser-facing
// URLs are `BROWSER_*`, read server-side at render time through
// apps/web/src/env.ts and handed to the browser as props. Matched on the name
// in any form — `process.env.NEXT_PUBLIC_X`, `process.env['NEXT_PUBLIC_X']`, a
// template key, a destructured `{ NEXT_PUBLIC_X }`.
//
// Shared by two blocks below because flat config REPLACES a rule's options per
// file rather than merging them: the design-system block's own
// `no-restricted-syntax` would otherwise drop these for the .tsx files it covers.
const NEXT_PUBLIC_MESSAGE =
  'Never read NEXT_PUBLIC_* in apps/web: `next build` bakes it into the image. Read the value at run time through `env` (apps/web/src/env.ts, a BROWSER_* variable) and pass it to the browser as a prop.';
const noNextPublicEnv = [
  { selector: 'Identifier[name=/^NEXT_PUBLIC_/]', message: NEXT_PUBLIC_MESSAGE },
  { selector: 'Literal[value=/^NEXT_PUBLIC_/]', message: NEXT_PUBLIC_MESSAGE },
  { selector: 'TemplateElement[value.raw=/^NEXT_PUBLIC_/]', message: NEXT_PUBLIC_MESSAGE },
];

// ── A logged failure keeps its stack ──
//
// A logger call (`log.warn`, `wf.log.error`, …) whose object argument carries the error as
// `err|error|reason|detail: e.message`, `String(e)` or `e instanceof Error ? e.message : String(e)`
// throws the type, the stack and the cause chain away. `logger.ts` serializes `err` with pino's
// errWithCause, so the error itself goes under `err` (_docs/observability-framework.md, "Logging a
// failure").
// Workflow code is the exception: an Error loses its fields crossing the `wf.log` sink, so there a
// line carries `describeTemporalFailure(...)` instead. Both blocks also restate the `req.auth`
// selector, because flat config replaces a rule's options per file.
const REQ_AUTH_SELECTOR = {
  selector: "MemberExpression[object.property.name='auth'][property.name=/^(sub|payload)$/]",
  message:
    'Read who is calling from `actorOf(req)` (platform/features/middleware/actor.ts), never from `req.auth`.',
};
const LOGGED_ERROR_PROPERTY =
  'CallExpression[callee.property.name=/^(trace|debug|info|warn|error|fatal|log(Trace|Debug|Info|Warn|Error|Fatal))$/] > ObjectExpression > Property:matches([key.name=/^(err|error|reason|detail)$/], [key.value=/^(err|error|reason|detail)$/])';
const LOGGED_ERROR_STRING_SHAPES = [
  `${LOGGED_ERROR_PROPERTY}[value.type='MemberExpression'][value.property.name='message']`,
  `${LOGGED_ERROR_PROPERTY}[value.type='ChainExpression'][value.expression.property.name='message']`,
  `${LOGGED_ERROR_PROPERTY}[value.type='CallExpression'][value.callee.name='String']`,
  `${LOGGED_ERROR_PROPERTY}[value.type='ConditionalExpression'][value.consequent.property.name='message']`,
];
const PASS_ERR_MESSAGE =
  'Pass the error itself under `err` (pino prints its message, type, stack and cause), never `.message` or `String(e)` (_docs/observability-framework.md, "Logging a run and its failures").';
const PASS_DESCRIPTION_MESSAGE =
  'An Error loses its fields crossing the wf.log sink, and `.message` / `String(e)` throws the type and cause away: log `...describeTemporalFailure(error)` (or put it under a field) instead (_docs/observability-framework.md, "Logging a run and its failures").';
const noStringifiedLoggedError = LOGGED_ERROR_STRING_SHAPES.map((selector) => ({
  selector,
  message: PASS_ERR_MESSAGE,
}));
const noStringifiedWorkflowLoggedError = LOGGED_ERROR_STRING_SHAPES.map((selector) => ({
  selector,
  message: PASS_DESCRIPTION_MESSAGE,
}));

// ── A logged line never names the CR by hand ──
//
// The frame binds `changeRequestId` (run-logging contract, "Ids"); a hand-added `crId` is a second
// name for the same id that no query reads (_plans/run-logging/run-logging-and-error-handling.md,
// 18.2). Spread into the same blocks as the logged-error shapes.
const LOGGED_CR_ID = {
  selector:
    "CallExpression[callee.property.name=/^(trace|debug|info|warn|error|fatal|log(Trace|Debug|Info|Warn|Error|Fatal))$/] > ObjectExpression > Property:matches([key.name='crId'], [key.value='crId'])",
  message:
    'Never log `crId`: the frame binds `changeRequestId` (_docs/observability-framework.md, "Logging a run and its failures"); name the field `changeRequestId` if the frame does not carry it.',
};

// ── Every api log line goes through getLogger() ──
//
// `getLogger()` (apps/api/src/logger.ts) binds the correlation and request ids from
// AsyncLocalStorage; a line written past it — a second `pino()` instance, or `console` — has no
// correlation id, so `pnpm logs corr` and Grafana's trace link never find it
// (`rule.log-through-getlogger`). The rule's obligation speaks about a change's own lines; this
// lint is the whole-codebase half. The base pino instance is module-private to logger.ts, so the
// only way past it is a value import of `pino`; `import type { Logger } from 'pino'` stays allowed.
// Exempt: logger.ts itself (it builds the base instance), and env.ts for `console` (it validates
// the env logger.ts is built from, so on a bad env no logger exists yet). Tests are out of scope.
// `no-restricted-syntax` is restated per block (flat config replaces a rule's options per file),
// so this list is spread into each api block below.
const BASE_LOGGER_MESSAGE =
  'Log through getLogger() from apps/api/src/logger.ts (audit facts through getAuditEmitter()), never a pino instance of your own (rule.log-through-getlogger). `import type` from pino is fine.';
const noBaseLogger = [
  {
    selector: "ImportDeclaration[source.value='pino'][importKind='value']",
    message: BASE_LOGGER_MESSAGE,
  },
  { selector: "ImportExpression[source.value='pino']", message: BASE_LOGGER_MESSAGE },
  {
    selector: "CallExpression[callee.name='require'][arguments.0.value='pino']",
    message: BASE_LOGGER_MESSAGE,
  },
];
const API_TESTS = ['apps/api/src/**/*.{spec,test}.ts'];
// The frozen surfaces (AGENTS.md, "Frozen surfaces"): no new work, so the logging lints skip them.
const FROZEN_API = [
  'apps/api/src/organization/features/org/**/*.ts',
  'apps/api/src/platform/features/{notifications,diagnostics,operator,triage,debug}/**/*.ts',
  'apps/api/src/**/infrastructure/**/frozen/**/*.ts',
];

// ── `@rogo/api-schemas/primitives` never loads zod ──
//
// packages/api-schemas/src/primitives/ is the shared home of the pure helpers (text, slugs, lines,
// repo paths, markdown, records, thrown values — _plans/one-citation-reader-and-shared-helpers.md,
// Phase 2), published as the subpath `@rogo/api-schemas/primitives`. Temporal workflow code may
// import it, and the worker bundles workflow files, where zod is banned
// (packages/eslint-config/node.js, "Workflow determinism boundary"). So no file there imports zod,
// as a value or a type. Its modules also import nothing outside their folder: the package root and
// the schema modules beside primitives/ load zod. The specs may reach out of the folder but import
// no zod either. Two blocks, because flat config replaces a rule's options per file rather than
// merging them.
const PRIMITIVES = 'packages/api-schemas/src/primitives/**/*.ts';
const PRIMITIVES_ZOD_MESSAGE =
  '`@rogo/api-schemas/primitives` is the zod-free subpath: Temporal workflow code imports it, and the worker bundle must not load zod. Schemas live in the package root, never here.';
const PRIMITIVES_INSIDE_MESSAGE =
  'A module of `@rogo/api-schemas/primitives` imports only its own folder (`./<module>.js`): the package root and the schema modules load zod, which the workflow bundle must not. Move what both need into primitives/.';
const primitivesNoZod = {
  paths: [{ name: 'zod', message: PRIMITIVES_ZOD_MESSAGE }],
  patterns: [{ group: ['zod/*'], message: PRIMITIVES_ZOD_MESSAGE }],
};

// ── A level record's parts are read through the contract reader ──
//
// eslint-rules/level-record-parts-through-reader.js (plan-review-on-the-shared-doer-reviewer-base
// 6.2) reports a read of a level record's part key — `documentConformance`, `obligationLedger`,
// `upstreamConformance`, `structuredVerdict`, `forWorkflow`, `delivered`, `obligations`, … (the
// rule's `PART_KEYS`; the keys a level record shares with other records are left out, and its
// `NOT_PART_KEYS` says why) — off a loosely typed value (`any`, `Record<string, unknown>`): a
// member access, a destructuring, `in`, `Object.hasOwn`, `Object.getOwnPropertyDescriptor`. A
// typed value (the reader's views, a payload's schema type) and a payload or submit by name are
// never reported. The reader is `readDoerDelivery` / `readReviewerVerdict`
// (packages/api-schemas/src/governance/delivery*.ts, outside the rule's scope); the writer,
// apps/api/src/change-requests/core/doer-reviewer/delivery.ts, is out of it too.
const LEVEL_RECORD_WRITER = 'apps/api/src/change-requests/core/doer-reviewer/delivery.ts';
// The reads that stay, each naming its file, the keys it reads and why (the rule refuses an entry
// without a reason, or naming a key it never reports).
const LEVEL_RECORD_PART_READS = [
  {
    files: [
      'apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts',
      'apps/api/src/models/core/domain/rates-refresh.ts',
    ],
    keys: ['completion'],
    reason:
      'These adapters read the external provider pricing field for output-token rates, not an activity output or a saved completion assessment. No delivery record is read here.',
  },
  {
    files: ['apps/api/src/change-requests/core/agent-interface/record-diagnostics.ts'],
    keys: ['delivered'],
    reason:
      'Reads the DocumentsDelivered snapshot on the attempt column, not a level output. Its delivered list is document ids and digests, not the delivery-layout part; the outputData itself is read through readDelivery.',
  },
  {
    files: ['apps/api/src/change-requests/core/deliverables/submission-file.ts'],
    keys: ['identity'],
    reason:
      "It tells a committed `result.json` that is a pasted record from a bare submission (2.5): an `identity` that is a record marks one even without the `side` the reader's `isDeliveryLayout` needs, and no reader answer says only whether the key holds a record (`readDelivery(…).identity` is always filled in). It reads a file's shape, never a record's part.",
  },
  {
    files: ['apps/api/src/change-requests/core/review-protocol/failed-list.ts'],
    keys: ['structuredVerdict'],
    reason:
      "`verdictPayloadsOf` reads the hosted verdict signal (`hoistedRouting`, contract-finalize.ts), the outputData a person's or a hosted session's verdict reaches the gate with: it carries the reviewer's payload under `structuredVerdict` and no `payload` (transport only, 2.2) and keeps the record's `identity`, so the reader reads it as a delivery-layout record holding no payload. The signal is no stored record; only where the reader finds no copy is the signal's key read.",
  },
];

// ── No level's activity type spelled in the review, developer, code-review and correction code ──
//
// eslint-rules/no-level-activity-literal.js (plan-review-on-the-shared-doer-reviewer-base 6.3)
// reports a string literal naming a declared level's doer or reviewer (`release_planner`,
// `plan_review_l2`, …; the list is eslint-rules/level-activity-names.json, which
// apps/api/test/unit/change-requests/level-activity-names.spec.ts holds equal to `LEVELS`). Those
// files read a name from the declaration, the registry or the run's frozen row. The final review
// (`activities/cr-reviewer/`) is review code too: it aggregates the developer's level (5.5) and
// reads its doers by their sides of the final gate.
const CHANGE_REQUESTS_CORE = 'apps/api/src/change-requests/core';
const LEVEL_NAME_FREE = [
  `${CHANGE_REQUESTS_CORE}/review-protocol/**/*.ts`,
  `${CHANGE_REQUESTS_CORE}/activities/developer/**/*.ts`,
  `${CHANGE_REQUESTS_CORE}/activities/code-review/**/*.ts`,
  `${CHANGE_REQUESTS_CORE}/activities/cr-reviewer/**/*.ts`,
  'apps/api/src/change-requests/infrastructure/temporal/workflows/state-design-correction.ts',
];
// Where the names are written, the only places they may be:
//   - the declarations: each level's `level.ts`, and code review's activity types (`definition.ts`);
//   - the one legacy-fallback module, `pipeline/legacy-row-declarations.ts`, which answers for a row
//     frozen before the rows carried their level's fields (5.2) by the names those rows were built
//     with. Outside the covered folders today; named so it stays exempt if they widen. Phases 3-5's
//     other legacy module in them, `code-review/legacy-requirement-specs.ts`, spells no name and is
//     covered;
//   - the `wf.patched` name sets (`workflows/shared-steps.ts` `PANEL_CAPABLE_BY_MARKER`): a frozen
//     copy per marker, never the live list. Outside the covered files.
const LEVEL_NAME_HOMES = [
  `${CHANGE_REQUESTS_CORE}/activities/*/level.ts`,
  `${CHANGE_REQUESTS_CORE}/activities/code-review/definition.ts`,
  `${CHANGE_REQUESTS_CORE}/pipeline/legacy-row-declarations.ts`,
];

// ── Each small helper has one copy, in its shared home (rogo/use-shared-primitives) ──
//
// eslint-rules/use-shared-primitives.js (_plans/one-citation-reader-and-shared-helpers.md, 8.1)
// reports, outside the homes, a function named like a shared helper (`clip`, `truncate`, `oneLine`,
// `collapse…`, `isRecord`, `sleep`, `slugify`, `messageOf`, `normalize…Path`, …), an inline
// `e instanceof Error ? e.message : String(e)`, a `createHash(…)` and a markdown heading regex.
// Out of its scope: the homes themselves; specs and test helpers (`*.spec.*` / `*.test.*`,
// `apps/*/test/**`, `packages/*/test/**`, `__fakes__/`, `__fixtures__/`), which pin or fake the
// copies on purpose; and the frozen surfaces (AGENTS.md, "Frozen surfaces"), whose copies are never
// migrated (the plan's 6.1 names them).
const SHARED_HOMES = [
  'packages/api-schemas/src/primitives/**',
  'apps/api/src/shared/core/domain/{content-digest,fs-paths,timeout,failure-evidence,slug}.ts',
  'apps/api/src/shared/core/domain/citation/**',
  'packages/api-schemas/src/shared/schema-issues.ts',
];
// The producers that answer "what now" on their own until a phase of _plans/next-actions.md
// switches them to the feature's offers (rogo/next-actions-through-the-feature). Phase 8 empties
// the list.
// Phase 8 emptied it (_plans/next-actions.md 8.2): no producer of actions is left outside the
// next-actions feature. A subject being switched lists its producers here, by file, with its phase.
const NEXT_ACTION_PRODUCERS = [];
// Who may name a change request's plan file (rogo/plan-file-named-by-its-owners,
// eslint-rules/plan-file-named-by-its-owners.js; `plan-phases-and-steps.md` invariant 1): the
// renderer and store that own the file, the ports and fakes around them, and the call sites that
// only name it. A new hit is either a legitimate addition here or a second, ad hoc reader of the
// file — the one thing the rule is for. Moved from plan-file-invariants.spec.ts's walk.
const PLAN_FILE_OWNERS = [
  'apps/api/src/run-insights/core/activity-replay/historical-image.ts',
  'apps/api/src/change-requests/core/deliverables/layout.ts',
  'apps/api/src/change-requests/core/seeds/quality.ts',
  'apps/api/src/change-requests/core/activities/release-plan/renderers.ts',
  'apps/api/src/change-requests/core/activities/release-plan/tools.ts',
  'apps/api/src/change-requests/core/ports/PlanFileStore.port.ts',
  'apps/api/src/shared/core/ports/__fakes__/FakeContextGatherer.ts',
  'apps/api/src/shared/core/ports/__fakes__/FakePlanFileStore.ts',
  'apps/api/src/change-requests/core/domain/snapshot.ts',
  'apps/api/src/agent-execution/core/domain/slash-commands.ts',
  'apps/api/src/change-requests/core/domain/workflow.ts',
  'apps/api/src/agent-execution/core/domain/agent.ts',
  'apps/api/src/change-requests/infrastructure/temporal/activities/transition-phase-state.ts',
  'apps/api/src/change-requests/infrastructure/temporal/activities/synthesize-phases.ts',
  'apps/api/src/change-requests/infrastructure/agents/execution/output-parsers.ts',
  'apps/api/src/change-requests/infrastructure/agents/execution/context-gatherer.ts',
  'apps/api/src/change-requests/infrastructure/data/prisma/PrismaArtifactPersister.ts',
  // one-cr-store 9.2 — the plan through the CR store, the one reader and writer of the file.
  'apps/api/src/change-requests/core/deliverables/plan-file-store.ts',
  'apps/api/src/change-requests/infrastructure/data/prisma/PrismaCrSnapshotService.ts',
  'apps/web/src/change-requests/components/cr-detail/planning/ReleasePlanPanel.tsx',
  'apps/web/src/change-requests/lib/snapshotTypes/change-request.ts',
  // Phase 3 — the developer's step protocol. The tool reads and updates the
  // file, the gate reads its step list, and the contract plumbing names it
  // in the comments that explain where `planPhaseId` comes from.
  'apps/api/src/change-requests/core/activities/developer/tools.ts',
  'apps/api/src/change-requests/core/activities/developer/gate.ts',
  'apps/api/src/change-requests/core/structured-contract/contract.ts',
  'apps/api/src/change-requests/core/structured-contract/engine.ts',
  'apps/api/src/change-requests/infrastructure/agents/execution/contract-run.ts',
  // one-cr-store 9.2 — the subscription stub reads the worktree's file as an agent does: the
  // store's export, parsed by the store's own `parsePlanFile`.
  'apps/api/src/models/infrastructure/agents/subscriptions/StubSubscriptionRunners.ts',
  // one-cr-store 9.1 — the exporter's port names the CR folder's files it writes from the store.
  'apps/api/src/change-requests/core/ports/CrFolderExport.port.ts',
  // Phase 4 — the checklist's own rows are the plan's steps.
  'apps/web/src/change-requests/features/plan-progress/types.ts',
  // pipeline-efficiency #3 — the phase planner renders the phase's slice of
  // the file. The handler reads it through `IPlanFileStore`; the renderer is
  // a pure function of the parsed `PlanFile` and names the file as source.
  'apps/api/src/change-requests/infrastructure/agents/system/phase-plan.ts',
  'apps/api/src/change-requests/core/activities/phase-planner/render.ts',
  // gate-cycle-history Phase 4 — the plan gate's "Now" block names the
  // planner's document to diff it by PATH (changed / unchanged since the
  // previous round). It never reads the file's content.
  'apps/api/src/change-requests/core/gate-history/docs-now.ts',
  // pipeline-efficiency #10 — the phase gate's "Now" block leaves plan.yaml
  // out of "pipeline records edited by an agent": Rogo's `report_step`
  // handler writes it. It compares the PATH; it never reads the file.
  'apps/api/src/change-requests/core/gate-history/now.ts',
];

const TESTS_AND_HELPERS = [
  '**/*.{spec,test}.{js,jsx,ts,tsx,mjs,cjs}',
  'apps/*/test/**',
  'packages/*/test/**',
  '**/__fakes__/**',
  '**/__fixtures__/**',
];
// The copies that stay: the plan's documented exceptions the rule would report, each naming its
// file, what it keeps and why (the rule refuses an entry without a reason). Documented exceptions
// the rule does not name need no entry: prose-cut.ts `cutProse` / `cutJoined` (the committed
// plan.yaml summary's bytes), agent-trace-redaction.ts `boundBytes` (counts bytes), GitBaseMoves.ts
// `within` (never rejects), transcript-files.ts `claudeProjectSlug` (mirrors Claude Code),
// audit-events' `capText` / `capList`, the canonical-JSON copies (content-digest.ts's header), and
// the `instanceof Error` reads whose fallback is not `String(e)` (scripts/move-files.ts,
// register-repo.ts, provider-check.ts; web InputsCheck.tsx, RedoDialog.tsx,
// ClientHealthReporter.tsx).
const SHARED_PRIMITIVE_EXCEPTIONS = [
  {
    files: ['apps/api/src/change-requests/infrastructure/git/browser-report-parser.ts'],
    keep: ['inlineErrorMessage'],
    reason:
      "Its source is `.toString()`-ed and eval'd in a worker, so it can import nothing (6.1).",
  },
  {
    files: ['apps/api/src/change-requests/infrastructure/seeds/SourceFingerprints.ts'],
    keep: ['createHash'],
    reason:
      '`hashPaths` feeds one running sha256 each file as it is read; `sha256` takes one whole input, and the tree is not gathered into memory to make one (6.3).',
  },
  {
    files: ['apps/api/src/change-requests/core/cr-intake/to-intake-result.ts'],
    keep: ['clip'],
    reason:
      'It writes the stored decision fields (`decision`, `chosen`, `reason`, `derivedFrom`), whose bytes stay: it differs from `truncate` at `max <= 0` and at a surrogate pair (5.1).',
  },
  {
    files: ['apps/api/scripts/grafana-role.ts'],
    keep: ['createHash'],
    reason:
      "SCRAM's StoredKey is the raw sha256 digest of the client key, fed to HMAC as bytes, not a hex digest.",
  },
  {
    files: ['apps/api/src/shared/core/domain/secrets.ts'],
    keep: ['createHash'],
    reason: "`SecretBox`'s key is the raw 32-byte digest, not a hex digest (6.3).",
  },
  {
    files: [
      'apps/api/src/platform/features/mcp/editor/token.ts',
      'apps/api/src/platform/features/mcp/editor/file-store.ts',
    ],
    keep: ['createHash'],
    reason:
      'The editor bridge imports only its own folder, `@rogo/api-schemas`, the MCP SDK and node built-ins (.dependency-cruiser.cjs, `editor-bridge-is-a-client`), so not content-digest.ts (6.3).',
  },
  {
    files: ['apps/api/src/shared/core/domain/name-based-uuid.ts'],
    keep: ['createHash'],
    reason:
      "sha1, not sha256: the one deterministic name-based UUID (6.6), whose ids are stored, so its bytes don't change.",
  },
  {
    files: ['apps/api/src/change-requests/infrastructure/agents/execution/prompt-resolver.ts'],
    keep: ['createHash'],
    reason: "sha1, not sha256: `gitBlobSha` is git's blob id (6.3).",
  },
  {
    files: ['apps/api/src/change-requests/core/pipeline/in-flight/projected-designs.ts'],
    keep: ['createHash'],
    reason:
      'md5, not sha256: `archiveEvidenceId` is the legacy evidence id, which is stored (6.3).',
  },
  {
    files: [
      'apps/api/src/change-requests/infrastructure/data/prisma/PrismaChangeRequestService.ts',
    ],
    keep: ['slugify'],
    reason:
      "Not `slug`, on purpose: it cuts at 64 after dropping the trailing dash and falls back to `cr`, and the CR's slug names its branch, worktree and docs folder, so its bytes are stored (6.6).",
  },
  {
    files: ['apps/api/src/change-requests/core/structured-contract/obligations.ts'],
    keep: ['isObject'],
    reason:
      "A type guard over a gate context that admits arrays, which `isRecord` refuses; its callers rely on that (6.2's kept isRecord-likes).",
  },
  {
    files: ['apps/api/src/change-requests/core/decide/act/bounded.ts'],
    keep: ['bounded'],
    reason:
      'An adapter on `withTimeout`, not a copy: it throws `ActTimeout`, which act/still-open.ts tells apart from other failures, and logs a late rejection (6.6).',
  },
  {
    files: ['apps/api/src/change-requests/core/structured-contract/completion/verifier.ts'],
    keep: ['bounded'],
    reason:
      'An adapter on `withTimeout`, not a copy: it aborts the check before it resolves "unavailable", and takes a null bound (6.6).',
  },
  {
    files: ['apps/api/src/change-requests/core/cleanup/verification-attempt.ts'],
    keep: ['bounded'],
    reason:
      "An adapter on `withTimeout`, not a copy: a lookup's fixed 10 s bound with its own error (6.6).",
  },
  {
    files: ['apps/api/src/change-requests/infrastructure/docker/DockerVerificationRunLease.ts'],
    keep: ['errorText'],
    reason:
      "Framing on `errorMessage`, not a copy: it puts the docker CLI's stderr in front of the message (6.1's framed copies).",
  },
  {
    files: ['apps/web/src/change-requests/features/cr-intake/IntakeWorkspace.tsx'],
    keep: ['messageOf'],
    reason:
      "Framing on `errorMessage`, not a copy: an intake refusal code reads as its own sentence (6.1's web notices).",
  },
  {
    files: ['apps/web/src/change-requests/features/cr-intake/NewRequest.tsx'],
    keep: ['messageOf'],
    reason:
      "Framing on `errorMessage`, not a copy: a problem+json body's messages are joined (6.1's web notices).",
  },
];

export default [
  // `harness-runtimes/*` are their own pnpm workspaces with their own toolchain: the
  // DeepSeek Harness bundle (`packages/dsh-rogo`, strict `tsc` + `node:test`)
  // and the profiles it installs into. The type-aware rules below are bound to
  // the api/web TypeScript projects, which that tree is not part of. Biome
  // still formats it.
  // `harness-runtimes/` holds vendored harness runtimes with their own conventions. `.deploy/` is
  // the box's PRODUCTION state on a machine that runs prod and dev off one clone
  // (_plans/dev-stack-on-ml01.md) — nothing in it is this repo's source, and
  // linting a copy of the harness there cost a whole gate run.
  // `_rogo/**`: what Rogo commits into a repo it governs — this one included — is never
  // this repo's code to lint (`pnpm code-map:lint` checks it).
  // `_plans/**`: gitignored plans and the throwaway research scripts beside them — no type info,
  // and a typed rule crashes on them.
  {
    ignores: [
      'harness-runtimes/**',
      '.deploy/**',
      '.claude/worktrees/**',
      '_rogo/**',
      '_plans/**',
      '_wip/**',
    ],
  },

  ...base,

  // Preserve an existing `files` on a config block (so a layered rule can
  // scope itself to a sub-tree); otherwise restrict to the node app surface.
  ...nodeExtras.map((cfg) =>
    cfg.files
      ? cfg
      : {
          ...cfg,
          files: ['apps/api/**/*.{js,jsx,ts,tsx,mjs,cjs}', 'scripts/**/*.{js,ts,mjs}'],
        },
  ),

  ...nextjsExtras.map((cfg) =>
    cfg.files
      ? cfg
      : {
          ...cfg,
          files: ['apps/web/**/*.{js,jsx,ts,tsx,mjs,cjs}'],
        },
  ),

  {
    files: ['apps/web/**/*.{js,jsx,ts,tsx,mjs,cjs}'],
    rules: {
      'no-restricted-syntax': ['error', ...noNextPublicEnv],
    },
  },

  // ── A server file takes only components and types from a client module ──
  //
  // `rogo/no-client-call-in-server` (eslint-rules/no-client-call-in-server.js; conversation-windows
  // 1.2): under `apps/web/app/` without `'use client'`, or in a file importing `server-only`, any
  // other export of a `'use client'` module is a client reference, and calling it throws in the
  // Server Components render. Specs render on the client and are out of it.
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    ignores: ['apps/web/**/*.spec.{ts,tsx}', 'apps/web/test/**'],
    plugins: { rogo },
    rules: {
      'rogo/no-client-call-in-server': 'error',
    },
  },

  // ── Design system: form controls come from shared/components/ui, not raw HTML ──
  //
  // The colour gate (scripts/lint-style.sh) already stops hardcoded colours,
  // but nothing stopped a screen hand-rolling its own <input>/<label>. It
  // happened everywhere: 27 improvised labels, each a different size and
  // weight, so forms looked unrelated even with identical tokens. Colour is
  // only one axis of consistency.
  //
  // `<input>` is exempt when it is not a visible field — a hidden field, or a
  // radio/checkbox/file input deliberately `sr-only` behind its own styled
  // label. `<label>` stays available because wrapping a control is a valid
  // association the `Label` primitive does not cover.
  {
    files: ['apps/web/app/**/*.tsx', 'apps/web/src/**/*.tsx'],
    ignores: ['apps/web/src/shared/components/ui/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'JSXOpeningElement[name.name="select"]',
          message: 'Use <Select> from @/shared/components/ui/select, not a raw <select>.',
        },
        {
          selector: 'JSXOpeningElement[name.name="textarea"]',
          message: 'Use <Textarea> from @/shared/components/ui/textarea, not a raw <textarea>.',
        },
        {
          selector:
            'JSXOpeningElement[name.name="input"]:not(:has(JSXAttribute[name.name="type"][value.value=/^(hidden|radio|checkbox|file)$/])):not(:has(JSXAttribute[name.name="className"][value.value=/sr-only/]))',
          message: 'Use <Input> from @/shared/components/ui/input, not a raw <input>.',
        },
        {
          selector: 'JSXOpeningElement[name.name="button"]',
          message:
            'Use <Button> from @/shared/components/ui/button, not a raw <button>. Chrome-less cases are variants: `ghost` + `className="h-auto p-0"` for a text button, `link` for an inline link.',
        },
        {
          selector: 'JSXOpeningElement[name.name="details"]',
          message: 'Use <Disclosure> from @/shared/components/ui/disclosure, not a raw <details>.',
        },
        {
          selector: 'JSXOpeningElement[name.name="dialog"]',
          message: 'Use <Dialog> from @/shared/components/ui/dialog, not a raw <dialog>.',
        },
        {
          selector: 'JSXOpeningElement[name.name="summary"]',
          message: 'Use <Disclosure> from @/shared/components/ui/disclosure, not a raw <summary>.',
        },
        ...noNextPublicEnv,
      ],
    },
  },

  // ── Who is calling is read once, into `req.actor` ──
  //
  // `platform/features/middleware/actor.ts` turns what auth verified (the Auth0 token's `payload.sub`, or the dev
  // bypass's and the test middleware's `auth.sub`) into `req.actor`, and every route reads that
  // (_plans/initiatives-and-epics/detailed-design-stage4.md, decision 16). A route that read
  // `req.auth.sub` got null in prod, where the Auth0 middleware never sets it.
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/platform/features/middleware/actor.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        REQ_AUTH_SELECTOR,
        ...noStringifiedLoggedError,
        LOGGED_CR_ID,
        ...noBaseLogger,
      ],
    },
  },
  // actor.ts may read `req.auth` (it is the one that does), but logs like everything else.
  {
    files: ['apps/api/src/platform/features/middleware/actor.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...noStringifiedLoggedError, LOGGED_CR_ID, ...noBaseLogger],
    },
  },
  // logger.ts builds the base pino instance; tests under src are out of the logging lint's scope.
  {
    files: ['apps/api/src/logger.ts', ...API_TESTS],
    rules: {
      'no-restricted-syntax': [
        'error',
        REQ_AUTH_SELECTOR,
        ...noStringifiedLoggedError,
        LOGGED_CR_ID,
      ],
    },
  },
  // No `console` in api runtime code (see "Every api log line goes through getLogger()" above).
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/logger.ts', 'apps/api/src/env.ts', ...API_TESTS],
    rules: {
      'no-console': 'error',
    },
  },
  // ── A catch is never silent (rogo/no-silent-catch, eslint-rules/no-silent-catch.js) ──
  //
  // Api runtime code: a catch clause, `.catch` handler or `.then` rejection handler logs, rethrows,
  // carries the error on or calls `absentOn` (run-logging 18.1). Tests and the frozen surfaces are
  // out of scope.
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: [...API_TESTS, 'apps/api/src/**/__fakes__/**', ...FROZEN_API],
    plugins: { rogo },
    rules: {
      'rogo/no-silent-catch': 'error',
    },
  },
  // Workflow code: the same shapes, but the fix is a Temporal description, not `err` (see above).
  {
    files: ['apps/api/src/**/temporal/workflows/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        REQ_AUTH_SELECTOR,
        ...noStringifiedWorkflowLoggedError,
        LOGGED_CR_ID,
        ...noBaseLogger,
      ],
    },
  },
  // Frozen surfaces (AGENTS.md, "Frozen surfaces") receive no new work: they keep the `req.auth`
  // selector but not the logged-error one.
  {
    files: FROZEN_API,
    rules: {
      'no-restricted-syntax': ['error', REQ_AUTH_SELECTOR, ...noBaseLogger],
    },
  },

  // `@rogo/api-schemas/primitives` never loads zod (see above): every file, specs included…
  {
    files: [PRIMITIVES],
    rules: {
      'no-restricted-imports': ['error', primitivesNoZod],
    },
  },
  // …and its modules import nothing outside their folder.
  {
    files: [PRIMITIVES],
    ignores: ['packages/api-schemas/src/primitives/**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...primitivesNoZod.paths,
            { name: '@rogo/api-schemas', message: PRIMITIVES_INSIDE_MESSAGE },
          ],
          patterns: [
            ...primitivesNoZod.patterns,
            { group: ['@rogo/api-schemas/*'], message: PRIMITIVES_INSIDE_MESSAGE },
            { regex: String.raw`^\.\./`, message: PRIMITIVES_INSIDE_MESSAGE },
          ],
        },
      ],
    },
  },

  // An obligation's digest is computed in one place, the ledger module: a reviewer compares saved
  // digests with saved digests and never rebuilds one (plan-review-on-the-shared-doer-reviewer-base
  // 6.1 — CR-16 parked because plan review rebuilt a digest without its `stage`). The prompt
  // renderer still builds the doer's list through `obligationLedgerFor`, which is not restricted.
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/governance/core/obligation-ledger/**', ...TESTS_AND_HELPERS],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/obligation-ledger/extract', '**/obligation-ledger/extract.js'],
              importNames: ['obligationDigest'],
              message:
                'An obligation digest is computed only in governance/core/obligation-ledger/: compare the saved digests (plan-review-on-the-shared-doer-reviewer-base 6.1).',
            },
          ],
        },
      ],
    },
  },

  // A level record's parts through the contract reader (rogo/level-record-parts-through-reader,
  // see above): the api's source (the run audit included) and the web, TypeScript only (the rule
  // reads types), but the writer, the specs and test helpers, and the frozen surfaces.
  {
    files: ['apps/api/src/**/*.ts', 'apps/web/**/*.{ts,tsx}'],
    ignores: [LEVEL_RECORD_WRITER, ...TESTS_AND_HELPERS, ...FROZEN_API],
    plugins: { rogo },
    rules: {
      'rogo/level-record-parts-through-reader': ['error', { allow: LEVEL_RECORD_PART_READS }],
    },
  },

  // Only semantic completion boundaries: history views and independent domain checks retain
  // their own queries. Compatibility is one named function, never an entire consumer file.
  {
    files: [
      'apps/api/src/change-requests/core/doer-reviewer/completion*.ts',
      'apps/api/src/change-requests/core/completion/**/*.ts',
      'apps/api/src/change-requests/core/structured-contract/completion/**/*.ts',
      'apps/api/src/change-requests/core/verification/**/*.ts',
      'apps/api/src/change-requests/core/activities/*/completion.ts',
      'apps/api/src/change-requests/core/activities/phase-completion-facts.ts',
      'apps/api/src/change-requests/core/activities/requirement-specs-facts.ts',
      'apps/api/src/change-requests/core/review-protocol/aggregate-review.ts',
      'apps/api/src/change-requests/infrastructure/agents/system/{verify,close-phase}.ts',
      'packages/api-schemas/src/governance/completion-projection.ts',
      'apps/web/src/change-requests/components/cr-detail/SavedCompletionPanel.tsx',
    ],
    plugins: { rogo },
    rules: {
      'rogo/completion-through-policy': [
        'error',
        {
          legacy: [
            {
              file: 'apps/api/src/change-requests/core/activities/requirement-specs-facts.ts',
              function: 'legacyDeliveryOf',
              reason:
                'Definitions before exact upstream dispatch retain their handed/history inputs.',
            },
            {
              file: 'apps/api/src/change-requests/core/activities/requirement-specs-facts.ts',
              function: 'legacyManifestOutputs',
              reason: 'Older work-level dispatches have no acceptedPhases companion.',
            },
            {
              file: 'apps/api/src/change-requests/infrastructure/agents/system/verify.ts',
              function: 'legacySpecManifest',
              reason:
                'Definitions recorded before completion-input dispatch retain export/history reads.',
            },
            {
              file: 'apps/api/src/change-requests/infrastructure/agents/system/close-phase.ts',
              function: 'legacyFinalStepsSource',
              reason:
                'Definitions before completion inputs retain their historical phase selection.',
            },
          ],
        },
      ],
    },
  },

  // What can be done with a thing that waits, only through the next-actions feature
  // (rogo/next-actions-through-the-feature, eslint-rules/next-actions-through-the-feature.js;
  // _plans/next-actions.md 1.6). Not the feature's own folders, nor the workflow and its state
  // machine, whose `allowedInputs` ARE the park's answer the subject reads (core/state/, the
  // workflows), nor specs and helpers. Today's producers stay listed by file with the phase that
  // switches them to offers: `--max-warnings 0` makes a warning red, so this list is the plan's
  // "warn" stage. Phase 8 emptied it.
  {
    files: ['apps/api/src/**/*.ts', 'apps/web/**/*.{ts,tsx}'],
    ignores: [
      'apps/api/src/shared/core/next-actions/**',
      'apps/api/src/*/core/next-actions/**',
      'apps/api/src/*/features/next-actions/**',
      'apps/api/src/change-requests/core/state/**',
      'apps/api/src/change-requests/infrastructure/temporal/**',
      'apps/web/src/shared/components/ui/offered-actions*.tsx',
      ...TESTS_AND_HELPERS,
      ...FROZEN_API,
    ],
    plugins: { rogo },
    rules: { 'rogo/next-actions-through-the-feature': ['error', { allow: NEXT_ACTION_PRODUCERS }] },
  },

  // CR facts only through the CR store (rogo/cr-facts-through-the-store,
  // eslint-rules/cr-facts-through-the-store.js; _plans/one-cr-store.md 3.5, 10.1): the api's source
  // but the store's adapter — every `PrismaCrStore*.ts` beside `PrismaCrStore.ts` — the specs and
  // test helpers. No allow-list: every CR fact has moved in, and the rule takes none.
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: [
      'apps/api/src/change-requests/infrastructure/data/prisma/PrismaCrStore*.ts',
      ...TESTS_AND_HELPERS,
    ],
    plugins: { rogo },
    rules: { 'rogo/cr-facts-through-the-store': ['error', crFacts] },
  },

  // The plan file named only by its owners (rogo/plan-file-named-by-its-owners, PLAN_FILE_OWNERS
  // above): the api's and the web's production source, fakes included; specs and test helpers may
  // name it freely.
  {
    files: ['apps/api/src/**/*.ts', 'apps/web/src/**/*.{ts,tsx}'],
    ignores: ['**/*.{spec,test}.{ts,tsx}'],
    plugins: { rogo },
    rules: { 'rogo/plan-file-named-by-its-owners': ['error', { allow: PLAN_FILE_OWNERS }] },
  },

  // No level's activity type spelled (rogo/no-level-activity-literal, see above): the review
  // protocol, the developer's and code review's activities and the workflow's design correction,
  // but the declarations, the legacy-fallback module, the specs and test helpers.
  {
    files: LEVEL_NAME_FREE,
    ignores: [...LEVEL_NAME_HOMES, ...TESTS_AND_HELPERS],
    plugins: { rogo },
    rules: {
      'rogo/no-level-activity-literal': ['error', { names: levelActivityNames }],
    },
  },

  // One copy of each shared helper (rogo/use-shared-primitives, see above): every app and package
  // file but the homes, the specs and test helpers, and the frozen surfaces.
  {
    files: ['apps/**/*.{js,jsx,ts,tsx,mjs,cjs}', 'packages/**/*.{js,jsx,ts,tsx,mjs,cjs}'],
    ignores: [...SHARED_HOMES, ...TESTS_AND_HELPERS, ...FROZEN_API],
    plugins: { rogo },
    rules: {
      'rogo/use-shared-primitives': ['error', { allow: SHARED_PRIMITIVE_EXCEPTIONS }],
    },
  },

  // Host-run CLI scripts in the web package (e.g. the C2 replay tool) — exiting
  // the process is the correct CLI behaviour, same as the api/root scripts the
  // node config already exempts.
  {
    files: ['apps/web/scripts/**/*.ts'],
    rules: {
      'n/no-process-exit': 'off',
      'unicorn/no-process-exit': 'off',
    },
  },
  // Port-contract runners (architecture-review Phase 8): the spec file only
  // binds an adapter to `describePortContract`; the cases live in
  // test/port-contracts/<Port>.contract.ts. Sonar's file-level "no tests"
  // check cannot see through the call.
  // ESLint's RuleTester declares a rule's tests itself (eslint-rules/*.test.js hand it node:test's
  // describe/it), so the same file-level check cannot see them.
  {
    files: [
      'apps/api/test/port-contracts/**/*.spec.ts',
      'apps/api/test/integration/git-files-at-revision.process.spec.ts',
      'apps/api/test/e2e/**/*.contract.e2e.spec.ts',
      'eslint-rules/**/*.test.js',
    ],
    rules: {
      'sonarjs/no-empty-test-file': 'off',
    },
  },
  {
    files: ['apps/api/src/**/*.ts', 'apps/api/scripts/**/*.ts'],
    ignores: TESTS_AND_HELPERS,
    plugins: { rogo },
    rules: {
      'rogo/database-through-runtime': 'error',
      'rogo/git-through-execution': 'error',
      'rogo/ask-through-policy': 'error',
      'rogo/sweeps-through-runner': 'error',
      'rogo/no-ambient-access': 'error',
    },
  },
  {
    files: [
      'apps/api/scripts/activity-bench/bank.ts',
      'apps/api/src/platform/features/mcp/editor/files/*.ts',
      'apps/api/test/integration/request-files.int.spec.ts',
      'apps/api/test/unit/platform/editor-local-files.spec.ts',
      'apps/api/src/shared/infrastructure/git/{workspace,workspace-lfs}.ts',
      'apps/api/test/integration/activity-replay-*.process.spec.ts',
      'apps/api/test/integration/repository-question-checkouts.process.spec.ts',
    ],
    rules: { 'security/detect-non-literal-fs-filename': 'off' },
  },
];
