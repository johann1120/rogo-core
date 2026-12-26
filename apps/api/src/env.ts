import { schemaIssueLines } from '@rogo/api-schemas';
import { z } from 'zod';
import { WORKFLOW_VERSION } from './change-requests/infrastructure/temporal/workflows/version.js';
import { DEFAULT_JUDGE_MODEL, DEFAULT_TRIAGE_MODEL } from './models/core/domain/models.js';
import { grantConfig } from './organization/core/grants/config.js';
import { DEFAULT_DATABASE_POOL_MAX } from './shared/core/domain/database-pool.js';

const unsetWhenEmpty = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    SITE_PORT: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.coerce.number().int().positive().max(65_535).optional(),
    ),
    SITE_ACCESS_KEYS_FILE: unsetWhenEmpty,
    SITE_HOST: z.string().min(1).default('127.0.0.1'),
    SITE_TLS_CERT_FILE: unsetWhenEmpty,
    SITE_TLS_KEY_FILE: unsetWhenEmpty,
    SITE_TLS_CA_FILE: unsetWhenEmpty,
    CLOUDFLARE_ACCOUNT_ID: unsetWhenEmpty,
    CLOUDFLARE_API_TOKEN: unsetWhenEmpty,
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),

    // Log FORMAT, decoupled from NODE_ENV: pretty (human console) vs JSON (the
    // machine-parseable form Alloy lifts `level`/`correlationId` into Loki
    // labels from). Unset = pretty in development, JSON otherwise. Set false to
    // get queryable JSON logs in a dev-mode stack (the e2e stack does this so
    // the C5 chaos drill can assert `logs corr`).
    LOG_PRETTY: z
      .string()
      .optional()
      .transform((v) => (v === undefined ? undefined : v === 'true' || v === '1')),

    DATABASE_URL: z.url(),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(DEFAULT_DATABASE_POOL_MAX),
    REDIS_URL: z.url(),

    TEMPORAL_ADDRESS: z.string().min(1),
    TEMPORAL_NAMESPACE: z.string().min(1).default('default'),
    // One task queue per workflow code version (architecture-review Phase 4):
    // the client starts new workflows here and a worker serves exactly one
    // queue. The default is computed from the code, not sniffed; the explicit
    // override exists for a `worker-prev` finishing old CRs on `rogo-v<N-1>`.
    TEMPORAL_TASK_QUEUE: z
      .string()
      .min(1)
      .default(`rogo-v${String(WORKFLOW_VERSION)}`),
    // The worker process's liveness port (`GET /livez`, see src/worker.ts).
    WORKER_PORT: z.coerce.number().int().positive().max(65_535).default(4501),
    // Internal-only snapshot endpoint; compose never publishes this port.
    API_METRICS_PORT: z.coerce.number().int().positive().max(65_535).default(4502),

    AUTH0_ISSUER: z.url(),
    AUTH0_AUDIENCE: z.string().min(1),

    WEB_ORIGIN: z.url(),
    HEALTH_TOKEN: z.string().min(16, 'HEALTH_TOKEN must be at least 16 characters'),
    // The bench run API's machine token (_plans/post-deploy-bench.md 3.2): `Authorization: Bearer
    // <ROGO_BENCH_TOKEN>` on `/api/dev/bench/runs`, the way rogo-admin starts the post-deploy suites
    // (its per-instance setting holds the same value). Unset, only a person through the api's own
    // auth reaches the routes. Never mounted on production.
    ROGO_BENCH_TOKEN: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()))
      .pipe(z.string().min(16, 'ROGO_BENCH_TOKEN must be at least 16 characters').optional()),

    // DEV-ONLY: when true, /api/* skips Auth0 JWT verification and behaves as
    // if every request came from a fixed dev user. Refused in production.
    AUTH_BYPASS: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),

    ROGO_DEV_GRANTS_FILE: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim())),

    // Filesystem root for this ENVIRONMENT's own runtime state — prompts,
    // fixtures, cr-test seeds, preview keys, the trace trail. `/data/rogo` in
    // docker, `./.rogo-data` locally. Never shared between environments.
    //
    // Clones and worktrees are NOT here; they are under SOURCE_ROOT below.
    DATA_DIR: z.string().min(1).default('/data/rogo'),

    // Where the verification runner keeps Playwright's browsers for every check it runs. The
    // image sets it (apps/api/Dockerfile) to the folder that already holds the Chromium of the
    // locked Playwright; unset, `$DATA_DIR/verification-browsers`.
    PLAYWRIGHT_BROWSERS_PATH: z.string().min(1).optional(),

    // Filesystem root for CODE — every repository's clone and worktrees, laid
    // out as `<customer>/<product>/_repos/<repo>{.git,-worktrees}`
    // (`_plans/repo-managment/folder-structure.md`). Host path == container
    // path, and the api/worker mount one `_repos` per governed product rather
    // than the root itself (D9), so a path means the same thing on both sides.
    //
    // The default is a container path with no host bind behind it, which is
    // what e2e and the unit tests want: they clone `file://` fixtures into a
    // scratch root and never read a governed product.
    SOURCE_ROOT: z.string().min(1).default('/data/rogo/source'),

    // Filesystem root for global prompt templates. In docker the project's
    // `_docs/prompts/` is bind-mounted here read-only; locally it points to
    // the repo's `_docs/prompts/`.
    PROMPT_ROOT: z.string().min(1).default('/data/rogo/prompts'),

    // The Rogo box AS THE DEVELOPER'S OWN `~/.ssh/config` NAMES IT — an alias
    // like `mac01`, or a full host if that is what they type. The VS Code deep
    // link's authority is `ssh-remote+<this>`, verbatim, so it is the same
    // string as their working `code --remote ssh-remote+<this>`: their config
    // supplies HostName, User, Port and IdentityFile, and Rogo overrides none
    // of them. Set it to a bare hostname only if every developer can reach the
    // box under that name with no config entry.
    //
    // No default, deliberately: there is no sane guess. Unset means "no box to
    // SSH into", every VS Code link is null, and the UI renders no button —
    // which is the truth, not a degraded mode. A wrong guess would hand
    // developers a link that hangs on a DNS lookup.
    // _plans/vscode-remote-sessions.md Phase 4.
    ROGO_SSH_HOST: z
      .string()
      .optional()
      .transform((v) => (v !== undefined && v.trim() !== '' ? v.trim() : undefined)),

    // Base URL of this API as reachable FROM THE BOX, e.g. http://localhost:4500.
    //
    // Used for one thing: the dev worktree's `/rogo-verdict` ends with a curl
    // that nudges the reconcile endpoint after pushing, so a delivered step
    // resolves at once instead of waiting up to WEBHOOK_RECONCILE_INTERVAL_MS.
    // It is a nudge, never the delivery — the truth stays the CR branch at
    // origin, and the timer converges either way.
    //
    // Unset ⇒ the curl line is simply omitted. No guessed URL: a wrong one puts
    // a failing command in front of every developer for no gain.
    ROGO_API_URL: z
      .string()
      .optional()
      .transform((v) => {
        if (v === undefined) return;
        // Trailing slashes stripped without a regex: `/\/+$/` is a
        // super-linear backtracking pattern on attacker-shaped input.
        let url = v.trim();
        while (url.endsWith('/')) url = url.slice(0, -1);
        return url === '' ? undefined : url;
      }),

    // SINGLE-USER override: the one unix account every VS Code link SSHes as.
    //
    // On a box with one human — a developer's own machine running the whole
    // stack — the DevUnixAccount table is ceremony: there is nobody to tell
    // apart, and the answer is always the same name. Set this and the per-user
    // lookup is skipped entirely.
    //
    // Do NOT set it on a shared box. It hands EVERY viewer a link that SSHes as
    // this account, which on a multi-developer machine means dropping people
    // into somebody else's home directory and `~/.claude`. There, leave it
    // unset and map each person with `pnpm dev:account map`.
    // _plans/vscode-remote-sessions.md Phase 3.
    ROGO_SSH_USER: z
      .string()
      .optional()
      .transform((v) => (v !== undefined && v.trim() !== '' ? v.trim() : undefined))
      .refine((v) => v === undefined || /^[a-z_][a-z0-9_-]{0,31}$/.test(v), {
        message: 'ROGO_SSH_USER must be a unix account name: [a-z_][a-z0-9_-]{0,31}',
      }),

    // Process umask, as an octal string ("002"). Deliberately has NO default:
    // unset means "leave the OS default alone", which is what every existing
    // deployment wants. It exists for the DATA_DIR host bind-mount, where dev
    // unix accounts share a git group with the api container — without 002
    // every file git writes into a worktree is group-read-only and the dev on
    // the other side of the SSH session cannot commit in it.
    // See _plans/vscode-remote-sessions.md Phase 1.
    ROGO_UMASK: z
      .string()
      .optional()
      .transform((v) => (v !== undefined && v.trim() !== '' ? v.trim() : undefined))
      .refine((v) => v === undefined || /^[0-7]{3,4}$/.test(v), {
        message: 'ROGO_UMASK must be a 3- or 4-digit octal mask, e.g. "002"',
      }),

    // Claude runs on the operator's subscription (llm-provider-design D13, R46);
    // its credential is `CLAUDE_CODE_OAUTH_TOKEN`, read by `buildSubprocessEnv`.
    // The one exception, `ANTHROPIC_API_KEY` (the Max plan's API credits), is
    // read there too, and only while `harnesses.claudeCode.useApiKey` is on —
    // so it is not declared here either.
    //
    // cr:test seeds — the frontier model that judges a checkpoint before it is
    // written. It runs Claude Code on the subscription, like every Claude call.
    SEED_JUDGE_MODEL: z
      .string()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : 'opus')),
    // Subagent fan-out ceilings for every Claude Code subprocess this process
    // spawns (claude-5-prompt-alignment Phase 5.1).
    //
    // Agents run at `bypassPermissions` inside a Temporal activity that expects
    // a bounded run, and Opus 5 delegates readily — without a ceiling one
    // activity can fan out an unbounded tree, each branch spending real money
    // against a heartbeat that only knows the parent is alive. Depth 1 means a
    // subagent cannot spawn its own, which is the shape `_blocks/delegation.md`
    // tells producers to work in; the two must agree.
    //
    // Defaults are the policy, not a guess at the SDK's — the SDK's own
    // defaults are higher and are what this exists to override.
    CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: z.coerce.number().int().min(0).default(1),
    CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: z.coerce.number().int().min(1).default(3),

    // Opt-in flag for the live-LLM smoke test. Off keeps `pnpm check` hermetic.
    LLM_E2E: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),

    // GitHub App credentials. All three must be set together or all unset —
    // partial config refuses to start. Unset = StubGitAuthProvider is wired.
    GITHUB_APP_ID: unsetWhenEmpty,
    // The PEM is delivered base64-encoded so the multi-line key survives
    // single-line env transport (docker env_file / process.env don't preserve
    // real newlines). Decode at parse time. A raw PEM is accepted as-is, so a
    // real-newline value still works — matches probot/get-private-key.
    GITHUB_APP_PRIVATE_KEY: unsetWhenEmpty.transform((v) =>
      v === undefined || v.includes('-----BEGIN') ? v : Buffer.from(v, 'base64').toString('utf8'),
    ),
    GITHUB_APP_INSTALLATION_ID: unsetWhenEmpty,
    // Shared secret for verifying GitHub webhook deliveries (HMAC-SHA256 of the
    // raw body, X-Hub-Signature-256). Optional — when unset, the webhook
    // endpoint returns 501 (feature off). Set the same value on the GitHub App
    // webhook config.
    GITHUB_RELEASE_TARGETS: z.string().optional(),
    GITHUB_WEBHOOK_SECRET: z.string().min(1).optional(),
    // Reconcile timer (git-derived done-ness): every pending step is
    // re-evaluated at its CR branch head this often. REQUIRED and positive —
    // the timer is the convergence guarantee; webhooks and UI actions only
    // wake it early.
    WEBHOOK_RECONCILE_INTERVAL_MS: z.coerce.number().int().positive(),

    // J4 — invariant monitor: periodic sweep that runs the CR invariants over
    // every active CR and emits `invariant.violation` pino lines (Loki-queryable).
    // 0 disables — the default here, so an unset env outside compose stays
    // quiet; docker-compose turns it on (60000) for every dev stack.
    INVARIANT_MONITOR_INTERVAL_MS: z.coerce.number().int().nonnegative().default(0),
    // J4 — Temporal-scheduled invariant monitor: a Schedule ticks this often,
    // starting invariantMonitorWorkflow (survives restarts, observable in Temporal).
    // 0 disables (default). The in-process INVARIANT_MONITOR_INTERVAL_MS is the other mode.
    INVARIANT_MONITOR_SCHEDULE_MS: z.coerce.number().int().nonnegative().default(0),

    // J3 — port-level fault injection policy (JSON array of rules). Unset = off.
    // Parsed + validated in portFaults.ts (fail-loud) and REFUSED in production.
    PORT_FAULT_INJECTION: z.string().optional(),
    // Scripted stand-ins for the subscription harnesses (subscription-fallback
    // D13, the e2e failover spec), and the per-CR session scripts a `scripted`
    // step plays (`ScriptedHeadlessRunner.ts`). Unset = off; REFUSED in production.
    SUBSCRIPTION_STUB: z.string().optional(),

    // The default headless harness (CLAUDE.md "Harnesses and session modes"),
    // and with it the person-worked defaults. Unset = the hermetic Null
    // pipeline. Left as a plain string here on purpose: `readDefaultHarness`
    // (core/assignments/global-default-policy.ts) validates it, so the refusal
    // names the harnesses the capability declaration actually offers rather
    // than a list frozen into this schema. Read by the seed and by the
    // Execution page's "apply the default policy" action.
    ROGO_DEFAULT_HARNESS: z.string().optional(),

    // Phase 6 — event replay window for GET /api/change-requests/:id/events.
    // `since` queries older than this return 400 (P6-D9). Default 24h.
    EVENTS_REPLAY_MAX_AGE_HOURS: z.coerce.number().int().positive().default(24),

    // Phase 6 — Socket.io keepalive tunables.
    SOCKETIO_PING_INTERVAL_MS: z.coerce.number().int().positive().default(25_000),
    SOCKETIO_PING_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),

    // Phase 5b — interactive Agent SDK session resource/resilience limits.
    // Resolved in the wiring layer and INJECTED into the service/bridge (never
    // read inside them) so they stay unit-testable with fake timers.
    //
    // Global cap on concurrently-open interactive sessions per api process.
    // startForTicket throws SessionCapReachedError (→ HTTP 429) at the cap.
    AGENT_SESSION_MAX_CONCURRENT: z.coerce.number().int().positive().default(10),
    // Idle reclaim: if neither the operator nor the agent is active for this
    // long, the bridge emits a terminal idle-timeout error to the room and
    // cancels the session (it stays pending + re-openable). 0 disables.
    AGENT_SESSION_IDLE_TIMEOUT_MS: z.coerce.number().int().nonnegative().default(900_000),
    // Bounded in-memory per-ticket replay backlog, replayed to a single
    // (re)joining socket so a reconnecting client catches up. Oldest dropped
    // past this length.
    AGENT_SESSION_REPLAY_BUFFER: z.coerce.number().int().positive().default(250),

    // B3 — flight recorder ring-buffer capacity per correlationId. Breadcrumbs
    // stay in memory (zero Loki cost) and are flushed to pino only on a trigger.
    FLIGHT_RECORDER_BUFFER: z.coerce.number().int().positive().default(500),

    ROGO_REPLAY_CAPTURE_CR: unsetWhenEmpty,

    // G7 — capture governance. Default-OFF: the agent-turn trace (G1) stores
    // METADATA ONLY (tool name, input field names + sizes, basenames, token
    // counts) — never raw prompt/response/tool-result content. Set true
    // (explicit; dev/e2e set it) to persist full content, still scrubbed of
    // secret-looking values. Default-off so customer repo source / secrets never
    // land in the trace without a deliberate opt-in.
    CAPTURE_AGENT_CONTENT: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    // G7 — retention: a scheduled sweep deletes captured agent turns + their
    // on-disk NDJSON trail older than this many days. 0 disables the sweep.
    AGENT_TRACE_RETENTION_DAYS: z.coerce.number().int().nonnegative().default(30),
    // G7 — sweep interval for the retention reaper. 0 disables (also disabled
    // when AGENT_TRACE_RETENTION_DAYS is 0).
    AGENT_TRACE_SWEEP_INTERVAL_MS: z.coerce.number().int().nonnegative().default(3_600_000),
    // The run record sweeper (_plans/cr-retro/run-analysis-service.md, 4.5): captures every
    // attempt the consumer missed, seals every ended CR, relays the sealed outbox. 0 disables.
    RUN_RECORD_SWEEP_INTERVAL_MS: z.coerce.number().int().nonnegative().default(120_000),
    // How many hours of Loki lines a run record reaches back for — the stack's Loki retention
    // (LOKI_RETENTION_PERIOD): 720 on production, 72 on local, develop and e2e.
    RUN_RECORD_LOG_RETENTION_HOURS: z.coerce.number().int().positive().default(720),
    // How many characters of run record a model analysis may read through its tools (6.3).
    RUN_ANALYSIS_READ_BUDGET: z.coerce.number().int().positive().default(400_000),
    // A pipeline step may ask about earlier runs (`ask_about_runs`, 8.2) — offered to a contract
    // that asks for it, only while on.
    RUN_ASK_TOOL: z.enum(['on', 'off']).default('off'),
    // The run retrospectives' reconciler (_plans/cr-retro/run-retrospective-service.md, 4.4):
    // starts queued retrospectives, automatic ones one at a time, and announces ended ones.
    // 0 disables it.
    RUN_RETROSPECTIVE_RECONCILE_MS: z.coerce.number().int().nonnegative().default(15_000),
    // The run audit sweeper (_plans/cr-retro/run-audit-service.md, 3.4): audits what the
    // `cr.run_record.sealed` consumer missed and finishes a crashed caller's claim, at most 20
    // records a pass. 0 disables it.
    RUN_AUDIT_SWEEP_INTERVAL_MS: z.coerce.number().int().nonnegative().default(120_000),
    // The bot hook dispatcher (_plans/cr-retro/improvement-bot.md, 2.4): posts due deliveries,
    // one pass at a time across processes. 0 disables it.
    BOT_HOOK_DISPATCH_MS: z.coerce.number().int().nonnegative().default(5000),
    // Claude's proposals for a merge conflict with a CR's target branch
    // (_plans/merge-conflict-with-main.md 2.4): the api's loop runs one queued merge conflict a
    // pass, under a lease. 0 disables it.
    BASE_CONFLICT_PROPOSE_MS: z.coerce.number().int().nonnegative().default(5000),
    // The key bot hook secrets are sealed with (AES-256-GCM, 2.2): any string, hashed to 32 bytes.
    // Unset, it is derived from HEALTH_TOKEN — then a new HEALTH_TOKEN makes every hook's secret
    // unreadable, and its hooks must be made again.
    BOT_HOOKS_SECRET_KEY: z.string().min(16).optional(),
    CONNECTOR_SECRET_KEY: z.string().min(16).optional(),
    // Grafana's read-only role on the run audit's views (4.1): `scripts/grafana-role.ts` gives
    // `grafana_rogo_ro` this login at every start, from the entrypoint. Unset: no login.
    GRAFANA_ROGO_RO_PASSWORD: z.string().optional(),

    // The functional area store (_plans/initiatives-and-epics/detailed-design-stage1.md):
    // how often every repository's code map is re-read from its default
    // branch. A push webhook on a default branch refreshes that repository at
    // once either way. 0 disables the timer.
    FUNCTIONAL_AREA_REFRESH_INTERVAL_MS: z.coerce.number().int().nonnegative().default(600_000),

    // Ask (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b): the
    // model a question goes to when its purpose names none, as `<route>/<model>`
    // (the route is a ROGO_PROVIDER_<ID> pair). Unset: every such question
    // answers `no_model` and the form shows no suggestions.
    // Blank is unset, the way every blank in `.env` means "not set" here.
    ROGO_ASK_MODEL: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim())),
    // How long one question may take, repair included.
    ASK_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),

    // Decide (_plans/jev/jev-pilots-implementation.md 2.5): typed questions to a decision model.
    // Which model each purpose asks, and its fallbacks, is its model use (the Model uses page),
    // never env; the route is each one's provider pair — ROGO_PROVIDER_OPENROUTER_URL / _KEY off
    // production, ROGO_PROVIDER_TYPESAFE_URL / _KEY for TypeSafe direct — and without one for the
    // model or a fallback nothing leaves the box.
    // One attempt's bound — and the model-use lookup with the claim, and the completion, each.
    DECIDE_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
    // Calls to a decision model in flight in one process; over it a call abstains and writes no row.
    DECIDE_MAX_IN_FLIGHT: z.coerce.number().int().positive().default(8),
    // The purposes that may act on an answer, comma-separated — and only once purposes.ts holds a
    // threshold for the model that answered. Blank: none acts.
    ROGO_DECIDE_ACT: z
      .string()
      .optional()
      .transform((v) =>
        (v ?? '')
          .split(',')
          .map((name) => name.trim())
          .filter((name) => name !== ''),
      ),

    // G6 — the cross-phase consistency oracle's deterministic checks always run
    // at phase commit. This opt-in adds the SAMPLED LLM "does the implementation
    // satisfy the plan" check. Default off so the credential-free gate stays
    // hermetic; when on, the judge runs Claude Code on the operator's
    // subscription (llm-provider-design D13) and asks for no key.
    CONSISTENCY_ORACLE_LLM: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    // Model for the oracle's LLM judge (kept cheap by default).
    CONSISTENCY_ORACLE_MODEL: z
      .string()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : DEFAULT_JUDGE_MODEL)),

    // K1 — the on-call triage agent's LLM verdict. RETIRED (llm-provider-design
    // D13): it ran on an Anthropic API key, and no such key exists any more.
    // The deterministic heuristic verdict still runs. Declared only because the
    // frozen triage code still reads it; the boot below refuses it on.
    TRIAGE_LLM: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    // Model for the triage verdict (a stronger default than the oracle's —
    // triage is the high-impact multi-step reasoning K1 exists for).
    TRIAGE_MODEL: z
      .string()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : DEFAULT_TRIAGE_MODEL)),
    // K1 — Loki base URL for the triage agent's log-spine evidence tool. Optional:
    // logs are best-effort ENRICHMENT (the durable event log + workflow status are
    // the core evidence), so an unset URL yields an explicit `{available:false}`
    // slice, never a silent default. The docker/e2e stacks set it (http://loki:3100).
    LOKI_URL: z.url().optional(),

    // C4 — record/replay for interactive Agent SDK sessions (deterministic
    // repro of the otherwise-random live LLM). Mutually exclusive, explicit, no
    // silent fallback (the wiring throws if both are set):
    //   RECORD: directory to tee every session's event trace into.
    AGENT_SESSION_RECORD_DIR: z.string().min(1).optional(),
    //   REPLAY: a single trace file to play back instead of calling the SDK.
    AGENT_SESSION_REPLAY: z.string().min(1).optional(),
    //   SCRIPTED: "true" plays every hosted session from a script under
    //   `$DATA_DIR/e2e-scripts/sessions/` (`ScriptedAgentSessionRunner`) — the e2e
    //   stack's conversations. Refused in production; exclusive with the two above.
    AGENT_SESSION_SCRIPTED: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),

    // H1 — record/replay cassettes for the BATCH headless runner
    // (IHeadlessAgentRunner), the VCR pattern keyed by a hash of the run inputs.
    // Mutually exclusive, explicit, fail-loud (wiring throws if both set):
    //   RECORD: directory to tee each run's RunResult cassette into.
    CLAUDE_RUN_RECORD_DIR: z.string().min(1).optional(),
    //   REPLAY: directory of cassettes; a run returns the matching recording
    //   instead of calling the SDK. A miss throws (no silent live fallback).
    CLAUDE_RUN_REPLAY_DIR: z.string().min(1).optional(),
    //   REPLAY pacing: ms to wait before each replayed event. 0 = emit instantly
    //   (deterministic unit tests). A small value (e.g. 250) keeps the session
    //   open long enough for a browser to join the room mid-stream, the way a
    //   real streaming session behaves — used by the interactive-session e2e.
    AGENT_SESSION_REPLAY_DELAY_MS: z.coerce.number().int().nonnegative().default(0),

    // Used by Phase 6 consumers to name themselves uniquely in XREADGROUP —
    // surfaces in `XINFO CONSUMERS rogo:events <group>` when debugging.
    HOSTNAME: z.string().min(1).default('api-1'),

    // Phase 6 (I1) — OpenTelemetry trace spine → Tempo. OFF by default so the
    // credential-free `pnpm check` (fakes) never reaches for a collector; the
    // docker dev + e2e stacks set it on. Explicit flag, no env-sniffing — when
    // off, tracing.ts registers a no-op tracer and every span seam is inert.
    OTEL_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    // OTLP/HTTP traces collector base (e.g. http://tempo:4318). Required when
    // OTEL_ENABLED — enforced at boot below (explicit, fail-loud, no fallback).
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().min(1).optional(),
    // service.name stamped on every span's Resource.
    OTEL_SERVICE_NAME: z.string().min(1).default('rogo-api'),
    // Head sampling ratio (1 = keep everything; right for a dev spine). 0..1.
    OTEL_SAMPLE_RATIO: z.coerce.number().min(0).max(1).default(1),
    // I1/I4 — the deploy/commit SHA tagged on every span (deploy.sha) and
    // persisted on agent runs, so I4 can diff behaviour by deploy.
    // A declared default at the schema boundary (provenance data, not an
    // intent-inferring `??`); docker injects `git rev-parse --short HEAD`.
    DEPLOY_SHA: z.string().min(1).default('unknown'),
    // The compose project this process runs in (`rogo`, `rogo-local`, `rogo-develop`,
    // `rogo-e2e-<n>`, one per e2e shard), stamped on every audit line as `source.stack` so
    // one admin can hold several stacks' records apart (_plans/cr-retro/detailed-design.md §3). Compose sets
    // it from COMPOSE_PROJECT_NAME; a bare process says `unknown`.
    ROGO_STACK: z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/)
      .default('unknown'),
    // Which Rogo instance this is (_plans/deploy-instances.md, 1.3, 3.3): rogo-admin's id and
    // display name for it (`develop`, `prod`, `prod-1`), handed to the containers by the deployer
    // the way DEPLOY_SHA is. Blank reads as unset (compose passes an empty default). Unset, the
    // shell's name is ROGO_STACK and a snapshot of any instance is accepted; set, a snapshot naming
    // another instance is refused (`instance_mismatch`).
    ROGO_INSTANCE_ID: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()))
      .pipe(z.string().max(128).optional()),
    ROGO_INSTANCE_NAME: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()))
      .pipe(
        z
          .string()
          .regex(/^[a-z][a-z0-9-]{0,63}$/)
          .optional(),
      ),
    // The deployment snapshot rogo-admin's agent writes onto the box (_plans/deploy-instances.md,
    // 3.2): `_<instance>/admin/deployment.json`, its directory bound read-only into the api at
    // /run/rogo/admin. Read by `GET /api/deployment`; never fetched — an instance holds no address
    // of the admin. No file is a valid state (`status: unavailable`, reason `no_snapshot`).
    ROGO_DEPLOYMENT_FILE: z.string().min(1).default('/run/rogo/admin/deployment.json'),
    // A snapshot whose `written_at` is older than this is stale: its rows are listed, no
    // comparison is claimed. 3× the admin's auto-deploy loop interval (AUTO_DEPLOY_INTERVAL_MS,
    // 60 s, rogo-admin src/deploys/core/loops.ts), which rewrites every deployed instance's
    // snapshot on each pass.
    ROGO_DEPLOYMENT_STALE_SECONDS: z.coerce.number().int().positive().default(180),
    // The leftover reaper in the worker (box-disk-maintenance 5.9, 5.10;
    // settings/workflow.ts): removes what an ended change request of this stack left behind.
    // delete | report-only (logs, removes nothing).
    CR_REAPER_MODE: z.enum(['delete', 'report-only']).default('delete'),
    // Days a failed CR's leftovers are kept, from its failure. 0 keeps them all.
    CR_REAPER_FAILED_GRACE_DAYS: z.coerce.number().int().nonnegative().default(7),
    // Between two passes; 0 disables the reaper.
    CR_REAPER_INTERVAL_MS: z.coerce.number().int().nonnegative().default(3_600_000),
    // Clean up after force-killed CRs (row active, workflow closed).
    CR_REAPER_FORCE_KILLED: z.enum(['on', 'off']).default('on'),

    // Intake Phase 4 — similarity backend. EXPLICIT choice, no env-sniffing:
    // `pgvector` is the production path (needs VOYAGE_API_KEY, enforced at
    // boot below); `lexical` is the in-process token-overlap substitute the
    // tests, dev fakes, and hermetic e2e stack set deliberately.
    SIMILARITY_ADAPTER: z.enum(['pgvector', 'lexical']).default('lexical'),
    // Attachments (_plans/target-chat-and-attachments.md, 1.3): a file nothing links to may hold
    // customer data nobody keeps, so it is swept after this many hours. 0 on either disables the
    // sweep.
    ATTACHMENT_SWEEP_INTERVAL_MS: z.coerce.number().int().nonnegative().default(3_600_000),
    ATTACHMENT_UNREFERENCED_RETENTION_HOURS: z.coerce.number().int().nonnegative().default(24),
    // Target chat (_plans/target-chat-and-attachments.md, 3.6): a conversation with no message for
    // this long is closed, its session slot and its folder freed. 0 on either disables the sweep.
    TARGET_CHAT_IDLE_MINUTES: z.coerce.number().int().nonnegative().default(30),
    TARGET_CHAT_SWEEP_INTERVAL_MS: z.coerce.number().int().nonnegative().default(60_000),

    // Voyage AI credential for the embeddings behind the pgvector adapter.
    // Required iff SIMILARITY_ADAPTER=pgvector (enforced at boot below). No
    // `.min(1)`: docker compose passes it as an empty string when unset, and
    // "" must read as "not set" rather than a boot failure, the way every
    // blank in `.env` reads here.
    VOYAGE_API_KEY: z
      .string()
      .optional()
      .transform((v) => (v !== undefined && v.length > 0 ? v : undefined)),

    // K1 triage: a CR silent (no event) longer than this, while NOT
    // terminal/parked, reads as "stuck".
    TRIAGE_STALE_THRESHOLD_MS: z.coerce.number().int().positive().default(600_000),

    // What is in flight (_plans/initiatives-and-epics/detailed-design-stage3.md,
    // 6a "Env"): when PipelineView calls a change request stuck, and how the
    // Dashboard colours a wait. A running headless step with no model turn or
    // tool call for QUIET is stuck (as TRIAGE_STALE_THRESHOLD_MS); a scheduled
    // step no worker started for NOT_PICKED_UP is stuck.
    IN_FLIGHT_QUIET_AFTER_MS: z.coerce.number().int().positive().default(600_000),
    IN_FLIGHT_NOT_PICKED_UP_AFTER_MS: z.coerce.number().int().positive().default(120_000),
    // The period the Done filter's "Today" covers.
    IN_FLIGHT_DONE_WINDOW_MS: z.coerce.number().int().positive().default(86_400_000),
    // A wait on a person turns amber after LATE and red after OVERDUE; a
    // pause older than OVERDUE is listed under Stuck.
    IN_FLIGHT_WAIT_LATE_MS: z.coerce.number().int().positive().default(86_400_000),
    IN_FLIGHT_WAIT_OVERDUE_MS: z.coerce.number().int().positive().default(259_200_000),

    // The Dispatcher (_plans/initiatives-and-epics/detailed-design-stage4.md, "Env"). SWEEP: how
    // often every customer is evaluated besides events (0: no sweep). JUDGE_MAX_PER_DAY: model
    // judgements per customer per day. JUDGE_RETRY_MS: when a failed judgement is asked again,
    // once. MAX_STARTS_PER_HOUR: starts per customer per hour before the rest become suggestions.
    // ACTED_WINDOW_MS: how far back its log on the Dashboard reaches. CHECK_FETCH_MS: the fetch's
    // deadline, for the inputs check and for each repository the sweep fetches. FETCH_MS: how old
    // a repository's last fetch may be before the sweep fetches it again.
    DISPATCH_SWEEP_MS: z.coerce.number().int().nonnegative().default(60_000),
    DISPATCH_JUDGE_MAX_PER_DAY: z.coerce.number().int().nonnegative().default(50),
    // Overlap scores asked per customer per UTC day, failed asks included (`dispatcher.scoreMaxPerDay`).
    DISPATCH_SCORE_MAX_PER_DAY: z.coerce.number().int().nonnegative().default(50),
    DISPATCH_OVERLAP_CHURN_FRESHNESS_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .max(604_800_000)
      .default(86_400_000),
    DISPATCH_JUDGE_RETRY_MS: z.coerce.number().int().positive().default(900_000),
    DISPATCH_MAX_STARTS_PER_HOUR: z.coerce.number().int().nonnegative().default(10),
    DISPATCH_MAX_INTERRUPT_RESUMES: z.coerce.number().int().nonnegative().default(2),
    DISPATCH_ACTED_WINDOW_MS: z.coerce.number().int().positive().default(86_400_000),
    DISPATCH_CHECK_FETCH_MS: z.coerce.number().int().positive().default(5000),
    DISPATCH_FETCH_MS: z.coerce.number().int().positive().default(60_000),
  })
  .refine(
    (e) => {
      const set = [e.GITHUB_APP_ID, e.GITHUB_APP_PRIVATE_KEY, e.GITHUB_APP_INSTALLATION_ID].filter(
        (v) => v !== undefined,
      ).length;
      return set === 0 || set === 3;
    },
    {
      message:
        'GitHub App config is partial. Set all of GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_APP_INSTALLATION_ID or none.',
      path: ['GITHUB_APP_ID'],
    },
  )
  .refine(
    (e) => {
      const set = [e.SITE_TLS_CERT_FILE, e.SITE_TLS_KEY_FILE, e.SITE_TLS_CA_FILE].filter(
        (v) => v !== undefined,
      ).length;
      return set === 0 || (set === 3 && e.SITE_PORT !== undefined);
    },
    {
      message:
        'The site listener config is partial. Set all of SITE_PORT, SITE_TLS_CERT_FILE, SITE_TLS_KEY_FILE, SITE_TLS_CA_FILE or none.',
      path: ['SITE_PORT'],
    },
  )
  .refine((e) => e.NODE_ENV !== 'production' || !e.SITE_ACCESS_KEYS_FILE, {
    message: 'Local access keys are disabled in production',
    path: ['SITE_ACCESS_KEYS_FILE'],
  })
  .and(grantConfig);

export type Env = z.infer<typeof envSchema>;

// The boot: parse `source` and refuse a misconfiguration — each refusal one or more lines on
// stderr, then `process.exit(1)`. Run once below on `process.env`; a spec runs it on its own
// environment without re-importing this module.
export function bootEnv(source: NodeJS.ProcessEnv): Env {
  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    // biome-ignore lint/suspicious/noConsole: bootstrap failure — logger not yet wired
    console.error('Invalid environment configuration:');
    for (const line of schemaIssueLines(parsed.error, { root: '', prefix: '  ' })) {
      // biome-ignore lint/suspicious/noConsole: bootstrap failure — logger not yet wired
      console.error(line);
    }
    process.exit(1);
  }

  const env = parsed.data;

  if (env.AUTH_BYPASS && env.NODE_ENV === 'production') {
    // biome-ignore lint/suspicious/noConsole: bootstrap failure — logger not yet wired
    console.error('AUTH_BYPASS is set in NODE_ENV=production — refusing to start.');
    process.exit(1);
  }

  if (env.ROGO_DEV_GRANTS_FILE !== undefined && env.NODE_ENV === 'production') {
    // biome-ignore lint/suspicious/noConsole: bootstrap failure — logger not yet wired
    console.error('ROGO_DEV_GRANTS_FILE is set in NODE_ENV=production — refusing to start.');
    process.exit(1);
  }

  // I1 — enabling the trace spine without telling it where to export is a
  // misconfiguration, not something to silently no-op (no fallback). Fail at boot.
  if (env.OTEL_ENABLED && !env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    // biome-ignore lint/suspicious/noConsole: bootstrap failure — logger not yet wired
    console.error('OTEL_ENABLED=true requires OTEL_EXPORTER_OTLP_ENDPOINT — refusing to start.');
    process.exit(1);
  }

  // K1 — the triage LLM verdict is retired (llm-provider-design D13): it ran on
  // an Anthropic API key, and Claude runs on the subscription only. Turning it
  // on is refused at boot rather than ignored, so nobody believes it runs. The
  // frozen triage code is not edited; the heuristic verdict stands.
  if (env.TRIAGE_LLM) {
    // biome-ignore lint/suspicious/noConsole: bootstrap failure — logger not yet wired
    console.error(
      'TRIAGE_LLM is retired: the triage LLM step ran on an Anthropic API key, and Claude runs on the subscription only (llm-provider-design D13). Unset TRIAGE_LLM — refusing to start.',
    );
    process.exit(1);
  }

  // Intake Phase 4 — the pgvector similarity path embeds through Voyage. No
  // credential means no index: fail at boot rather than silently falling back
  // to the lexical adapter behind the operator's back.
  if (env.SIMILARITY_ADAPTER === 'pgvector' && !env.VOYAGE_API_KEY) {
    // biome-ignore lint/suspicious/noConsole: bootstrap failure — logger not yet wired
    console.error('SIMILARITY_ADAPTER=pgvector requires VOYAGE_API_KEY — refusing to start.');
    process.exit(1);
  }

  return env;
}

export const env = bootEnv(process.env);
