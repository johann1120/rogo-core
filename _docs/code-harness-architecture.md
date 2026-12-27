# Code harness architecture

A **harness** is the program that runs the agent loop for a step: Claude Code, DeepSeek Harness
(dsh), the next one. This is the shape every harness fits, where its pieces live, how one run is
configured and spawned, what it may and may not touch, and what adding the next one costs.

Where harnesses sit in the wider agent system (modes, profiles, the factory, the ports):
`_docs/mvp_design_agent_system.md` §4. The rules a change here is held to:
`arch.code-harness` (`_rogo/architecture/code-harness-architecture.md`) and the standard
`std.harness-runtimes-and-launch-profiles` beside it.

## The one rule

**Nothing exists because of a harness except its own five parts.** No host folder, no bind mount,
no compose line, no deploy step, no operator env beyond a credential, no branch on a harness id
outside the harness's own adapter folder. Everything else works from the harness's *declaration*.

Five harnesses are declared today.

| id | `displayName` | Modes | Efforts | Credential | Model access | Priced |
|---|---|---|---|---|---|---|
| `claude_code` | Claude Code | headless · auto_session · user_session | low…max | subscription; `ANTHROPIC_API_KEY` for the uses `harnesses.claudeCode.useApiKey` switches to it | its own (Anthropic) | yes |
| `dsh` | DeepSeek Harness | headless · auto_session · user_session | every rung, none … max (the model entry says which) | api_key, none | a model entry on a provider | no |
| `codex` | Codex | headless · auto_session (a step-in's chat only) | low…max | subscription (the operator's ChatGPT plan) | its own (OpenAI) | no — a plan's quota |
| `grok` | Grok | headless · auto_session (a step-in's chat only) | low…xhigh | subscription (the operator's SuperGrok plan) | its own (xAI) | no — a plan's quota |
| `none` | No model | — | — | — | — | — |

`headless` on Claude Code runs on the operator's subscription (`headless-claude-*`), and only
where an assignment names it. On a rig the headless default is the Claude ⇄ GPT pair: Claude
Code on Opus and Codex on GPT-6.1 Sol, each the other's subscription fallback (`claudeChain` /
`gptChain` in `global-default-policy.ts`, the table in `subscription-chain-policy.ts`). `modelApis: []` means two
different things and `ownsModelAccess(caps)` tells them apart by the modes: with modes declared
(`claude_code`, `codex`, `grok`) it is "owns its own model access", with none (`none`) it is "runs
no model at all".

## Subscription harnesses

`claude_code`, `codex` and `grok` own their model access and sign in with the operator's plan
(`subscription`). Each runs headless behind the **`SubscriptionGate`**
(`models/infrastructure/agents/subscriptions/SubscriptionGate.ts`), registered in place of its runner,
so every headless caller passes through it. Codex runs headless as the GPT half of the default
pair and as Claude's fallback; Grok runs only where an agent names it.

**The chain.** An agent names a main profile and up to two subscription fallbacks
(`subscriptionFallbacks`: profile + effort each), e.g. Claude Opus xhigh → GPT-6.1 Sol medium.
Each link runs on its own profile's model, caps and effort. Review assurance levels never raise the configured effort of the primary agent or its fallbacks.
An agent's `fast` setting (off by default, separate from effort) asks for a harness's faster speed on every link that has one: Codex runs at its Fast service tier, which uses more of the plan; a harness without one ignores it. It is part of the agent's name (`…-medium-fast`).

**Choosing a link** (`chooseLinks`, `models/core/domain/subscriptions/choose-link.ts`). Before a run,
each link in order is passed over, named on the step, when:

| Reason | When |
|---|---|
| `disabled` / `needs_login` | the subscription is off on the Subscriptions page, or its harness has no login on this box |
| `cooldown` | it is cooling down (below), for the whole plan or this model |
| `low_usage` | its usage left is at or below `minPercentLeft` (default 10 %) — the last link too |
| `same_family_as_producer` | an L3 review, and the link is the producer's family (D9): it parks rather than review its own lineage |
| `not_read_only` | a look-only run on a `checked` harness with no copy of the worktree (below) |
| `busy` | no free slot: the next usable link runs |

The first usable link with a free slot runs. When every usable link is busy the run waits up to
5 min (`SLOT_WAIT_MS`), then parks `all_busy`; with none usable it parks at once, naming every
link. Resume chooses again.

**Slots.** Each environment counts its own runs by lease, at most `maxConcurrent` per subscription
(default 6, max 16), renewed while the run lives. Keep Codex at 1: its refresh token works once,
and two runs refreshing it at once log one out.

**Failing over mid-run.** A run that fails with a class another plan could answer — `exhausted`,
`rate_limited`, `unreachable`, `server_error`, `timeout`, `auth` — **before any submit was
accepted** moves on: the subscription cools down, the failed attempt is filed as its own session,
a writing step's worktree and draft are put back, and the next link starts fresh. With less than
12 min (`MIN_RESTART_MS`) of the attempt left it parks instead, naming the next link. Never a
failover: a bad request, a cap, a cancel, an accepted submit, an unclassed error.

**Cooldowns and usage.** `exhausted` cools down until the plan's reset (60 min when unknown),
`rate_limited` 2 min, unavailable 5 min, `auth` until the operator logs in again and clears it;
paid overage counts as exhausted. Usage is read after every run, and again before a run when the
snapshot is older than 10 min.

**Look-only runs: `held` or `checked`.** A step whose contract permits no writing tool (a review,
a triage, the plan) is look-only. The declaration's `readOnly` says how it is kept from writing:

- `held` — the harness's own surface holds it: Claude Code (`tools`), dsh (`read-only` sandbox,
  no shell plugin), Grok (tool allowlist). `none` runs no model and declares `held`.
- `checked` — Codex. Its sandbox cannot start under Docker's seccomp, so the run is held by what
  it is launched with, and Rogo checks what it left:
  - a look-only run (`LaunchRun.lookOnly`, no writing tool permitted) is launched in session mode
    `read-only` with no shell (`features.shell_tool: false`) and no script tool: the pinned model
    catalog gives every model `tool_mode: "code_mode_only"`, which no feature key overrides, so the
    launch writes the catalog into the run's temp directory with `tool_mode: "direct"` and names it
    in `model_catalog_json` (`lookOnlyCatalog`, `codex/launch-profile.ts`). Web search, apps,
    agents and images are off with it. The run then has nothing that executes a command or
    evaluates text it read;
  - it reads through Rogo's tools. A run permitted `Read`, `Grep` or `Glob` on a harness with no
    tool of its own for one of them is handed `read_file`, `search_files` and `list_files`
    (`shared/features/agent-tools/`, mounted where the launch is built: `sessionToolsFor`,
    `harnesses/acp/AcpSession.ts`, by `needsWorkingTreeTools`,
    `core/ports/working-tree-tools.ts`). They read the run's working directory only: repository
    paths, no path or symlink outside it, ignored and build output left out unless asked by path,
    paged, and a regular expression bounded so one call cannot run away. No contract names them,
    so every look-only caller gets them: the reviews, the triages, the claim verifier, request
    intake, the step-in chat, run analysis, the target chat, the merge-resolution proposer;
  - the executor hands a look-only step whose agent has a `checked` link a copy of the CR
    worktree (`lookOnlyCopy`);
  - the gate opens one copy per such link that runs (`IGitService.openLookOnlyCopy`):
    `<crKey>.look-only/<id>/` beside the worktree, the worktree's content now (tracked, untracked,
    staged; not ignored files), sharing the clone's objects, its branches, tags and remote-tracking
    refs, no remote — about 1 s to open;
  - Codex runs there, told the step is look-only;
  - however the run ends, the gate reads what changed and removes the copy before the attempt is
    filed, the lease released or the next link started. A write is logged
    (`subscription.look_only_write`), carried on the run record (`lookOnlyWrite`) and shown on the
    step ("Codex changed 2 files on a look-only step; thrown away"); the verdict stands;
  - a copy that cannot be opened or read fails the step — never a failover. `removeWorktree`
    sweeps any copy a crash left.
  - A run with no copy (a feature's headless run, the headless intake) skips a `checked` link.
- **Not covered by the copy:** a write outside it (an absolute path into the CR worktree or
  `$DATA_DIR`, the network); reads anywhere under `$DATA_DIR` (other worktrees, the logins, the
  CR worktree's env file) — the developer step has both exposures already; ignored files written
  in the copy (not reported); and a sibling's `run_check` halfway through when the copy is made
  leaves its passing write in it. A look-only Codex run has no shell to run the repo's scripts
  with: `run_check` runs them in the CR worktree.
- **Seen if it comes back.** A shell call or a script cell on a look-only run is a turn flag of
  its own, `look_only_execution`, counted in the run's `flagged` total and shown on the step
  (`trace/auditTurns.ts`). A call the headless policy refused is not one. Codex's script cells are
  read off its rollout (`scriptCallsOfRollout`), because codex-acp reports only the calls made from
  inside one (their id starts `exec-`). A harness upgrade that brings a shell or a script tool back
  is seen on the first run.

**Two consequences of one Codex slot.**

- Two GPT runs at once — two CRs' reviews, say: Codex takes one, the other falls back (`busy`).
- An L3 review of a Claude producer on a GPT agent has only its Codex link (D9): when the slot is
  held, it waits 5 min and parks `all_busy`. A round runs one reviewer per level, so a design gate no
  longer needs several GPT slots at once; before the concern lenses were removed
  an L2 or L3 round with
  GPT on every lens did, and one lens ran while the others fell back or parked.

**Where to see it.**

- The step panel: "ran on Codex — Claude Code: busy: no free slot" and any look-only write.
- The Subscriptions page: status, login, percent left per window, slots and limits; this month on
  the plans — each plan's value against its monthly price, each model's $ per 1M tokens, cache-hit
  rate and cache savings (API-equivalent, from `run_insights.v_plan_month`; each session counted
  against the subscription its link ran on, `agent_sessions.subscription_id`).
- System status: a non-blocking `subscriptions` check.
- Logs: `pnpm logs grep subscription.` — `skip`, `all_busy`, `failover`, `cooldown`,
  `look_only_copy`, `look_only_write`.

Verified live on local, 2026-10-03:
- **Main links:** design on Claude, GPT's reviews and plan in copies (0 writes, none left).
- **`busy`:** three L2 lenses (since removed) on Claude while Codex held its slot.
- **L3 with Codex off:** parked naming `disabled` and `same_family_as_producer`.

## Five parts

Every harness has exactly these, and nothing else.

| # | Part | Where |
|---|---|---|
| 1 | **Id** — the closed set, written once | `harnessIdSchema` in `packages/api-schemas/src/agent-execution/agent.ts`; `HarnessId` in core is inferred from it |
| 2 | **Declaration** — modes, efforts, fast, authModes, modelApis, usdMetered, family, readOnly, concurrencyNote, displayName | `CAPABILITIES` in `apps/api/src/agent-execution/core/domain/execution-profile.ts` |
| 3 | **Catalog entries** — its legal profiles | `apps/api/src/agent-execution/core/domain/profile-catalog.ts` |
| 4 | **Runtime** — a pinned package, when it ships one | `harness-runtimes/<id>/` |
| 5 | **Adapter** — a launch profile (ACP) or SDK adapters (Claude Code), plus a user-session launcher | `apps/api/src/agent-execution/infrastructure/agents/harnesses/<folder>/` (`claude-code/`, `dsh/`, `codex/`, `grok/`) |

An import-time loop over `harnessIdSchema.options` demands a declaration for every id, so part 1
without part 2 fails at boot naming the id. Parts 4–5 and the composition root
(`infrastructure/wiring.ts`) are the only code that knows a harness by name; core validates
against 2–3; the executor, engine, seed, web, schemas, compose files and the deploy recipe work
from the declaration.

**Three folders under `harnesses/` are not harnesses.** `harnesses/acp/` is the shared ACP session
written once for every ACP harness; `harnesses/record-replay/` wraps the *ports*, so a
cassette is a cassette whichever harness recorded it; and `harnesses/scripted/` wraps the session
runner port too: the scripted session runner the e2e stack plays hosted-session turns from
(`AGENT_SESSION_SCRIPTED`, refused in production). They sit there for proximity.

## The boundary: ACP

Every spawned harness is driven over the **Agent Client Protocol** (JSON-RPC on stdio,
`@agentclientprotocol/sdk`) by one shared adapter. A harness contributes a *launch profile*, not a
session implementation. Claude Code is the exception and keeps its SDK adapters: they work, they
run in-process, and ACP is how the *next* harness comes in rather than a rewrite of the first.

| File | Job |
|---|---|
| `harnesses/acp/launch-profile.ts` | the contract a harness folder fulfils — command, args, env, per-run files, config options, tool-name map, `resume`/`close` capability, state dir, provider |
| `harnesses/acp/AcpClient.ts` | spawn, `initialize`, `session/new` or resume, `set_config_option`, prompt, cancel, close, temp dir removed |
| `harnesses/acp/AcpSession.ts` | `auto_session`: the event stream, the permission round-trip, the parked owner question, one prompt at a time, the turn cap (tool calls per prompt, `sessions.maxToolCalls`; a capped prompt ends as Claude's does, `error_max_turns`, and the session stays open) |
| `harnesses/acp/AcpHeadlessRunner.ts` | `headless`: the auto-answering permission policy, the turn cap (tool calls, `harnesses.headless.maxToolCalls`), the usage fold, `harness.run.error` |
| `harnesses/acp/SessionToolHttpHost.ts` | Rogo's session tools, served to the harness over MCP |
| `harnesses/acp/fold.ts` | one fold of the update stream, both runners |
| `harnesses/dsh/launch-profile.ts` | dsh over ACP: `dsh --profile acp`, the per-run `run.yml` patch, the tool-name map |
| `harnesses/codex/launch-profile.ts` | Codex over ACP (`codex-acp`): `CODEX_HOME`, Rogo's MCP server in its config (`mcpInConfig`), the rollout file read for usage and the recorded session |
| `harnesses/grok/launch-profile.ts` | Grok over ACP (`grok agent stdio`): `GROK_HOME`, the read-only tool allowlist sent as `session/new` `_meta`, the instructions at the head of the first prompt |

What the wire gives and what the profile is left to say:

| Rogo needs | ACP | Left to the launch profile |
|---|---|---|
| open / prompt / cancel / close | baseline | — |
| resume after idle reclaim | `session/load` or `session/resume`, whichever the harness declares | which |
| permission asks to the UI | `session/request_permission` | — |
| Rogo's tools in the loop | `mcpServers` → the loopback MCP host: the session's own server, and in a hosted conversation one more per mounted Rogo toolset (`rogo-cr`, `rogo-work`, `rogo`, `rogo-ops`), each with its own token | a `mcpInConfig` profile (Codex) refuses a hosted session with toolsets |
| model, effort, fast | `session/set_config_option`, where advertised | which option ids |
| permissionMode, tools, systemPromptAppend, settingSources | no field | a flag, env, a patch, or a file in the run's temp dir |
| maxTurns | Rogo counts `tool_call` updates and cancels at the cap — the harness's `turnCapUnit` is `tool_calls`, so the cap is `harnesses.headless.maxToolCalls` (headless) or `sessions.maxToolCalls` (hosted) | — |
| usage, cost | `usage_update` where sent; otherwise "not priced" | — |

An option the agent does not advertise is **skipped with a log line, never a failure** — dsh on a
route that declares no effort levels has no `reasoning_effort` at all.

### Several servers, and the sender of each turn

A hosted session can mount Rogo's toolsets beside its own tools (`AgentSessionParams.toolsets`):
Claude Code gets one in-process server per toolset
(`buildSdkMcpServers`), an ACP session registers each on the loopback host and auto-allows their
wire names only. The toolsets act for a person, and in a shared room for the person who sent the
message the model is answering: a message carries its sender (`sendUserMessage(text, priority,
{ by })`), and the harness tells it (`params.onMessageConsumed`) when it takes the message up — ACP
as it runs that prompt, Claude Code as the SDK pulls it from its input queue (a `now` steer
included). The host records it (`ConversationCallers`), and the tool guard reads it on every call.
A headless run mounts no toolsets (`RunParams` has none).

An act among them is a card a person approves (11 A2): its tool waits for the click inside the
call. Two host bindings carry that (`SessionToolContext`): `beginWaiting({ kind: 'approval', refId })`
makes the session say it waits on the card (`waitingOn`) until the tool returns, and
`callCeilingMs` says how long the harness's MCP client waits for one call, so the tool answers
`pending` before the client gives up. An ACP harness declares it in its launch profile
(`mcpToolTimeoutMs`; dsh 60 s, Codex 360 s; absent, the MCP SDK's 60 s); Claude Code's in-process
tools have none.

### The submit gate is the handler's first lines

There is no `PreToolUse` seam. The two gates Rogo has — a contract's `submit_*`
(`change-requests/core/structured-contract/build-config.ts`, `gateSubmit()`) and `submit_assessment`
(`change-requests/core/intake/assessment/tools.ts`) — are the first lines of their own handlers, and a thrown
error becomes the `isError` tool result the model self-repairs from. One mechanism for every
harness, Claude Code included.

## Rogo's configuration surface

Three things, all harness-neutral. A harness's *native* configuration is written per run and never
tracked, never mounted, never hand-maintained.

- **Profiles** — the catalog. `mode + harness + model + effort + caps + credential`, legal by
  construction, refused at module load if not.
- **Providers** — `ROGO_PROVIDER_<ID>_URL` and `ROGO_PROVIDER_<ID>_KEY`, one pair per route; the
  URL fills an empty provider row once, when the api starts, and a run's route is resolved from
  the provider and entry rows (`models/core/domain/providers/route.ts`). A model id `<provider>/<model>` names the route before its first slash. No
  `_KEY` means an unauthenticated route (authMode `none`). Every route is OpenAI-compatible, so
  the protocol is not configuration; a route with another protocol would be a
  `ROGO_PROVIDER_<ID>_API` var, not a file. A harness that owns its model access takes its
  credential directly (`CLAUDE_CODE_OAUTH_TOKEN`) and touches no route.
- **Default harness** — `ROGO_DEFAULT_HARNESS`, an operator statement, never inferred. `dsh` or
  unset (unset = Null, which is what the automated gates run).

The credential reaches a child process by exactly one path: the adapter strips **every**
`ROGO_PROVIDER_*_KEY` from the parent environment and sets back only the one its route names, so
a run can never pick a credential by precedence.

## One run

1. The executor resolves the step's execution profile — model, effort, caps, permission mode,
   credential, context window. Nothing about *how* a run executes is invented in code.
2. The shared adapter computes a `LaunchRun` and asks the launch profile for the binary, the args,
   the env and the files.
3. The files are written into a **temp directory for this run alone** — the provider block
   narrowed to the one route, the model, the session root, the persona, telemetry off.
4. The child is spawned with a scrubbed environment carrying exactly one credential, and driven
   over ACP.
5. The temp directory is removed. Nothing is edited in place; nothing outlives the run but the
   session store.

## The session tool host

`agent-execution/core/ports/session-tools.ts` is an in-process contract: `emitEvent` pushes onto the session's
queue and `awaitOwnerAnswer` parks on a promise until a person answers in the UI — minutes, or
hours. A spawned harness reaches those handlers across a process boundary, so they are served over
MCP:

- **Loopback HTTP, hosted by the process that owns the session** — the api for `auto_session`, the
  worker for `headless`. Not a stdio child: a child cannot close over the live session, so it
  could only proxy back.
- **One listener per process**, not per session.
- **One unguessable path and a 32-byte bearer token per session**, minted at register time, handed
  to the harness in its `mcpServers` entry, compared in constant time, dying with the session.
  Anything else is answered `404` — there is nothing to enumerate.
- Tools arrive at the model as `mcp__<server>__<tool>`, which is what `allowedTools` names.
- A step's run tools (`_docs/mvp_architecture.md` → "A step's tools") are served on the step's own
  contract server beside its submit tool, their wire names added to `allowedTools`; every result is
  held to the harness's `toolResultChars` (50 000 on every model harness) by the pager.

### The park contract

`awaitOwnerAnswer` **blocks**, exactly as it always did, and returns the answers in the tool
result. Only when the session is closed or idle-reclaimed while a call is parked does it resolve
`pending` with the open question ids. On resume, Rogo's first prompt names the ids that now have
answers and the model calls the tool again.

`OwnerAnswer` is therefore a discriminated union —
`{ pending: false; answers } | { pending: true; questionIds }` — and **every host resolves a
parked ask the same way**: `AcpSession`, `ClaudeSdkInteractiveSession`, `FakeAgentSessionRunner`
and the recorded runner. The parked call is Rogo's state, not the harness's; `session/load` will
not repair it.

Headless never parks inside a run — its `awaitOwnerAnswer` rejects correctively — so the worker's
host has no such path. A person can stop it from outside: a **step-in**
leaves a request on the run's intervention in the CR store
(`CrStoreRunInterventions`, `change-requests/core/step-in/cr-store-run-interventions.ts`), the runner stops at the next point where no tool call is pending
(`RunIntervention.shouldStop()`, never after an accepted submit) and returns
`stopReason: 'stepped_in'`; the record closes `stepped_in`, nothing is delivered, and the change
request waits as `stepped_in` until the person carries it on.

A run of an activity enabled to ask the person (`workflow.askPerson.activities`, frozen per change
request) is offered `ask_person` instead
(`ActivityHost.personAsk: 'end_attempt'`, never `ownerDialogue`, so the audit still says
`headless`): the items go through the rules and the `ask_judge` assignment's judge (one that
cannot answer lets them through "not checked"), the run is told to end its turn, the host sends
no follow-up and ends the run, and 01's driver ends the drive `asked` — the anchor kept. The model
agent opens an `ask` ticket on the step's slot and returns `waiting` with the ask; the workflow
waits for `answerAsk` on the step key (marker `step-asks-person`), then runs the step again with
`answerTo`, which resumes the session with the answers through 04's `continueRun` (or starts
fresh with `## Answers from the person` when the resume is refused). A hosted run asks the same
way in its session (`in_session`): the items are a question set awaited through
`awaitOwnerAnswer`, with no ticket and no workflow wait.

## Runtimes, the image, the box

```
harness-runtimes/                 installed, never imported, never mounted
  README.md                       the contract, and the two commands
  dsh/  package.json  pnpm-workspace.yaml  pnpm-lock.yaml  install.sh  .gitignore
  codex/  (same five)             `@agentclientprotocol/codex-acp` + `@openai/codex`, pinned
  grok/   (same five)             `@xai-official/grok`, pinned
```

- **Each folder is its own pnpm root, deliberately.** The repo workspace globs `apps/*` and
  `packages/*`; a harness's tree — `node-pty`, `koffi`, a vendored model runtime — never enters
  the api's dependency graph or its lockfile. Native builds it needs are declared in its own
  `pnpm-workspace.yaml` `allowBuilds`. No root pnpm policy reaches across that boundary, so a pin
  is exact and a bump is a deliberate edit to one folder — which is the intended review point.
- **`install.sh`, when present, does what `pnpm install` cannot** and reaches no network, no
  provider, no credential. dsh's is one dry boot of its shipped `acp` profile
  (`--dump-config`), so a broken install fails the image build rather than the first activity.
  Codex's runs `codex-acp --version` and `codex --version` against a throwaway `CODEX_HOME`;
  Grok's decompresses the platform package's `bin/grok.br` (the package ships it brotli-packed and
  its own postinstall is not allowed to run) and runs `grok --no-auto-update --version`. An
  install-time smoke that can fail on a flaky route would make `docker build` flaky.
- **Two commands, split on purpose.** `pnpm harnesses:verify` (`--frozen-lockfile
  --lockfile-only`, sub-second, no network) runs inside `pnpm check`, so a pin that does not
  resolve fails the inner loop. `pnpm harnesses:install` is **explicit** — called by the image's
  generic stage and for a host-run api. It is deliberately not a `postinstall`: both Dockerfiles
  run a root `pnpm install` before any source is copied, so a `postinstall` would build `node-pty`
  and `koffi` in the web image and on every developer and CI install.
- **The image stage is generic**: copy `harness-runtimes/`, then for each folder
  `pnpm install --frozen-lockfile` and `./install.sh` if present. No hand-written per-harness
  block.
- **Discovery is one marker walk, never a level count.** `agent-execution/infrastructure/agents/harness-root.ts`
  walks up from its own file for the `harness-runtimes/` directory: the same answer from a
  checkout (`src/…`) and from the image (`dist/src/…`), where a fixed count would differ by one.
  It stops at the filesystem root and throws naming every directory it tried. `harnessDir(id)`
  answers "the folder" and may be asked at boot; `assertHarnessInstalled(id, bin)` answers "the
  install" and is asked on the spawn path, so a script that never spawns a harness does not need
  `harnesses:install`.
- **Registration is unconditional.** There is no env gate; an `auto_session` on an unconfigured
  harness fails at session start with "No session runner registered for harness '…'" — the true
  thing, at the moment it matters.
- **State is `$DATA_DIR/harness/<id>/`, and only what resume needs.** dsh: the session root, set
  by the per-run patch. Claude Code: `CLAUDE_CONFIG_DIR`. Codex: `CODEX_HOME`; Grok:
  `GROK_HOME` — both `$DATA_DIR/harness/<id>/`, where the plan's login lives too. The data dir is already mounted for api
  and worker, so no mount per harness, and a recreated container can still resume. Everything
  else a harness writes stays inside the container.
- **The deploy knows no harness.** `.env.prod.example` lists `ROGO_DEFAULT_HARNESS`,
  `ROGO_PROVIDER_*` and the credentials of harnesses that own their model access. No host folder,
  no preflight on a harness file, no mount.

## Resume

A **session** is the thing that lasts — a provider transcript on the data mount
(`$DATA_DIR/harness/<id>/`), known by its session key; a **process only drives it**, and any
process may pick it up: the api (a hosted session) or the worker (a headless step), after a
restart or a person's Resume.

- **The key.** A CR ticket's is its ticket id, a feature's `<feature>:<id>`, a headless step's
  `step:<hash>` of its seat — the change request, the run's step id (`runStepId`: phase, activity
  type and panel member in it) and the gate cycle (`session-key.ts`, `session-anchor.ts`). A revise
  runs under the next cycle, so by its own key it never finds the doer's session: a revise round is
  a new session unless the role is set to carry its session on (**From round to round**, below). A
  run with no workflow step id has no seat and never resumes.
- **The anchor** (`hosted_sessions`): the provider's session id and the tuple it ran on — agent,
  harness, REQUESTED model, cwd, look-only — written fenced before the first prompt
  (`onSessionStarted`), and how the drive ended (`end_reason`). A drive resumes only when the tuple
  matches (the same worktree: dsh refuses `resume` at another cwd, spike check 14) and a look-only
  `checked` copy is never anchored as resumable — but for the copy a role keeps from round to round
  (below); else it starts fresh and logs `session.resume_skipped {reason}`.
- **One driver at a time: the lease and the leash.** `agent_execution.session_leases` holds one
  fenced lease per key (TTL 60 s, renewed every 15 s; fails closed — a busy key waits, then
  `SessionBusyError`, a 409). Every anchor write is lease-guarded, and the submit tool's handler
  checks the lease first, so a late driver can neither write nor deliver. The harness child runs
  under a **leash** (`harnesses/leash/`): a supervisor outside its process group that kills the
  group when the driver stops proving its lease (grants on fd 3, 35 s; TERM, KILL 5 s later), so
  the child is dead at least 20 s before anyone else can take the key. Taking over an EXPIRED lease
  first proves the transcript stopped moving (two snapshots 3 s apart of the files the harness
  names, `transcriptFiles`, directories included), and resumes as a **fork** where the harness
  declares `forks`.
- **When a drive resumes** (`resumableAfter`, Decision 3): after an interruption — a worker
  shutdown, a lost heartbeat, a lost lease, an api shutdown, a hosted idle park — it resumes, with
  a continuation prompt ("interrupted … carry on"; "submit the same deliverable again" when Rogo's
  tools had accepted the submission). After a failure, a cap, a delivery, a Cancel or a Redo the
  next drive starts fresh (the anchor is cleared; a Redo clears every anchor of the change request
  under its own lease). A delivery of a role that carries its session on keeps the provider's id,
  for the next round only: a retry of that delivered attempt still starts fresh.
- **From round to round — a review pair's role set to Resume.** Each declared level has two
  settings, `review-and-ship.sessions.<level>.doer` and `.reviewer` (`fresh` | `resume`, default
  `fresh`; global, customer or repository; frozen when the change request starts —
  `platform/core/domain/settings/review-and-ship.ts`, read by level and role in
  `change-requests/core/levels/session-continuity.ts`). The two roles are set apart and never share
  a session: a seat holds the role's own step id. For a role frozen `resume` the executor hands the
  driver the same seat at the earlier rounds and an accepted check (`RoundSessions`,
  `execution/round-sessions.ts`), and the driver (`HeadlessSessionDriver.nextRoundOf`):
  - runs round 1 fresh, and on a `delivered` end keeps the provider's session and how full it was
    (`baseline.contextTokens`, the last request's input and output);
  - in a later round resumes the last earlier round the role delivered in, when that record closed
    `success` — a round the role did not run in (a check-only round re-runs the developer alone)
    has no anchor and changes nothing. `decideResume` takes one `NextRound` input for this, the
    only way a `delivered` anchor resumes;
  - writes the round's anchor under the round's own key and only reads the accepted one, so a
    failed attempt leaves it usable for the attempt after it; where the harness declares `forks`
    (Claude Code) the resume is a fork, so the accepted session itself never grows;
  - opens with the round's whole brief after one paragraph saying the brief wins over what the
    session remembers (`nextRoundPrompt`); system prompt, tools and limits are the run's own;
  - starts fresh on the full brief, with the reason on `session.resume_skipped`
    (`trigger: 'next_round'`): `no_anchor`, `not_accepted`, `tuple_mismatch` (another agent, model
    or worktree), `harness_cannot_resume` (Grok — the only case Resume is refused for a tool),
    `context_window` (the session is at the model's window) and `resume_refused`;
  - leaves a person's carry-on or answer and an interruption of the round to their own rules, which
    come first.
  A look-only role on a harness that checks instead of holding (Codex) works in a copy of the
  worktree with one id per change request, step and run (`keptCopyIdOf`): the same path every
  round, made new before each run and removed after it, as every copy is. Its session resumes there
  (`LookOnlyCopyAccess.kept`), and what it changed in the copy is still read after every run.
  `session.resumed` carries `trigger: 'next_round'` and `fromCycle`.
- **A resume the provider refuses.** A runner that cannot open the session it is asked to resume
  throws `ResumeRefusedError` before any session starts (ACP: `session/resume` or `session/load`
  fails; Claude Code: the transcript is not on disk) — the port's contract,
  `test/port-contracts/HeadlessAgentRunner.contract.ts`. The driver then runs once more, fresh, on
  the full brief (`RunParams.freshPrompt`, `freshOf`), logged `resume_refused`; the subscription
  gate neither fails over nor cools the link down for it. A refusal after a session started is the
  run's error, never a second run.
- **A worker restart.** The worker's `shutdownGraceTime` (2 s) cancels each running step with
  `workerShutdown`; the step returns `failed` marked `interrupted` and parks with
  `cause: 'interrupted'` (a heartbeat timeout too). A gate parked that way re-enters at the
  interrupted cycle and runs only the seats with no decision
  (`wf.patched('interrupted-gate-reentry')`). The Dispatcher resumes such a park, at most
  `DISPATCH_MAX_INTERRUPT_RESUMES` times per step (`dispatch/core/act.ts`, rule 3); park triage
  leaves it alone. Facts: `session.interrupted`, `session.resumed` (`pnpm logs audit <crId>`).
- **Accounting: full limits every drive.** Every drive — resumed or fresh, every harness — starts
  with the agent's full turns, USD cap, follow-ups, rejected submits and a fresh deadline; nothing
  an earlier drive spent carries. A resumed drive reads the harness's cumulative counters once
  before its first prompt (its **baseline**) and records only its own slice: dsh's requests past
  the baseline's index (history never live-priced), Codex's rollout usage less the baseline,
  Claude Code's `total_cost_usd` and `modelUsage` less the transcript's last `cost-state` (both are
  cumulative on a resume; `maxBudgetUsd` caps the drive's own spend). The anchor keeps Claude's
  cumulative total for `budgetFor`.
- **Fallback links.** `resume`, `sessionId` and `forkSession` reach only the anchor's link, which
  the subscription gate tries first; a fallback starts fresh (`link_unavailable`), on the full
  brief the drive carries beside its resumed prompt (`freshPrompt`). dsh's in-run
  failover is unchanged.

- **A step-in and its carry-on**. The run a person
  stepped into keeps its anchor; the person's chat is a hosted session on the SAME key, in the
  api, resuming that anchor on the same worktree (read-only built-ins: Read, Grep, Glob — no
  contract tools, no submit), and the carry-on is the step's next attempt resuming it again, the
  person's words as its continuation (`continueRun`, trigger `carry_on`) — one thread on one
  lease epoch chain. "Ask a copy" opens a FORK of the run's session under its own key
  (`HostedSessions.open`'s `{ fork: { from } }`, only where the harness `forks`); the run is
  untouched, and a note from the copy reaches the run at its next boundary. Codex and Grok declare
  `auto_session` for this alone — their profiles stay headless — and a `checked` harness (Codex)
  offers no chat until a resume in a throwaway copy is proven (04 step 8, unverified); Grok does
  not resume, so its runs cannot be stepped into.

dsh declares `resume` and not `session/load`; which of the two a harness uses is a field on its
launch profile, and must agree with its `resumes` capability (the boot check).

## Adding a harness

Six steps, and nothing else. Gemini CLI as the worked example:

1. `harness-runtimes/gemini/` — `package.json` pinning `@google/gemini-cli`, `pnpm-workspace.yaml`
   (even with an empty `allowBuilds`), `pnpm-lock.yaml`.
2. `'gemini'` joins `harnessIdSchema` in `@rogo/api-schemas`. Boot refuses until step 3 exists.
3. A `HarnessCapabilities` entry, `resumes` and `forks` among it: `resumes` only when a drive can
   take a previous session id (its launch profile's `resume` is then `'resume'` or `'load'`, never
   `'none'` — the boot refuses a mismatch, `assertResumeDeclared`), `forks` only when a session
   can be copied to a new id while another drive holds it. Say which counters (cost, tokens,
   requests) the harness reports cumulatively across a resume, so a resumed drive records only its
   own slice (`Resume`, "Accounting").
4. Catalog entries: a headless producing/reviewing pair, `auto-session-gemini-<model>`,
   `user-session-gemini`.
5. `agent-execution/infrastructure/agents/harnesses/gemini/` — the launch profile (~150 lines) and the
   user-session launcher. The profile names its transcript files (`transcriptFiles`; a directory
   is walked): the takeover of an expired session lease reads them to prove the session stopped.
6. Three `register*('gemini', …)` lines in `wiring.ts`; `GEMINI_API_KEY` in `.env.example`.

Nothing on a box. No compose, Dockerfile, deploy or web change. Step 5 is under
`agent-execution/infrastructure/agents/`, so the release that carries it needs a `pnpm cr:test` PASS on develop
(a release step, not part of the change's plan).

What that costs, against what dsh cost before this architecture:

| | dsh, before | a harness now |
|---|---|---|
| api adapter | 2,584 lines | ~150 + the shared ACP session |
| in-harness code | 1,800 lines | 0 |
| Dockerfile | 2 × ~12 hand-written lines | 0 (generic stage) |
| compose | 9 lines of mounts and env | 0 |
| operator env | 4 | 0, plus the credential |
| the box | a folder and a preflight | nothing |
| web / schemas | 3 enums, 2 maps | 0 |

## Gates

Everything here is under `apps/api/src/agent-execution/infrastructure/agents/`, which CLAUDE.md release-gates.

- `pnpm check` includes `pnpm harnesses:verify` and the `AcpSession` spec.
- The `AcpSession` spec runs against a **scripted fake ACP agent**
  (`apps/api/test/_helpers/acp/FakeAcpAgent.ts`) — the SDK's own agent and client ends over a
  duplex stream, with `mcpCall` steps really going over HTTP to the mounted tool host. It covers
  the permission round-trip, a tool call with another session's token refused, the cap, the usage
  fold and "not priced", the parked question, close-during-park, and resume at a moved cwd. It is
  harness-neutral by construction and catches a process-topology or park-contract mistake at a
  desk rather than on the rig.
- `pnpm harness:smoke -- --harness <id>` runs one real headless step through the port.
- `pnpm provider:check <id>` proves a provider before any agent runs on it, and is what
  `harness:smoke` is for a model with an entry: it refuses a provider with no row, no URL on
  this box, disabled, or keyed without its key; then probes it, prints how many models it lists
  and whether each enabled entry's served name is among them (the listed window beside the
  entry's), and runs the PONG turn on every enabled entry — its own `<id>/<served name>`,
  `api_key` when keyed, its highest level up to `high` (none sent when it states none), on the
  harness that runs headless over its wire. One JSON line per entry; exits 1 on any failure.
  `harness:smoke` stays for a model no entry describes.
- `pnpm check:all` is necessary and **not sufficient**: a change here ships on a green
  `pnpm cr:test` against the real rig. Changing the headless path invalidates the cr:test seed
  library — `pnpm cr:seed list` reports staleness and the affected seeds are rebuilt as part of
  the change.

Nothing here is under any domain's `infrastructure/temporal/workflows/`, so `WORKFLOW_VERSION` and the replay
corpus are unaffected.

## Shell command rules

What a step does through its shell that Rogo now serves through tools — git, checks, edits, its own
records — is counted on every harness and refused where the harness can hold a rule
(model-step-tools Phase 12).

**Counted everywhere.** The turn audit (`trace/auditTurns.ts`) classifies every shell call of every
harness by one rule (`core/domain/shell-calls.ts`): git read, git write, check, shell edit, Rogo
record read (`isRogoRecord`). A call can carry several classes (`git status && pnpm test`). The
rule reads a command line as a shell splits it: quotes, `&&` `;` `|`, `$(…)`, here-documents,
leading assignments and wrappers, and a script handed to `bash -lc` / `sh -c`.

- Each harness's shell call reaches the rule in one shape (`ShellObservation`: the command line and
  the paths it read). Claude Code's `Bash` is read as it is. Over ACP the launch profile's
  `shellCall` says how its harness reports one. The default is a tool mapped to `Bash` with a
  `command` (dsh, Grok). Codex's (`codexShellCall`) also reads what codex-acp 2.1.1 sends for a
  command it parsed as one read, search or listing: "Read file 'p'" with the path in `locations`,
  "Search for 'q' in p", "List files in 'p'", with no command.
- A call reported twice (the same tool call id) is classified once, on its first report. A
  refused or cancelled call is classified like any other: it is what the model tried to run.
  `permission_denied` or `tool_error` beside it says that it did not run.
- The classes are turn flags (`shell_git_read`, `shell_git_write`, `shell_check`, `shell_edit`,
  `shell_rogo_record_read`). They are counts, not alarms: the run's `flagged` total leaves them
  out. After each run's turns are stored, the step's counts are read back from `agent_turns`
  across every session of the attempt, a failover's included, and logged as
  `agent_trace.shell_calls` (`shellCalls: { git_read, git_write, check, edit, rogo_record_read }`).
  Use `pnpm logs grep agent_trace.shell_calls` to read them. `shell_git_write` and `shell_edit` on
  a developer step are the measure of what the rules below do not stop.

**Refused where the harness holds it.** A contract may deny a command prefix in its
`disallowedTools`, in Claude Code's own spelling (`Bash(git:*)`). `isRogoToolEntry` accepts it
beside the vocabulary. The developer's set is `RAW_GIT_AND_SHELL_EDIT_RULES`
(`core/domain/shell-command-rules.ts`). It refuses every git command and the in-place editors
(`sed -i`, `sed --in-place`, `perl -i`, `perl -pi`). Deletes, moves and new folders stay on the
shell, because no tool does them yet.

- **Claude Code: holds under `bypassPermissions`.** The CLI applies the rules as deny rules before
  the permission mode. `claude-code-command-rules.process.spec.ts` (a real-process spec, run after
  the develop deploy) drives the real CLI bundled with Agent SDK 0.3.281 against a loopback fake
  model, on 2026-11-14:
  - **Refused:** `git status`, a git write, `sed -i …`, and the compound `cd . && git log -1`. The
    CLI splits a compound line. Each refusal reads "Permission to use Bash with command … has been
    denied."
  - **Not refused:** `sh -c 'git status'`. An edit by redirection (`cat > f`) is no prefix at all,
    so no rule can see it either. The count measures both.
- **Codex 0.159.3 / codex-acp 2.1.1: not written; the gap is recorded.** Codex has command rules:
  execpolicy `.rules` files with `prefix_rule(pattern=[…], decision="forbidden")`, which
  `codex execpolicy check` evaluates and which refuse even at approval `never`. Codex loads them
  only from its config layers' `rules/` folders. None of those is the run's own directory, and
  codex-acp passes no rules path; `CODEX_CONFIG` and `-c` carry config keys, and no key there
  names a rules file:
  - `$CODEX_HOME/rules`, the shared state directory that holds the login;
  - a trusted project's `.codex/rules`, inside the worktree and so in the change;
  - `/etc/codex/rules`, the box's.
  Writing there breaks `arch.code-harness` item 5: configuration is written fresh per run in the
  run's temp directory and nowhere else. So a Codex run that may write (the developer on its Codex
  link) keeps its whole shell, and `shell_git_write` and `shell_edit` on those steps are the measure
  of the gap. A look-only Codex run has no shell at all ("Look-only runs" above): it reads, searches
  and lists through Rogo's tools. Codex's
  PreToolUse hooks, configurable per run through `CODEX_CONFIG`, are the candidate way to close
  it. Their input shape and hook trust under codex-acp are unverified.
- **dsh and Grok** hold no command rules. Their profiles read `disallowedTools` by whole tool name,
  so a rule changes nothing there, and the count is the measure.

## Observability

Every harness adapter logs one `harness.run.error` line when a run dies, with `harness`,
`provider`, `model` and the provider's own text as `reason`. Over ACP a provider **429 is a failed
prompt, not a stop reason**, so `AcpHeadlessRunner.run()` logs that line from its catch — whatever
killed the run. One Grafana rule reads it (`docker/grafana/provisioning/alerting/harness.yaml`,
folder *Agents*): a hosted model rate-limited a harness. `pnpm logs grep harness.run.error` names
the harness, the provider and the model.

## Input transport limits

`LaunchProfile.maxInputCharacters` declares a harness's known per-input capacity. The shared
ACP client checks the final outbound text before its prompt RPC, including initial instructions,
output schema and separators where those are part of the input. Resume/fork and later-turn
instruction rules still determine their actual text; every send uses the same check. The
headless path also checks a fully known initial input before spawning.

Codex 0.159.3 (codex-acp 2.1.1) permits 1,048,576 Unicode code points, inclusive. The pinned
[declaration](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/protocol/src/user_input.rs#L9),
[counter](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/app-server-protocol/src/protocol/v2/turn.rs#L516)
and [validation](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/app-server/src/request_processors/turn_processor.rs#L514)
were checked for this version: text uses Rust `chars().count()`; only a total above the cap is
rejected. UTF-8 byte telemetry, JavaScript UTF-16 length and the model's token window are different
units. Profiles without a declared cap remain unconstrained by this check.

A local refusal names the harness, observed count and cap, with guidance to reduce inline
context. It is `bad_request`, with no automatic retry, subscription cooldown or fallback, and a
refused follow-up is not acknowledged as sent. Structured diagnostic logs contain counts and
identifiers, never the prompt body.

Developer separately opts into field projections, concise saved completion and an index of
accepted sources. Exact current instructions, obligations, review corrections and blockers remain
inline. Historical evidence and design/plan detail stay available through paged record tools;
effective `plan` reads apply the run's accepted amendments, while original deliveries remain
immutable. Other activities keep their existing prompt content. This fixes demonstrated prompt
bloat and adds regression measurements; it introduces no smaller universal Developer input budget,
tool restriction, work limit, turn cap or spending policy.

## Limits, stated

- **Most runs report no cost.** dsh is `usdMetered: false` and per-turn usage is a draft in the
  spec. Wherever dsh runs headless, that activity is
  **not priced** — a `NULL` in `agent_sessions.api_cost_usd`, which is not the same as `0`
  (`_docs/observability-framework.md`). `rogo_activity_unpriced_total` counts it; a rise there
  makes the cost line understate spend rather than the spend having fallen.
- **A pre-1.0 protocol on a pre-1.0 implementation.** dsh is pinned at `0.1.2-rc.1` and ACP's
  `set_config_option` and session usage landed during 2026. If a version bump breaks the boundary,
  the answer is to stay on the pin and treat the bump as its own spike, not to patch around it.
- **dsh commits a message rather than streaming deltas**, so the UI shows a message when it
  completes. A hosted ACP session handles either: each `agent_message_chunk` is an
  `agent.text.delta` under one refId, and one `agent.text` with the whole text closes the message
  at a tool call, the prompt's end or an interrupt (`interrupted`), or when the session closes —
  not at a thought or a usage update (`AcpSession.ts`, 02 S4). dsh's one chunk reads as before; a
  streaming ACP agent prints one row, not a row per chunk.
- **`ROGO_DEFAULT_HARNESS` is still `dsh`-or-unset.** It is the rig switch, not a harness choice:
  set, the real-rig defaults apply (the Claude ⇄ GPT pair, `globalDefaultPolicy`); unset, every
  step defaults to the Null agent. Its value is compared with `'dsh'` and `'claude_code'` in
  `global-default-policy.ts`, the one place outside an adapter folder that names harness ids — a
  known breach of `arch.code-harness` item 3.
- **A thawed writer can append a few events.** A container frozen past its session lease
  (`docker compose pause`, a VM suspend) stalls its leash too, and can write to the transcript when
  it thaws, before the leash fires. Where the harness declares `forks` (Claude Code) a takeover of
  an expired lease resumes as a fork, so those writes land in an orphan. dsh and Codex do not fork:
  for them the window is accepted. Grok declares `resumes: false` (unverified, the conservative
  answer) and starts fresh after an interruption.
- **No harness runs on a box by hand.** A person running dsh themselves configures their own home;
  Rogo's runtime folder is code and is not a place to keep settings.
