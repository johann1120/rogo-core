// Dependency rules — run via `pnpm depcruise` (part of `pnpm check`).
// Complements biome (`noImportCycles`, same-package) and knip (dead files/deps):
// this enforces cross-file structure rules the others don't.
//
// Layout (_plans/domain-refactor): apps/{api,web}/src/<domain>/<ring>/... — one folder per
// domain, the onion (core, infrastructure, features) inside it. API / WEB name a domain folder;
// only the composition roots still sit at the top: apps/api/src/{index,env,server,worker,logger,
// tracing,version}.ts, features/index.ts (the router mount) and infrastructure/wiring.ts (the
// composition root), each named by its own path where a rule means it.
const DOMAINS =
  'product|run-insights|models|organization|dispatch|work-tracking|platform|change-requests|governance|agent-execution|shared';
// platform/features/{middleware,health,mcp}/ and platform/infrastructure/otel/ are in no ring
// (the api's plumbing, not a feature or an adapter): ring selectors skip them.
const API = `^apps/api/src/(?!platform/(?:features/(?:middleware|health|mcp)|infrastructure/otel)/)(?:${DOMAINS})/`;
const WEB = `^apps/web/src/(?:${DOMAINS})/`;
const MIDDLEWARE = '^apps/api/src/platform/features/middleware/';
// What a target repo authors to govern Rogo: governance/core/<x>/.
const GOVERNANCE = '^apps/api/src/governance/core/';
// The Dispatcher's own folders: dispatch/core/ and dispatch/features/, less the Dashboard
// (in-flight/), capabilities/ and the five published ports that share the domain with it.
// Its store adapter is dispatch/infrastructure/data/prisma/, less capabilities/.
const DISPATCH = String.raw`^apps/api/src/dispatch/(?:core|features)/(?!(?:in-flight|capabilities)/|ports/(?:AttentionOffers|CapabilityMap|DispatcherControl|StartAdmission|WorkInFlight|InFlightItems|RequestProgress|WorkSignal|OverlapSources|OwnerHolds)\.port\.ts$)`;
const DISPATCH_STORE = '^apps/api/src/dispatch/infrastructure/data/prisma/(?!capabilities/)';
// Every layer folder of the infrastructure ring, and models/infrastructure/, whose own files sit
// directly in it (the models layer).
const INFRA_LAYERS = [`${API}infrastructure/[^/]+/`, '^apps/api/src/models/infrastructure/[^/]+$'];
// A published port (a getter at runtime): <domain>/core/ports/<x>.port.ts. The Dispatcher's own
// store port, dispatch/core/ports/DispatchStore.port.ts, is not one.
const PORT_GETTER = String.raw`^apps/api/src/(?!dispatch/core/ports/DispatchStore\.port\.ts$)(?:${DOMAINS})/core/ports/[^/]+\.port\.ts$`;
// The two composition roots outside every domain, in the rings they belong to: the router mount
// (a features file) and the composition root (an infrastructure file).
const ROUTER_MOUNT = String.raw`^apps/api/src/features/index\.ts$`;
const COMPOSITION_ROOT = String.raw`^apps/api/src/infrastructure/(wiring|editor-tools)\.ts$`;
// The run's frame (run-logging 0.3, apps/api/src/run-context.ts): every timer and entry point opens
// one, so a fenced folder may import it.
const RUN_CONTEXT = String.raw`^apps/api/src/run-context\.ts$`;
// The change request agent interface (_plans/change-request-agent-interface.md): MCP tools that call
// the services the CR routes call. It reaches the Dashboard, the Dispatcher and the run audit through
// the named services only (rule agent-interface-reaches-named-services).
const AGENT_INTERFACE = '^apps/api/src/change-requests/features/agent-interface/';
// The work tracking domain (_plans/work-tracking-agent-interface.md, 1.1): the work items line, its
// attachments, its target chat and its agent interface, fenced as one.
const WORK_TRACKING = '^apps/api/src/work-tracking/';
// Its MCP tools (2.5): thin calls to the services the work-item routes call.
const WORK_AGENT_INTERFACE = '^apps/api/src/work-tracking/features/agent-interface/';
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'product-not-imported',
      comment:
        'Product owns its content; callers use published ports, the composition root or router mount.',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: ['^apps/api/src/product/', COMPOSITION_ROOT, ROUTER_MOUNT],
      },
      to: { path: '^apps/api/src/product/', pathNot: ['^apps/api/src/product/core/ports/'] },
    },
    {
      name: 'product-imports-only-its-ports',
      comment: 'Product reaches other domains through the published contracts only.',
      severity: 'error',
      from: { path: '^apps/api/src/product/' },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          '^apps/api/src/product/',
          '^apps/api/src/shared/core/',
          String.raw`^apps/api/src/organization/core/ports/(OrgDirectory|OrgWrites|SiteCallers)\.port\.ts$`,
          String.raw`^apps/api/src/work-tracking/core/ports/(WorkItemReader|WorkItemCreator|WorkItemsInFlight|WorkItemFiles|Attachments|AttachmentAccess|AttachmentContent|AttachmentOwners|RepositoryFunctionalAreas|WorkItemOrders|WorkItemEdits|RequestCancellation|FunctionalAreaSuggestions|WorkItemWaits|RequestReads|RecordedAuthors|RequestWrites|ForwardedQuestions|WorkStatus|WorkItemProposals)\.port\.ts$`,
          String.raw`^apps/api/src/dispatch/core/ports/(InFlightItems|RequestProgress|OwnerHolds)\.port\.ts$`,
          String.raw`^apps/api/src/change-requests/core/ports/(IntakeActions|BaseMoves|RequestFiles)\.port\.ts$`,
          String.raw`^apps/api/src/models/core/ports/RepositoryQuestions\.port\.ts$`,
          // The plan fit judge's adapter asks through Ask: there is no single Ask port (as dispatch).
          String.raw`^apps/api/src/models/core/ask/(ask|types)\.ts$`,
          String.raw`^apps/api/src/governance/core/ports/FunctionalAreaPublication\.port\.ts$`,
          String.raw`^apps/api/src/platform/core/ports/(Settings|SettingOverrides)\.port\.ts$`,
          String.raw`^apps/api/src/platform/core/settings/errors\.ts$`,
          String.raw`^apps/api/src/platform/core/domain/settings/(product-subjects|resolve|setting)\.ts$`,
          '^apps/api/src/agent-execution/core/assist/',
          String.raw`^apps/api/src/agent-execution/core/ports/session-tools\.ts$`,
          '^apps/api/src/platform/core/agent-toolsets/',
          String.raw`^apps/api/src/platform/core/agent-approvals/executors\.ts$`,
          String.raw`^apps/api/src/platform/features/mcp/(catalog-tool|stateless-server)\.ts$`,
          String.raw`^apps/api/src/platform/core/ports/PersonPreferences\.port\.ts$`,
          '^apps/api/src/platform/features/middleware/',
          String.raw`^apps/api/src/platform/features/agent-interface/act-tool\.ts$`,
          '^apps/api/src/shared/features/_shared/',
          String.raw`^apps/api/src/logger\.ts$`,
          RUN_CONTEXT,
        ],
      },
    },

    {
      name: 'no-circular',
      comment: 'Circular imports — refactor to break the cycle.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'not-to-unresolvable',
      comment: 'Import target does not resolve — broken path or missing dep.',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'prod-not-to-dev-dep',
      comment: 'Production source must not import devDependencies — it breaks the built artifact.',
      severity: 'error',
      from: {
        path: '^(apps|packages)/[^/]+/src',
        pathNot: [String.raw`\.spec\.tsx?$`, '__fakes__'],
      },
      to: {
        dependencyTypes: ['npm-dev'],
        // type-only imports are erased at build time
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'prod-not-to-test',
      comment: 'Production source must not import test code or fakes.',
      severity: 'error',
      from: {
        path: '^(apps|packages)/[^/]+/src',
        pathNot: [String.raw`\.spec\.tsx?$`, '__fakes__'],
      },
      to: { path: ['/test/', '__fakes__', String.raw`\.spec\.ts$`] },
    },
    {
      name: 'core-not-to-infra',
      comment:
        'apps/api/src/core is the domain: it must not depend on Prisma, infrastructure/ or features/ (dependencies are passed in through ports). Fakes under __fakes__ are exempt, like the other rules.',
      severity: 'error',
      from: { path: `${API}core/`, pathNot: ['__fakes__'] },
      to: {
        path: [
          `${API}infrastructure/`,
          `${API}features/`,
          COMPOSITION_ROOT,
          ROUTER_MOUNT,
          'node_modules/@prisma/client',
          String.raw`node_modules/\.prisma/`,
        ],
      },
    },
    {
      name: 'obligation-ledger-imports-only-governance',
      comment:
        "The obligation ledger (design-review-convergence 7.0) is governance's: it extracts a target repo's _rogo/ documents into obligations, builds the list a step owes and judges the answers. The contracts adapt to it (change-requests/core/structured-contract/obligations.ts declares the capabilities and imports the rules), never the other way: the ledger imports only governance's own core, the shared core domain and the wire schemas.",
      severity: 'error',
      from: { path: `${GOVERNANCE}obligation-ledger/`, pathNot: ['__fakes__'] },
      to: {
        path: `^apps/api/src/`,
        pathNot: [`${GOVERNANCE}`, '^apps/api/src/shared/core/domain/'],
      },
    },
    {
      name: 'review-deliveries-thread-free',
      comment:
        "The gate's delivery and round reader (change-requests/core/review-protocol/deliveries.ts, obligation-list-review 3.7) outlived the review threads (5.4) and stays beneath its readers: nothing it reaches, type-only imports included, may be the cycle brief or the run history built over it.",
      severity: 'error',
      from: {
        path: String.raw`^apps/api/src/change-requests/core/review-protocol/deliveries\.ts$`,
      },
      to: {
        path: String.raw`^apps/api/src/change-requests/core/review-protocol/(?:cycle-brief|history)\.ts$`,
        reachable: true,
      },
    },
    {
      name: 'doer-reviewer-framework-imports-no-activity',
      comment:
        'The doer/reviewer framework (design-levels-adoption 1.1, principle 5 and 6 D) — change-requests/core/doer-reviewer/ (levels, checks, gate steps, the registry factory), review-protocol/ and structured-contract/ — branches on no activity type and depends on its ports only (DoerAdapter, ReviewerAdapter, Check): it imports no activity (core/activities/) and no registry file (core/levels/), which are what plug INTO it. A level is added by its declaration, its adapters and its checks, and one entry in core/levels/.',
      severity: 'error',
      from: {
        path: '^apps/api/src/change-requests/core/(?:doer-reviewer|review-protocol|structured-contract)/',
        pathNot: ['__fakes__'],
      },
      to: { path: '^apps/api/src/change-requests/core/(?:activities|levels)/' },
    },
    {
      name: 'bench-core-imports-no-adapter',
      comment:
        "The bench framework (_plans/post-deploy-bench.md, Design: D of SOLID) — run-insights/core/bench/ — depends on its ports, never on what implements them: it imports its own folder, the timing report's types (change-requests/core/timing/, which its measurers read as input) and the shared core domain, and nothing else in the api — no adapter (infrastructure/, features/), no activity, no Prisma. The CLI (apps/api/scripts/design-bench.ts), the api's routes and the MCP tools are the adapters that plug in.",
      severity: 'error',
      from: { path: '^apps/api/src/run-insights/core/bench/', pathNot: ['__fakes__'] },
      to: {
        path: ['^apps/api/src/', '^apps/api/scripts/', 'node_modules/@prisma/client'],
        pathNot: [
          '^apps/api/src/run-insights/core/bench/',
          '^apps/api/src/change-requests/core/timing/',
          '^apps/api/src/shared/core/domain/',
        ],
      },
    },
    {
      name: 'bench-framework-imports-no-entry',
      comment:
        "The bench framework's own code (run-insights/core/bench/framework/: ports, run, verdict, summary, rendering, the registry factory) never imports a registered entry — a measurer, a budget rule, a suite — or the registry file that lists them (core/bench/registry.ts): they plug INTO it, as core/levels/ plugs into the doer/reviewer framework (post-deploy-bench 0.3, O of SOLID). A suite, a number or a rule is added by one registry entry, and the framework is not edited.",
      severity: 'error',
      from: { path: '^apps/api/src/run-insights/core/bench/framework/' },
      to: {
        path: String.raw`^apps/api/src/run-insights/core/bench/(?:measurers/|rules/|suites/|registry\.ts$)`,
      },
    },
    {
      name: 'src-not-to-scripts',
      comment:
        "apps/api/src never imports apps/api/scripts (post-deploy-bench, Design): a script is a CLI over the api's modules, never one of them. A src adapter that needs a script runs it as a child process (the bench's CliBenchRunner), by path, not by import.",
      severity: 'error',
      from: { path: '^apps/api/src/' },
      to: { path: '^apps/api/scripts/' },
    },
    {
      name: 'workflows-never-read-a-level-declaration',
      comment:
        'A started change request runs the gate rows its frozen definition snapshot holds (design-levels-adoption 1.1): the step tables are built from the level declarations (core/levels/levels.ts) when the table is built, and the workflow never reads a declaration live — nothing under a temporal/workflows/ folder may import core/levels/ or core/doer-reviewer/.',
      severity: 'error',
      from: { path: `${API}infrastructure/temporal/workflows/` },
      to: { path: '^apps/api/src/change-requests/core/(?:levels|doer-reviewer)/' },
    },
    {
      name: 'step-tables-read-level-declarations-only',
      comment:
        "The step tables build each level's gate row from its declaration (design-levels-adoption 1.1). They read the declared levels (core/levels/levels.ts) and the row builder — never the check registry (core/levels/checks.ts) or the registry over both: a check reaches the review protocol, which reads the tables.",
      severity: 'error',
      from: {
        path: String.raw`^apps/api/src/change-requests/core/(?:pipeline/step-tables|levels/levels)\.ts$`,
      },
      to: {
        path: String.raw`^apps/api/src/change-requests/core/levels/(?:checks|registry)\.ts$`,
        reachable: true,
      },
    },
    {
      name: 'activities-not-to-port-getters',
      comment:
        'Temporal activities receive their ports through createActivities(ports) (apps/api/src/worker.ts builds them via wireWorkerPorts()). A runtime import of a port getter here would resolve from the process-wide registry and defeat the worker/api boundary — in the worker the api-only getters throw. Type-only imports of the port interfaces are fine.',
      severity: 'error',
      from: { path: `${API}infrastructure/temporal/activities/` },
      to: {
        path: PORT_GETTER,
        // type-only imports are erased at build time
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'structured-contract-not-to-port-getters',
      comment:
        'The activity engine and its hosts are built from explicit ports (createEngine(ports)); nothing under core/structured-contract may resolve a port from the process-wide registry. Type-only imports of the port interfaces are fine.',
      severity: 'error',
      from: { path: `${API}core/structured-contract/` },
      to: {
        path: PORT_GETTER,
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'frozen-features-not-imported',
      comment:
        'Frozen surfaces (architecture-review Phase 13; CLAUDE.md "Frozen surfaces"): org, notifications, diagnostics, operator, triage and debug keep their routes but get no new work, and nothing outside them may depend on them. The only allowed edges in are the router mount (features/index.ts) and the composition root (infrastructure/wiring.ts).',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}features/(org|notifications|diagnostics|operator|triage|debug)/`,
          `${API}infrastructure/[^/]+/frozen/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          // The consumer mount — the events counterpart of the router mount.
          String.raw`^apps/api/src/shared/infrastructure/events/startConsumers\.ts$`,
        ],
      },
      to: {
        path: [
          `${API}features/(org|notifications|diagnostics|operator|triage|debug)/`,
          // The frozen adapters: `<layer>/frozen/` inside the infrastructure ring
          // (org, notifications Prisma services; pgvector similarity).
          `${API}infrastructure/[^/]+/frozen/`,
        ],
      },
    },
    {
      name: 'attachments-not-imported',
      comment:
        'Attachments are their own line (_plans/target-chat-and-attachments.md, 1.3; arch.attachments): an attachments/ folder in core, features and each infrastructure layer, reached by nothing else in the api. Everyone else reads and links files through the published port core/ports/Attachments.port.ts. The allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts) and the api boot (src/index.ts, which starts the sweep).',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/attachments/`,
          `${API}infrastructure/.+/attachments/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`^apps/api/src/index\.ts$`,
        ],
      },
      to: {
        path: [`${API}(core|features)/attachments/`, `${API}infrastructure/.+/attachments/`],
      },
    },
    {
      name: 'attachments-imports-only-what-it-needs',
      comment:
        'From the rest of the api, attachments import core/domain/, the port they implement (core/ports/Attachments.port.ts), the middlewares their routes run (validate, actor) and the shared HTTP errors. They know no owner: a work item or a conversation links its files through the port.',
      severity: 'error',
      from: {
        path: [`${API}(core|features)/attachments/`, `${API}infrastructure/.+/attachments/`],
      },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          RUN_CONTEXT,
          `${API}(core|features)/attachments/`,
          `${API}infrastructure/.+/attachments/`,
          `${API}core/domain/`,
          // Mutable attachment bytes are written through the shared BlobStore port.
          String.raw`^apps/api/src/shared/core/ports/(BlobStore|SweepLeases)\.port\.ts$`,
          String.raw`${API}core/ports/(Attachments|AttachmentOwners|AttachmentAccess|AttachmentContent|ArchiveReader)\.port\.ts$`,
          String.raw`${MIDDLEWARE}(validate|actor|viewer)\.ts$`,
          `${API}features/_shared/`,
        ],
      },
    },
    {
      name: 'target-chat-not-imported',
      comment:
        'Target chat is its own line (_plans/target-chat-and-attachments.md, 3.7; arch.target-chat): a target-chat/ folder in core, features and each infrastructure layer, reached by nothing else in the api. A target lives with its feature and is registered through the published port core/ports/ChatTargets.port.ts; the allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts, which also builds the targets) and the api boot (src/index.ts).',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/target-chat/`,
          `${API}infrastructure/.+/target-chat/`,
          `${API}core/activities/target-chat/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`^apps/api/src/index\.ts$`,
        ],
      },
      to: {
        path: [`${API}(core|features)/target-chat/`, `${API}infrastructure/.+/target-chat/`],
      },
    },
    {
      name: 'work-items-not-imported',
      comment:
        'The work tracking domain is its own line (R44; _plans/initiatives-and-epics/detailed-design-stage1.md, decision 7), fenced as a domain since _plans/work-tracking-agent-interface.md (1.1), so the work tracking agent interface (core/agent-interface/, features/agent-interface/, infrastructure/events/) sits beside work-items/ and under the same fence instead of inside it: work-tracking/, reached by nothing else in the api but through its published ports (work-tracking/core/ports/) and core/domain/. The only allowed edges in past those are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts), the api boot (src/index.ts, which starts the attachment and target-chat sweeps) and the activity registry (change-requests/core/activities/activity-types.ts, which lists the target-chat activity).',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          WORK_TRACKING,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`^apps/api/src/index\.ts$`,
          String.raw`^apps/api/src/change-requests/core/activities/activity-types\.ts$`,
          // The composition root's list of next-actions subjects registers the work item's
          // (_plans/next-actions.md 7.2), beside wiring.ts.
          String.raw`^apps/api/src/infrastructure/next-action-subjects\.ts$`,
        ],
      },
      to: {
        path: WORK_TRACKING,
        pathNot: [`${WORK_TRACKING}core/(ports|domain)/`],
      },
    },
    {
      name: 'work-items-imports-only-what-it-needs',
      comment:
        'From the rest of the api, the work tracking domain imports only DomainError (core/domain/), the functional area store (core/governance/code-map-driven-governance/), Ask (core/ask/), the validate middleware and the HTTP errors (features/_shared/). Code maps reach it through its own port (R44, decision 7). From stage 2 (chunk 4d; detailed-design-stage2.md, decision 2) features meet only at published ports: it reads the CR workflow through ChangeRequestGateway, and it implements the two it publishes, WorkItemReader and WorkItemChangeRequests. From stage 3 (detailed-design-stage3.md, 6b) it reads the org data through the platform port OrgDirectory, implements WorkItemsInFlight for the Dashboard and tells it of a change through WorkSignal. From stage 4 (detailed-design-stage4.md, 11) it implements WorkItemCreator, the port a work item is created through as whoever is calling, names the systems that created work items through Actors, and its routes declare which take systems (the systems middleware). It implements WorkItemProposals (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.3), the port a System proposes a work item through and a person accepts one. It links its attached files through Attachments (_plans/target-chat-and-attachments.md, 2.4), and serves the work_item chat target its read tools through ChatTargets and the session tool types (4.2). Fenced as a domain (_plans/work-tracking-agent-interface.md, 1.1; R44, decision 7 still holds), its agent interface adds what an act tool needs: the platform approvals (the service, its executors and its request port, subject work_item), the action audit (platform/core/audit/action, the AuditEmitter port, shared/core/domain/action-audit and actor) and EventPublisher (shared/core/ports/) for the signals; its MCP route serves on the shared stateless server (platform/features/mcp/stateless-server.ts); its act tools are declared on the act mechanism both agent interfaces share (platform/features/agent-interface/act-tool.ts: gather, policy, act alone or file the request, the approved executor). Its tool rows are registered in the toolset catalog (platform/core/agent-toolsets/Toolsets.port.ts, built with platform/features/mcp/catalog-tool.ts; _plans/mvp-rework/11-rogo-toolsets.md, R3). Its signals go through the signal outbox, which moved to platform/ so both agent interfaces share one table (Phase 4, 4.3; Notes, "Open: which outbox"): the port platform/core/agent-signals/SignalOutbox.port.ts, and for a Prisma store that writes its signal in its own transaction the adapter platform/infrastructure/data/prisma/PrismaSignalOutbox.ts (writeIn). Nothing of change-requests/core/agent-interface/ is allowed. Beyond the line itself, what the rest of the domain imports is listed here too: the start admission of a linked start (StartAdmission, the port WorkItemChangeRequests names its start refusals by) and the product owner’s holds a linked start honours (OwnerHolds); and for target chat the hosted session (SessionHost, AgentSessionLog) and, since it is a purpose of the base conversation (_plans/mvp-rework/02-base-conversation.md, A4), the ports of the base (ConversationPurposes, Conversations, ConversationStore), who may do what in a conversation (ConversationAccess, _plans/mvp-rework/12-authorize-by-permissions.md, A2) the toolsets it mounts (ConversationToolsets, 11 R5) and the code it reads (ConversationWorkspaces, _plans/chats-read-code.md 1.2), the shared picture event schemas (assist/picture-events.ts) and the shape of an Ask start (agent-execution/core/assist/starts.ts, for Ask about this work item), the contract engine (change-requests/core/structured-contract/) and the shape of an activity definition (change-requests/core/activities/definition.ts). Attachments keep their own narrower fence (attachments-imports-only-what-it-needs).',
      severity: 'error',
      from: { path: WORK_TRACKING },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          RUN_CONTEXT,
          WORK_TRACKING,
          // Dispatch mode moves the chain's waits gate from design to implementation.
          String.raw`^apps/api/src/platform/core/ports/Settings\.port\.ts$`,
          `${API}core/domain/`,
          `${GOVERNANCE}code-map-driven-governance/`,
          `${API}core/ask/`,
          String.raw`${API}core/ports/(ChangeRequestGateway|WorkItemReader|WorkItemChangeRequests|OrgDirectory|WorkItemsInFlight|WorkSignal|WorkItemCreator|WorkItemProposals|Actors|Attachments|ChatTargets)\.port\.ts$`,
          String.raw`^apps/api/src/shared/core/ports/PlaceEvents\.port\.ts$`,
          String.raw`^apps/api/src/change-requests/core/ports/(CrStateReader|RequestFiles)\.port\.ts$`,
          String.raw`${API}core/ports/session-tools\.ts$`,
          String.raw`^apps/api/src/dispatch/core/ports/(StartAdmission|OwnerHolds)\.port\.ts$`,
          String.raw`^apps/api/src/agent-execution/core/ports/(SessionHost|AgentSessionLog|ConversationPurposes|Conversations|ConversationStore|ConversationAccess|ConversationToolsets|ConversationWorkspaces)\.port\.ts$`,
          // "Ask about this work item": the shape of an Ask start (core/assist-starts/work-item.ts).
          String.raw`^apps/api/src/agent-execution/core/assist/(starts|person-tools|picture-events)\.ts$`,
          String.raw`^apps/api/src/change-requests/core/structured-contract/index\.ts$`,
          String.raw`^apps/api/src/change-requests/core/activities/definition\.ts$`,
          String.raw`^apps/api/src/shared/core/ports/EventPublisher\.port\.ts$`,
          // Mutable attachment content is owned through the shared blob port.
          String.raw`^apps/api/src/shared/core/ports/(BlobStore|SweepLeases)\.port\.ts$`,
          // Who paused a change request: the Dispatcher's own pauses, read for its read tools
          // (_plans/dispatcher-keeps-work-moving.md 5.3).
          String.raw`^apps/api/src/shared/core/ports/DispatcherPauses\.port\.ts$`,
          // Its subject is the next-actions feature's (_plans/next-actions.md 7.2): its ports, the
          // fenced executor and the service the work item's subject registers on.
          '^apps/api/src/shared/core/next-actions/',
          String.raw`^apps/api/src/platform/core/agent-approvals/(ApprovalService|executors|ApprovalRequests\.port)\.ts$`,
          String.raw`^apps/api/src/platform/core/agent-signals/SignalOutbox\.port\.ts$`,
          String.raw`^apps/api/src/platform/infrastructure/data/prisma/PrismaSignalOutbox\.ts$`,
          String.raw`^apps/api/src/platform/core/audit/action\.ts$`,
          String.raw`^apps/api/src/platform/core/ports/AuditEmitter\.port\.ts$`,
          String.raw`^apps/api/src/shared/core/domain/(action-audit|actor)\.ts$`,
          String.raw`${MIDDLEWARE}(validate|actor|systems|viewer)\.ts$`,
          `${API}features/_shared/`,
          String.raw`^apps/api/src/platform/features/mcp/stateless-server\.ts$`,
          String.raw`^apps/api/src/platform/features/agent-interface/act-tool\.ts$`,
          // The toolset catalog its MCP's rows are registered in (_plans/mvp-rework/11-rogo-toolsets.md, R3).
          String.raw`^apps/api/src/platform/core/agent-toolsets/(Toolsets|EditorTools)\.port\.ts$`,
          String.raw`^apps/api/src/platform/features/mcp/catalog-tool\.ts$`,
        ],
      },
    },
    {
      name: 'cr-intake-not-imported',
      comment:
        'Change request intake is its own line (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e; decision 2): a cr-intake/ folder in each ring, reached by nothing else in the api. The allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts), the api boot (src/index.ts, which starts the checkout sweep), and the worker bundle: its workflow from infrastructure/temporal/workflows/index.ts and its activity from infrastructure/temporal/activities/index.ts.',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/cr-intake/`,
          `${API}infrastructure/.+/cr-intake/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`${API}infrastructure/temporal/(workflows|activities)/index\.ts$`,
          String.raw`^apps/api/src/index\.ts$`,
        ],
      },
      to: {
        path: [`${API}(core|features)/cr-intake/`, `${API}infrastructure/.+/cr-intake/`],
      },
    },
    {
      name: 'cr-intake-imports-only-its-ports',
      comment:
        "From the rest of the api, change request intake imports the contract engine (core/structured-contract/) and the ports it is handed (core/engine-ports.ts), the code map (core/governance/code-map-driven-governance/), the assessment rules intake always had (core/intake/assessment/) and the acceptance-criterion numbering every intake shares (core/intake/acceptance-criteria.ts, model-step-tools 2.2), core/domain/, and the published ports it uses — the CR workflow through ChangeRequestGateway, the work items through WorkItemReader and WorkItemChangeRequests, the session host, a feature's headless run, and the engine's own ports; from stage 3 (detailed-design-stage3.md, 6b) the IntakesInFlight it implements for the Dashboard and the WorkSignal its store sends; from stage 4 (9b) what a rework reads, BaseMoves (what landed since the plan) and ProducedDocumentRepository (a started change request's documents); and Attachments, the work item's files it writes beside the code (_plans/target-chat-and-attachments.md, 2.5); and IntakeActions, the operations it implements for the change request agent interface (_plans/change-request-agent-interface.md, 4.8); and the question rules every judge of a question to a person shares (core/human-loop/asks/ask-rules.ts, _plans/mvp-rework/05-asking-the-person.md). Its adapters add the git and repository ports they implement over, the readiness guard its launcher starts behind, and the worker bundle's two barrels. Since it is a purpose of the base conversation (_plans/mvp-rework/03-move-chats-onto-base.md, 1.2, 4.2), it also reaches the base's ports (Conversations, ConversationPurposes, ConversationStore), and the toolsets its session mounts (ConversationToolsets, _plans/mvp-rework/11-rogo-toolsets.md, R5). FeatureExperiments gives its analyst the checks and experiments, and RunQuestions what earlier runs did.",
      severity: 'error',
      from: {
        path: [`${API}(core|features)/cr-intake/`, `${API}infrastructure/.+/cr-intake/`],
      },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          RUN_CONTEXT,
          `${API}(core|features)/cr-intake/`,
          `${API}infrastructure/.+/cr-intake/`,
          `${API}core/domain/`,
          `${API}core/structured-contract/`,
          String.raw`${API}core/engine-ports\.ts$`,
          // The acceptance criteria every intake numbers alike (model-step-tools 2.2).
          String.raw`${API}core/intake/acceptance-criteria\.ts$`,
          String.raw`^apps/api/src/change-requests/core/request-files/unpack\.ts$`,
          `${GOVERNANCE}code-map-driven-governance/`,
          `${API}core/intake/assessment/`,
          String.raw`${API}core/human-loop/asks/ask-rules\.ts$`,
          String.raw`${API}core/ports/(ChangeRequestGateway|WorkItemReader|WorkItemChangeRequests|SessionHost|AgentSessionLog|FeatureHeadlessRuns|DocumentSink|AgentService|EffectiveAgentResolver|ArtifactPersister|AuditEmitter|StepCommentService|GitService|GitRawExecution|RepositoryService|IntakesInFlight|IntakeActions|WorkSignal|BaseMoves|ProducedDocumentRepository|Attachments|Conversations|ConversationPurposes|ConversationStore|ConversationToolsets|FeatureExperiments)\.port\.ts$`,
          // What earlier runs did, asked by its analyst (`ask_about_runs`).
          String.raw`^apps/api/src/run-insights/core/ports/RunQuestions\.port\.ts$`,
          String.raw`${API}core/ports/session-tools\.ts$`,
          String.raw`${API}core/health/guard\.ts$`,
          String.raw`${API}infrastructure/git/safe-bare\.ts$`,
          // The read-only checkout engine its checkouts delegate to (_plans/chats-read-code.md 1.3).
          String.raw`${API}infrastructure/git/ReadOnlyWorktrees\.ts$`,
          // The shared git/fs failure classifier its catches log through (run-logging 10.3).
          String.raw`${API}infrastructure/git/git-failure\.ts$`,
          String.raw`${API}infrastructure/temporal/(workflows|activities)/index\.ts$`,
          String.raw`^apps/api/src/platform/core/agent-toolsets/EditorTools\.port\.ts$`,
          String.raw`${MIDDLEWARE}(validate|actor|viewer)\.ts$`,
          `${API}features/_shared/`,
          String.raw`^apps/api/src/logger\.ts$`,
        ],
      },
    },
    {
      name: 'in-flight-not-imported',
      comment:
        "The Dashboard is a feature by itself (_plans/initiatives-and-epics/detailed-design-stage3.md, decision 1): an in-flight/ folder in each ring, reached by nothing else in the api. The allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts), and the api boot (src/index.ts), which drops a customer's cached view when its room is told of a change.",
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          // The agent interface reads CRs in flight through InFlightService only (agent-interface-reaches-named-services).
          AGENT_INTERFACE,
          `${API}(core|features)/in-flight/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`^apps/api/src/index\.ts$`,
        ],
      },
      to: { path: `${API}(core|features)/in-flight/` },
    },
    {
      name: 'in-flight-imports-only-its-ports',
      comment:
        'The Dashboard owns no data (decision 1): from the rest of the api it imports core/domain/, the ports the other features publish for it — PipelineView (the CR workflow), IntakesInFlight (change request intake), WorkItemsInFlight (work items) — and OrgDirectory, the functional area store, the system status, the validate middleware and the HTTP errors. From stage 4 (7c) it implements WorkInFlight, the port the Dispatcher reads it through, and reads the outage from core/health/outage.ts. It reads the product owner’s holds through OwnerHolds.',
      severity: 'error',
      from: { path: `${API}(core|features)/in-flight/` },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/in-flight/`,
          `${API}core/domain/`,
          String.raw`${API}core/ports/(PipelineView|IntakesInFlight|WorkItemsInFlight|OrgDirectory|WorkInFlight|InFlightItems|CapabilityMap|OwnerHolds)\.port\.ts$`,
          // What each change request in flight is offered (_plans/next-actions.md 6.1): the
          // composition root wires it over the next-actions feature.
          String.raw`${API}core/ports/AttentionOffers\.port\.ts$`,
          String.raw`${GOVERNANCE}code-map-driven-governance/functional-area-store\.ts$`,
          String.raw`${API}core/health/(report|outage)\.ts$`,
          String.raw`^apps/api/src/platform/core/agent-toolsets/EditorTools\.port\.ts$`,
          String.raw`${MIDDLEWARE}(validate|actor|viewer)\.ts$`,
          `${API}features/_shared/`,
        ],
      },
    },
    {
      name: 'dispatch-not-imported',
      comment:
        "The Dispatcher is a feature by itself (_plans/initiatives-and-epics/detailed-design-stage4.md, decision 1): a dispatch/ folder in each ring, reached by nothing else in the api. The allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts), the api boot (src/index.ts, which starts its loop), and its own store's adapter (infrastructure/<layer>/dispatch/).",
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          // The agent interface calls the DispatchService and the permission wire shape only (agent-interface-reaches-named-services).
          AGENT_INTERFACE,
          DISPATCH,
          DISPATCH_STORE,
          // Its own git adapter (`GitOverlapEvidence`, the overlap score's evidence): implements
          // the Dispatcher's `OverlapEvidence` port over the git service, like its store's adapter.
          '^apps/api/src/dispatch/infrastructure/git/',
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`^apps/api/src/index\.ts$`,
          // The composition root's list of next-actions subjects registers the Dispatcher's
          // (_plans/next-actions.md 6.2), beside wiring.ts.
          String.raw`^apps/api/src/infrastructure/next-action-subjects\.ts$`,
        ],
      },
      to: { path: DISPATCH },
    },
    {
      name: 'dispatch-imports-only-its-ports',
      comment:
        "The Dispatcher reads everything through published ports and changes work only through WorkItemChangeRequests.startLinked (stage 4, decisions 1 and 4) and DispatcherControl's pause, resume, release and design redo: from the rest of the api it imports core/domain/, the ports WorkInFlight (in-flight), BaseMoves and ChangeRequestGateway (the CR workflow: what landed, the briefs a judgement reads), WorkItemChangeRequests and WorkItemsInFlight (work items: the start, the link's shape), CapabilityMap, WorkSignal, OrgDirectory and ProducedDocumentRepository (a judgement reads the design and plan), DispatcherControl (the pause and resume of a running change request that came to overlap earlier work, functional-area-hierarchy 1.10; the release of a change request waiting at its stop point and, through next_to_run, the redo of its high-level or detailed design, _plans/mvp-rework/10-cr-orchestration.md), park triage's ParkFacts port (which change requests are parked, so the pass asks unblock_cr for them), the Unblock port (unblock_cr for every stuck or parked change request, _plans/dispatcher-keeps-work-moving.md 5.1 — an interrupted park is its `interrupted` row, the Dispatcher's former rule 3, 3.6 and 6.7: the Dispatcher no longer resumes a park itself), StartAdmission (the admission's decision answers in its shape, 5.3; its store adapter in infrastructure/<layer>/dispatch/ implements it), Ask (core/ask/ask.ts and types.ts: there is no single Ask port), the functional area store and its tree helpers, the system status and the outage (core/health/), the product owner’s holds (OwnerHolds), the validate and actor middlewares and the HTTP errors.",
      severity: 'error',
      from: { path: DISPATCH },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          RUN_CONTEXT,
          DISPATCH,
          `${API}core/domain/`,
          String.raw`${API}core/ports/(CustomerReleaseAnswers|FinishedActivities|RequestProgress|WorkInFlight|InFlightItems|BaseMoves|ChangeRequestGateway|WorkItemChangeRequests|WorkItemsInFlight|CapabilityMap|WorkSignal|OrgDirectory|ProducedDocumentRepository|DispatcherControl|StartAdmission|PipelineView|MergeOrders|OverlapSources|OwnerHolds)\.port\.ts$`,
          String.raw`${API}core/decide/ports/ParkFacts\.port\.ts$`,
          // unblock_cr's port: the pass calls it for every stuck change request
          // (_plans/dispatcher-keeps-work-moving.md 5.1, 5.6). Decide is reached by injection
          // (DispatchDeps.shadowJudge), never imported.
          String.raw`^apps/api/src/change-requests/core/ports/Unblock\.port\.ts$`,
          String.raw`${API}core/ask/(ask|types)\.ts$`,
          // Overlap evidence reads committed trees and churn through the shared git port.
          String.raw`^apps/api/src/shared/core/ports/GitService\.port\.ts$`,
          // The CR next-actions owner publishes the shared stop explanation policy.
          '^apps/api/src/change-requests/core/ports/StopPointExplanation[.]port[.]ts$',
          // Runtime diagnostics is the single observation owner across API and worker.
          '^apps/api/src/platform/core/ports/RuntimeOperations[.]port[.]ts$',
          // Worker polling reuses the published shared sweep-coordination port.
          String.raw`^apps/api/src/shared/core/ports/SweepLeases\.port\.ts$`,
          // Fake adapters share the lifetime/rollback of their publication transaction.
          '^apps/api/src/shared/core/ports/__fakes__/FakePublicationTransaction[.]ts$',
          // Its subjects — findings, Next to run, a pause — are the next-actions feature's
          // (_plans/next-actions.md 6.2): their ports, the fenced executor and the service whose
          // offers the report and Next to run carry. The core imports no domain (its own rule).
          '^apps/api/src/shared/core/next-actions/',
          String.raw`${GOVERNANCE}code-map-driven-governance/functional-area-store\.ts$`,
          String.raw`${API}core/health/(report|outage)\.ts$`,
          String.raw`^apps/api/src/platform/core/agent-toolsets/EditorTools\.port\.ts$`,
          String.raw`${MIDDLEWARE}(validate|actor|viewer)\.ts$`,
          `${API}features/_shared/`,
        ],
      },
    },
    {
      name: 'dispatch-features-stand-alone',
      comment:
        "The overlap hold (dispatch/core/overlap/) and the design currency (dispatch/core/design-currency/) are features of their own that the Dispatcher calls, not parts of it (_plans/mvp-rework/10-cr-orchestration.md, 'Separate features'): from the rest of dispatch/core/ each imports only ports/ and the neutral facts/, and neither imports the other. Both stay inside the Dispatcher's own folders, so dispatch-imports-only-its-ports holds for them as well.",
      severity: 'error',
      from: { path: '^apps/api/src/dispatch/core/(overlap|design-currency)/' },
      to: {
        path: '^apps/api/src/dispatch/core/',
        pathNot: [
          '^apps/api/src/dispatch/core/(?:ports|facts|place)/',
          '^apps/api/src/dispatch/core/$1/',
        ],
      },
    },
    {
      name: 'capabilities-not-imported',
      comment:
        'Capabilities are a feature by itself (_plans/initiatives-and-epics/detailed-design-stage4.md, 10): a capabilities/ folder in each ring, reached by nothing else in the api. The Dashboard and the Dispatcher read them through the CapabilityMap port. The allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts) and its own store adapter (infrastructure/<layer>/capabilities/).',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/capabilities/`,
          `${API}infrastructure/.+/capabilities/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
        ],
      },
      to: { path: `${API}(core|features)/capabilities/` },
    },
    {
      name: 'capabilities-imports-only-its-ports',
      comment:
        "From the rest of the api, capabilities import core/domain/, the CapabilityMap port they implement and OrgDirectory (a member's repository must be the customer's), the EditorTools port their tools are typed by, the functional area store's tree, the validate and actor middlewares and the HTTP errors.",
      severity: 'error',
      from: { path: `${API}(core|features)/capabilities/` },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/capabilities/`,
          `${API}core/domain/`,
          String.raw`${API}core/ports/(CapabilityMap|OrgDirectory)\.port\.ts$`,
          String.raw`^apps/api/src/platform/core/agent-toolsets/EditorTools\.port\.ts$`,
          String.raw`${GOVERNANCE}code-map-driven-governance/functional-area-store\.ts$`,
          String.raw`${MIDDLEWARE}(validate|actor|viewer)\.ts$`,
          `${API}features/_shared/`,
        ],
      },
    },
    {
      name: 'run-record-not-imported',
      comment:
        'Recording runs is its own line (_plans/cr-retro/run-analysis-service.md; arch.run-record-and-analysis): a run-record/ folder in core and in each infrastructure layer, reached by nothing else in the api. The allowed edges in are the Run Analysis Service (core/run-analysis/, which reads records through the ports), the composition root (infrastructure/wiring.ts) and the api boot (src/index.ts, which starts the sweeper).',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}core/run-record/`,
          `${API}infrastructure/.+/run-record/`,
          `${API}core/run-analysis/`,
          `${API}infrastructure/.+/run-analysis/`,
          COMPOSITION_ROOT,
          String.raw`^apps/api/src/index\.ts$`,
        ],
      },
      to: {
        path: [`${API}core/run-record/`, `${API}infrastructure/.+/run-record/`],
      },
    },
    {
      name: 'run-record-read-only-by-analysis',
      comment:
        'Only the Run Analysis Service reads run records (rule.run-record-read-only-by-analysis): RunRecordReader and RunRecordCatalog are imported only by core/run-analysis/, the run-analysis adapters, their own Prisma adapters and fakes, and the composition root. The recorder, the sweeper and the turn sweep read what is captured through CaptureLedger alone.',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}core/run-analysis/`,
          `${API}infrastructure/.+/run-analysis/`,
          `${API}core/run-record/ports/`,
          String.raw`${API}infrastructure/data/prisma/run-record/PrismaRunRecord(Reader|Catalog)\.ts$`,
          COMPOSITION_ROOT,
        ],
      },
      to: {
        path: String.raw`${API}core/run-record/ports/(RunRecordReader|RunRecordCatalog)\.port\.ts$`,
      },
    },
    {
      name: 'run-record-off-the-step-path',
      comment:
        "Recording never runs on a step's path (rule.recording-off-the-step-path): nothing an attempt executes — the agents and the executor, the workflows and their activities, the pipeline and the contract engine — imports the recorder. The executor only stamps capture_ready_at; the consumer and the sweeper capture.",
      severity: 'error',
      from: {
        path: [
          `${API}infrastructure/agents/`,
          `${API}infrastructure/temporal/(workflows|activities)/`,
          `${API}core/(pipeline|structured-contract|activities)/`,
        ],
      },
      to: {
        path: [`${API}core/run-record/`, `${API}infrastructure/.+/run-record/`],
      },
    },
    {
      name: 'run-record-imports-only-its-ports',
      comment:
        'The Run Recorder depends on its own ports (std.solid-in-run-services): from the rest of the api, core/run-record imports core/domain/ (the scrubber, the workflow event types), the logger and the run frame (run-context.ts: a record is built in the frame of its CR, run-logging 12.1), nothing else. Every source sits behind a port of its own in core/run-record/ports/.',
      severity: 'error',
      from: { path: `${API}core/run-record/` },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          RUN_CONTEXT,
          `${API}core/run-record/`,
          `${API}core/domain/`,
          String.raw`^apps/api/src/logger\.ts$`,
        ],
      },
    },
    {
      name: 'run-analysis-not-imported',
      comment:
        'The Run Analysis Service is its own line (_plans/cr-retro/run-analysis-service.md): a run-analysis/ folder in core, features and each infrastructure layer, reached by nothing else in the api. The allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts), the api boot (src/index.ts) and the worker bundle: its workflow from infrastructure/temporal/workflows/index.ts and its activity from infrastructure/temporal/activities/index.ts.',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/run-analysis/`,
          `${API}infrastructure/.+/run-analysis/`,
          // The Run Retrospective Service asks it (_plans/cr-retro/run-retrospective-service.md),
          // and the one kinds factory both processes build their analysis kinds from.
          `${API}(core|features)/run-retrospectives/`,
          `${API}infrastructure/.+/run-retrospectives/`,
          // The Improvement Suggestion Service asks it for one analysis of its own kind, and its kind
          // and context tools are an analysis kind's (_plans/tech-debt-from-retros/top-improvements-tool.md).
          `${API}(core|features)/improvement-suggestions/`,
          `${API}infrastructure/.+/improvement-suggestions/`,
          String.raw`^apps/api/src/run-insights/infrastructure/analysis-kinds\.ts$`,
          // The bots' toolset calls the run services, as their routes do
          // (_plans/cr-retro/improvement-bot.md, phase 4; arch.bot-integration).
          `${API}features/bot-tools/`,
          // The Run Audit Service writes its checks over the RecordView and runs them through
          // runChecks (_plans/cr-retro/run-audit-service.md).
          `${API}core/run-audit/`,
          `${API}infrastructure/.+/run-audit/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`${API}infrastructure/temporal/(workflows|activities)/index\.ts$`,
          String.raw`^apps/api/src/index\.ts$`,
        ],
      },
      to: {
        path: [`${API}(core|features)/run-analysis/`, `${API}infrastructure/.+/run-analysis/`],
      },
    },
    {
      name: 'run-analysis-imports-only-its-ports',
      comment:
        "From the rest of the api, the Run Analysis Service imports the run record's ports and domain (core/run-record/ports/, core/run-record/domain/), core/domain/, the contract engine (core/structured-contract/), the published ports a model analysis runs through — a feature's headless run, the session host and its log, the one result pager (session-tool-pager, model-step-tools 1.2), the join rule, the document sink, the agent resolution — the CR gateway and the org directory (a person's question is for the CR's customer), the step questions it implements (RunQuestions), the readiness guard, the validate, actor and systems middlewares, the HTTP errors and the logger. Since it is a purpose of the base conversation (_plans/mvp-rework/03-move-chats-onto-base.md, 1.2, 4.2), it also reaches the base's ports (Conversations, ConversationPurposes, ConversationStore), and the toolsets its session mounts (ConversationToolsets, _plans/mvp-rework/11-rogo-toolsets.md, R5).",
      severity: 'error',
      from: { path: `${API}(core|features)/run-analysis/` },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          RUN_CONTEXT,
          `${API}(core|features)/run-analysis/`,
          `${API}core/run-record/(ports|domain)/`,
          `${API}core/domain/`,
          `${API}core/structured-contract/`,
          String.raw`${API}core/ports/(FeatureHeadlessRuns|SessionHost|AgentSessionLog|SessionJoinRule|DocumentSink|AgentService|EffectiveAgentResolver|ArtifactPersister|AuditEmitter|StepCommentService|ChangeRequestGateway|OrgDirectory|RunQuestions|Conversations|ConversationPurposes|ConversationStore|ConversationToolsets)\.port\.ts$`,
          String.raw`${API}core/ports/session-tool(s|-pager|-response)\.ts$`,
          String.raw`${API}core/health/guard\.ts$`,
          String.raw`${MIDDLEWARE}(validate|actor|systems|viewer)\.ts$`,
          `${API}features/_shared/`,
          String.raw`^apps/api/src/logger\.ts$`,
        ],
      },
    },
    {
      name: 'run-audit-not-imported',
      comment:
        'Auditing runs is its own line (_plans/cr-retro/run-audit-service.md; arch.run-audit): a run-audit/ folder in core, features and each infrastructure layer, reached by nothing else in the api. The allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts, which registers the checks and defines the audit sets) and the api boot (src/index.ts, which starts the consumer and the sweeper).',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          // The agent interface reads a CR's audit as its route does (agent-interface-reaches-named-services).
          AGENT_INTERFACE,
          `${API}(core|features)/run-audit/`,
          `${API}infrastructure/.+/run-audit/`,
          // The bots' toolset reads a CR's audit as its route does (arch.bot-integration).
          `${API}features/bot-tools/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`^apps/api/src/index\.ts$`,
        ],
      },
      to: {
        path: [`${API}(core|features)/run-audit/`, `${API}infrastructure/.+/run-audit/`],
      },
    },
    {
      name: 'run-audit-imports-only-its-ports',
      comment:
        'From the rest of the api, core/run-audit imports the Run Analysis Service it runs through (its checks/ and domain/ folders, for the RuleCheck, RecordView and finding types, and RunAnalysisService.ts, for what its RunChecks port names), core/domain/ and the logger, nothing else. Never core/run-record: records are read only through the Run Analysis Service (arch.run-audit).',
      severity: 'error',
      from: { path: `${API}core/run-audit/` },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}core/run-audit/`,
          String.raw`${API}core/run-analysis/(checks/|domain/|RunAnalysisService\.ts$)`,
          `${API}core/domain/`,
          String.raw`^apps/api/src/logger\.ts$`,
        ],
      },
    },
    {
      name: 'run-retrospectives-not-imported',
      comment:
        'Run retrospectives are their own line (_plans/cr-retro/run-retrospective-service.md; arch.run-retrospectives): a run-retrospectives/ folder in core, features and each infrastructure layer, reached by nothing else in the api. The allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts), the kinds factory (infrastructure/analysis-kinds.ts, where every retrospective type joins its analysis kind) and the api boot (src/index.ts, which starts the consumer and the reconciler).',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/run-retrospectives/`,
          `${API}infrastructure/.+/run-retrospectives/`,
          String.raw`^apps/api/src/run-insights/infrastructure/analysis-kinds\.ts$`,
          // The Improvement Suggestion Service reads open findings and counts through the Run
          // Retrospective Service (arch.improvement-suggestions #2).
          `${API}(core|features)/improvement-suggestions/`,
          `${API}infrastructure/.+/improvement-suggestions/`,
          // The bots' toolset runs, reads and decides through the services its routes call
          // (arch.bot-integration).
          `${API}features/bot-tools/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`^apps/api/src/index\.ts$`,
        ],
      },
      to: {
        path: [
          `${API}(core|features)/run-retrospectives/`,
          `${API}infrastructure/.+/run-retrospectives/`,
        ],
      },
    },
    {
      name: 'run-retrospectives-imports-only-its-ports',
      comment:
        "From the rest of the api, run retrospectives import the Run Analysis Service's service, domain and kinds (and the record tool ids a kind names), core/domain/, the ports they act through — the CR gateway (a CR's status and repository), the work item creator (a person's accept), the org directory (the customer's client) and the event publisher — the validate, actor and systems middlewares, the HTTP errors and the logger. Never core/run-record, core/run-audit or the analysis area's stores: runs are read only through the Run Analysis Service.",
      severity: 'error',
      from: { path: `${API}(core|features)/run-retrospectives/` },
      to: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/run-retrospectives/`,
          String.raw`${API}core/run-analysis/(RunAnalysisService\.ts$|domain/|kinds/)`,
          String.raw`${API}core/run-analysis/model/record-tools\.ts$`,
          `${API}core/domain/`,
          String.raw`${API}core/ports/(ChangeRequestGateway|WorkItemCreator|OrgDirectory|EventPublisher)\.port\.ts$`,
          String.raw`${MIDDLEWARE}(validate|actor|systems|viewer)\.ts$`,
          `${API}features/_shared/`,
          String.raw`^apps/api/src/logger\.ts$`,
        ],
      },
    },
    {
      name: 'bot-hooks-not-imported',
      comment:
        'Serving bots is its own line (_plans/cr-retro/improvement-bot.md; arch.bot-integration): a bot-hooks/ folder in core, features and each infrastructure layer, and features/bot-tools, reached by nothing else in the api. The allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts) and the api boot (src/index.ts, which starts the consumer and the dispatcher). The services publish their events; they never import the hooks.',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/bot-hooks/`,
          `${API}infrastructure/.+/bot-hooks/`,
          `${API}features/bot-tools/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`^apps/api/src/index\.ts$`,
        ],
      },
      to: {
        path: [
          `${API}(core|features)/bot-hooks/`,
          `${API}infrastructure/.+/bot-hooks/`,
          `${API}features/bot-tools/`,
        ],
      },
    },
    {
      name: 'bot-tools-call-services-only',
      comment:
        "A bot's tool is a thin call to the service its route calls, behind the same customer guard (arch.bot-integration): features/bot-tools imports services, core/domain, the middlewares and the shared HTTP errors, never a store (a *Store port or its fake), core/run-record, the infrastructure ring or Prisma.",
      severity: 'error',
      from: { path: `${API}features/bot-tools/` },
      to: {
        path: [
          String.raw`/ports/[^/]*Store\.port\.ts$`,
          '/ports/__fakes__/',
          `${API}core/run-record/`,
          `${API}infrastructure/`,
          COMPOSITION_ROOT,
          '@prisma/client',
        ],
      },
    },
    {
      name: 'agent-interface-reaches-named-services',
      comment:
        "The agent interface (_plans/change-request-agent-interface.md, 1.6) is exempt from the Dashboard's, the Dispatcher's and the run audit's incoming rules for the named services only: InFlightService, DispatchService, the permission wire shape, the NextToRun port and its wire shape (next_to_run, _plans/dispatcher-keeps-work-moving.md 4.1), RunAuditService and the audit's wire shape (run-audit.routes.ts's wireRunAudit). Nothing else in those folders.",
      severity: 'error',
      from: { path: AGENT_INTERFACE },
      to: {
        path: [
          `${API}(core|features)/in-flight/`,
          DISPATCH,
          `${API}(core|features)/run-audit/`,
          `${API}infrastructure/.+/run-audit/`,
        ],
        pathNot: [
          String.raw`^apps/api/src/dispatch/core/in-flight/InFlightService\.ts$`,
          String.raw`^apps/api/src/dispatch/core/DispatchService\.ts$`,
          String.raw`^apps/api/src/dispatch/features/permissions\.ts$`,
          String.raw`^apps/api/src/dispatch/core/ports/NextToRun\.port\.ts$`,
          String.raw`^apps/api/src/dispatch/features/next-to-run-wire\.ts$`,
          String.raw`^apps/api/src/run-insights/core/run-audit/RunAuditService\.ts$`,
          // The audit's wire shape (`wireRunAudit`), as the bots' `run_audit` reads it.
          String.raw`^apps/api/src/run-insights/features/run-audit/run-audit\.routes\.ts$`,
        ],
      },
    },
    {
      name: 'agent-interface-calls-services-only',
      comment:
        "An agent's tool is a thin call to the service its route calls (_plans/change-request-agent-interface.md, 1.6): features/agent-interface imports services, core/domain, the middlewares and the shared HTTP errors, never a store (a *Store port or its fake), core/run-record, the infrastructure ring or Prisma.",
      severity: 'error',
      from: { path: AGENT_INTERFACE },
      to: {
        path: [
          String.raw`/ports/[^/]*Store\.port\.ts$`,
          '/ports/__fakes__/',
          `${API}core/run-record/`,
          `${API}infrastructure/`,
          COMPOSITION_ROOT,
          '@prisma/client',
        ],
      },
    },
    {
      name: 'work-agent-interface-calls-services-only',
      comment:
        "A work tracking agent's tool is a thin call to the service its route calls (_plans/work-tracking-agent-interface.md, 2.5; as agent-interface-calls-services-only for the change request interface): work-tracking/features/agent-interface imports services (work-tracking/core/agent-interface/facts.ts among them), core/domain, the middlewares and the shared HTTP errors, never a store (a *Store port or its fake), the infrastructure ring, the composition root or Prisma.",
      severity: 'error',
      from: { path: WORK_AGENT_INTERFACE },
      to: {
        path: [
          String.raw`/ports/[^/]*Store\.port\.ts$`,
          '/ports/__fakes__/',
          '/__fakes__/',
          `${API}infrastructure/`,
          COMPOSITION_ROOT,
          '@prisma/client',
        ],
      },
    },
    {
      name: 'agent-approvals-imports-no-domain',
      comment:
        'Approvals are shared by every agent interface (_plans/change-request-agent-interface.md, Phase 2): platform/core/agent-approvals imports platform and shared only, never a domain whose tools it runs. Each interface registers its own executors.',
      severity: 'error',
      from: { path: '^apps/api/src/platform/core/agent-approvals/' },
      to: { path: String.raw`^apps/api/src/(?!platform/|shared/|run-context\.ts$)` },
    },
    {
      name: 'next-actions-core-imports-no-domain',
      comment:
        'The next-actions core is shared by every subject that waits (_docs/features/next-actions.md, _plans/next-actions.md 1.2): shared/core/next-actions imports its own folder and the shared domain kernel only, never a domain whose subjects it serves, nor an adapter. Each domain supplies its subject; the composition root (infrastructure/wiring.ts) registers it.',
      severity: 'error',
      from: {
        path: '^apps/api/src/shared/core/next-actions/',
        pathNot: String.raw`\.spec\.ts$`,
      },
      to: { path: '^apps/api/src/(?!shared/core/next-actions/|shared/core/domain/)' },
    },
    {
      name: 'agent-signals-imports-no-domain',
      comment:
        'The signal outbox is shared by every agent interface (_plans/change-request-agent-interface.md, 5.3; _plans/work-tracking-agent-interface.md, 4.3): platform/core/agent-signals and its Prisma adapter import platform and shared only, never a domain whose signals they hold. Each interface narrows its own rows (change-requests/core/agent-interface/cr-signal-rows.ts).',
      severity: 'error',
      from: {
        path: [
          '^apps/api/src/platform/core/agent-signals/',
          String.raw`^apps/api/src/platform/infrastructure/data/prisma/PrismaSignalOutbox\.ts$`,
        ],
      },
      to: { path: '^apps/api/src/(?!platform/|shared/)' },
    },
    {
      name: 'run-tools-not-in-catalog-surfaces',
      comment:
        "The run tool table (_plans/model-step-tools/model-step-tools.md 1.1, option B) is read by a step's session composition alone. The surfaces that list the toolset catalog — the HTTP MCPs and the editor (platform/features/mcp, platform/features/agent-interface), a conversation's mount (agent-execution/core/conversations) and the catalog itself — never import it, so a run-only tool is never listed outside a step.",
      severity: 'error',
      from: {
        path: [
          '^apps/api/src/platform/core/agent-toolsets/',
          '^apps/api/src/platform/features/(mcp|agent-interface)/',
          '^apps/api/src/agent-execution/core/conversations/',
        ],
      },
      to: {
        path: [
          '^apps/api/src/agent-execution/core/run-tools/',
          '^apps/api/src/change-requests/core/run-tools/',
          '^apps/api/src/[^/]+/features/agent-tools/',
          String.raw`^apps/api/src/infrastructure/run-tools\.ts$`,
        ],
      },
    },
    {
      name: 'agent-toolsets-imports-no-domain',
      comment:
        'The toolset catalog is shared by every agent interface and every way in (_plans/mvp-rework/11-rogo-toolsets.md, R3): platform/core/agent-toolsets imports platform and shared only, never a domain whose tools it lists. Each domain builds its rows in its own presentation ring and the composition root registers them.',
      severity: 'error',
      from: { path: '^apps/api/src/platform/core/agent-toolsets/' },
      to: { path: '^apps/api/src/(?!platform/|shared/)' },
    },
    {
      name: 'editor-bridge-is-a-client',
      comment:
        'The `rogo-mcp` bridge (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.4) is a sibling process and an HTTP client of the api, never an importer of it: platform/features/mcp/editor/ imports only its own folder, `@rogo/api-schemas`, the MCP SDK and node built-ins. The local Git reads reuse only the shared execution mechanism, and the `answer_*` blocks only the transport-neutral assembly in change-requests/core/agent-interface/answers/ (model-step-tools 10.1); this imports no server wiring or business service.',
      severity: 'error',
      from: { path: '^apps/api/src/platform/features/mcp/editor/' },
      to: {
        dependencyTypesNot: ['core'],
        pathNot: [
          '^apps/api/src/platform/features/mcp/editor/',
          // Portable Git mechanism reused by this sibling process; no server ports,
          // wiring or business services enter the editor's dependency graph.
          String.raw`^apps/api/src/shared/infrastructure/git/GitExecution\.ts$`,
          String.raw`^apps/api/src/shared/core/domain/content-digest\.ts$`,
          // The transport-neutral `answer_*` assembly and its pure renderers (model-step-tools
          // 10.1): the one composer the bridge and the conversations' catalog rows both call. It
          // reads only through the `AnswerReads` it is handed and imports `@rogo/api-schemas`.
          '^apps/api/src/change-requests/core/agent-interface/answers/',
          '^packages/api-schemas/',
          'node_modules/@rogo/api-schemas/',
          'node_modules/@modelcontextprotocol/sdk/',
          'node_modules/zod/',
          'node_modules/yazl/',
          'node_modules/@types/yazl/',
        ],
      },
    },
    {
      name: 'identity-not-imported',
      comment:
        'Who is calling is its own line (_plans/initiatives-and-epics/detailed-design-stage4.md, 11, and "Architecture"): an identity/ folder in each ring, reached by nothing else in the api. Everything else reads it through the published port Actors (core/ports/), and the Actor value is core/domain\'s, because the ports carry it. The allowed edges in are the router mount (features/index.ts), the composition root (infrastructure/wiring.ts), the api boot (src/index.ts) and the actor middleware (middleware/actor.ts).',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [
          `${API}(core|features)/identity/`,
          `${API}infrastructure/.+/identity/`,
          ROUTER_MOUNT,
          COMPOSITION_ROOT,
          String.raw`^apps/api/src/index\.ts$`,
          String.raw`${MIDDLEWARE}actor\.ts$`,
        ],
      },
      to: {
        path: [`${API}(core|features)/identity/`, `${API}infrastructure/.+/identity/`],
      },
    },
    {
      name: 'web-in-flight-its-own-line',
      comment:
        "The Dashboard's screens (stage 3, 6d): features/in-flight/ imports no other feature folder; the shared components/in-flight/ import only the ui primitives, the work item components and lib/.",
      severity: 'error',
      from: { path: `${WEB}features/in-flight/` },
      to: { path: `${WEB}features/`, pathNot: [`${WEB}features/in-flight/`] },
    },
    {
      name: 'web-in-flight-components-shared',
      comment:
        'components/in-flight/ is shared by the Dashboard, the Work Items pane and the change request page, so it reaches only the ui primitives, the work item components, the tenant (the nav badge counts for the customer in the header), lib/, hooks/ and env.',
      severity: 'error',
      // Its specs may draw on the Dashboard's one fixtures file.
      from: { path: `${WEB}components/in-flight/`, pathNot: [String.raw`\.spec\.tsx?$`] },
      to: {
        path: '^apps/web/src/',
        pathNot: [
          `${WEB}components/(in-flight|ui|work-items|tenant)/`,
          `${WEB}lib/`,
          `${WEB}hooks/`,
          String.raw`^apps/web/src/env\.ts$`,
        ],
      },
    },
    {
      name: 'harness-adapters-not-imported',
      comment:
        'A harness adapter is reachable ONLY through its port. Nothing outside agents/harnesses/ may import from it, apart from the composition root (infrastructure/wiring.ts) and its own tests — that is what keeps core, the activities and the executor free of any provider SDK or wire format, and what lets a second harness be added without touching a caller (execution-profiles Phase 4/7).',
      severity: 'error',
      from: {
        path: '^apps/api/src/',
        pathNot: [`${API}infrastructure/agents/harnesses/`, COMPOSITION_ROOT],
      },
      to: { path: `${API}infrastructure/agents/harnesses/(dsh|acp)/` },
    },
    {
      name: 'decide-port-only',
      comment:
        'The decision model (_plans/jev/jev-pilots-implementation.md 1.6): a feature asks through core/decide (decide(), its ports) and never imports an adapter — the System One or Null decision model, or the decision log and its action records over Prisma. Core and the other infrastructure layers are fenced already by core-not-to-infra and infrastructure-layers-via-ports; this closes the presentation ring, so a route can never call a model around the purpose table, the caps, the scrub and the log.',
      severity: 'error',
      from: { path: [`${API}features/`, ROUTER_MOUNT] },
      to: {
        path: [
          `${API}infrastructure/providers/system-one/`,
          String.raw`${API}infrastructure/providers/NullDecisionModel\.ts$`,
          String.raw`${API}infrastructure/data/prisma/PrismaDecisionLog\.ts$`,
          String.raw`${API}infrastructure/data/prisma/PrismaDecisionActions\.ts$`,
        ],
      },
    },
    {
      name: 'infrastructure-layers-via-ports',
      comment:
        'infrastructure/ is the outer onion ring, one folder per documented layer (_docs/mvp_architecture.md "Layers"; _plans/infrastructure-restructure.md). A layer reaches another layer only through a core port, never by path: that is what lets one adapter be swapped or faked without the others noticing. The composition root (wiring.ts) is the one place that names them all. The exceptions listed here are each one named edge with a reason.',
      severity: 'error',
      from: {
        // $1 is the layer. models/infrastructure/ holds the models layer's own files directly:
        // the second alternative captures `models`, and depcruise drops the group that did not take part.
        path: [`${API}infrastructure/([^/]+)/`, '^apps/api/src/(models)/infrastructure/[^/]+$'],
        pathNot: [
          // Named exception, checked by the narrower rule right below.
          String.raw`${API}infrastructure/events/realtime/(setupRealtime|SocketIOAgentSessionTransport)\.ts$`,
        ],
      },
      to: {
        path: INFRA_LAYERS,
        pathNot: [`${API}infrastructure/$1/`, '^apps/api/src/$1/infrastructure/[^/]+$'],
      },
    },
    {
      name: 'socket-mount-reaches-only-sessions',
      comment:
        'The one named cross-layer edge inside the ring: the socket mount (setupRealtime) and the socket-side session transport are the Events ↔ UI face of an interactive agent session, and the session bridge + join authorizer + the session host in agents/sessions/ are the contract they implement against (the mount relays the host, and hands the host its relay: stage 2 chunk 4b). They may import THAT and nothing else outside events/.',
      severity: 'error',
      from: {
        path: String.raw`${API}infrastructure/events/realtime/(setupRealtime|SocketIOAgentSessionTransport)\.ts$`,
      },
      to: {
        path: INFRA_LAYERS,
        pathNot: [
          `${API}infrastructure/events/`,
          String.raw`${API}infrastructure/agents/sessions/(AgentSessionBridge|AgentSessionJoinAuthorizer|HostedSessions)\.ts$`,
        ],
      },
    },
    {
      name: 'no-cross-app-imports',
      comment: 'Apps must not reach into each other — share via packages/*.',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/([^/]+)/', pathNot: ['^apps/$1/'] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: [String.raw`\.next`, 'dist', 'coverage', 'node_modules'] },
    tsPreCompilationDeps: true,
    combinedDependencies: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
