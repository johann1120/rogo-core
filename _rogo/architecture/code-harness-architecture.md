---
id: arch.code-harness
title: The code harness architecture — five parts, one ACP boundary
description: What a harness is made of, where each part lives, what it may configure, spawn and write, and what nothing outside it may know.
kind: architecture
status: active
concerns: [architecture, boundaries, dependencies, integration, secrets]
activities:
  solution_architect: >
    Place anything harness-related in one of the five parts named in Constraints, and say which,
    and which of the three session modes each change affects. A new harness is a launch profile,
    not a session implementation; a new per-box value is a provider route, not a file. Cite the
    Constraints your design touches. The files are the detailed design's.
  detailed_design: >
    Name, per part, the file the change lands in: the id in harnessIdSchema, the capability
    declaration, the catalog entries, the runtime folder, the adapter's launch profile. A new
    per-box value is a ROGO_PROVIDER_<ID>_URL / _KEY pair, never a file. Cite the Constraints
    your design touches.
  planner: >
    Order phases so the shared ACP pieces land before a harness's launch profile, and give
    a phase that adds or bumps a runtime its own step for the pin, the lockfile and the
    image rebuild. The release gate (pnpm cr:test) is release management's, never a phase.
  coder: >
    Follow the Constraints. Write a harness's native configuration per run into the run's
    temp directory, keep its state under $DATA_DIR/harness/<id>/, find the runtime through
    harnessDir(), and branch on a harness id nowhere but that harness's own adapter folder
    and the composition root.
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. A new
    harness-shaped file outside the five parts, a tracked harness settings file, a compose mount
    or a harness id named outside its adapter folder are each a rejection on their own.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [harnesses, agents, subscriptions, traces, assignments, admin-shell]
paths:
  - apps/api/src/agent-execution/infrastructure/agents
  - harness-runtimes
  - apps/api/src/agent-execution/core/domain/execution-profile.ts
  - apps/api/src/agent-execution/core/domain/profile-catalog.ts
  - apps/api/src/infrastructure/wiring.ts
  - packages/api-schemas/src/agent-execution/agent.ts
  - apps/api/src/models/infrastructure/agents
  - apps/api/src/change-requests/infrastructure/agents
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.ts
    - apps/api/src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.ts
    - apps/api/src/agent-execution/infrastructure/agents/harness-root.ts
    - apps/api/src/models/core/domain/providers/route.ts
    - harness-runtimes/README.md
owner: platform
explainedIn: _docs/code-harness-architecture.md
---

## Summary

A harness is the program that runs the agent loop for a step. Five are declared —
`claude_code`, `dsh`, `codex`, `grok` and `none` — and each is exactly five parts: an id in the
closed `harnessIdSchema`, a capability declaration, catalog entries, an optional pinned runtime
under `harness-runtimes/<id>/`, and an adapter folder under
`agent-execution/infrastructure/agents/harnesses/` (`claude-code/`, `dsh/`, `codex/`, `grok/`;
the agent-execution domain, `apps/api/src/agent-execution/`). Nothing else in the system exists because of a harness: no host folder, no bind mount, no compose line, no deploy step, no operator
environment variable beyond a credential.

Every spawned harness is driven over the Agent Client Protocol by one shared session
implementation in `harnesses/acp/`; a harness contributes a launch profile, not a session.
Claude Code alone keeps its SDK adapters. Rogo's session tools reach an ACP harness over
MCP on loopback HTTP, one listener per process and one unguessable path and bearer token
per session.

Rogo's own configuration is harness-neutral: execution profiles, provider rows with their
credential variables (`ROGO_PROVIDER_<ID>_KEY`), and `ROGO_DEFAULT_HARNESS`. A harness's native
configuration is written per run and removed after; its state lives only under
`$DATA_DIR/harness/<id>/`. Headless steps run on the operator's subscriptions: Claude Code on
Opus and Codex on GPT, each the other's fallback. A look-only step is held by what its harness is
launched with, never by its prompt: no writing tool, no shell and no script tool, and where the
harness has no file tools of its own it reads through Rogo's `read_file`, `search_files` and
`list_files`. Full description: `_docs/code-harness-architecture.md`.

## Constraints

1. **A harness is five parts and nothing else.**
   - Its id in `harnessIdSchema` (`packages/api-schemas/src/agent-execution/agent.ts`).
   - A `HarnessCapabilities` entry (`agent-execution/core/domain/execution-profile.ts`).
   - Catalog entries (`agent-execution/core/domain/profile-catalog.ts`).
   - A runtime folder under `harness-runtimes/<id>/`, if it ships one.
   - An adapter folder under `agent-execution/infrastructure/agents/harnesses/` (Claude Code's is
     `claude-code/`).
2. **The set of harness ids is written once.** It lives in the shared schemas package and core
   derives its type from it. Every harness has a capability declaration.
   - The set is in `@rogo/api-schemas`; `HarnessId` in core is inferred from it.
   - Every member has a capability declaration, asserted at import.
   - A package never imports from an app, so the derivation never runs the other way.
3. [judgement] **A change names harness ids in two places.** The change names a harness by id only
   in that harness's own adapter folder and the composition root. Everywhere else it reads the
   declaration.
   - The composition root is `infrastructure/wiring.ts`.
   - Core validates against the declaration.
   - The executor, engine, seed, web, schemas, compose files and the deploy recipe read the
     declaration.
   - A known breach, not a pattern: `readDefaultHarness` and `globalDefaultPolicy`
     (`agent-execution/core/assignments/global-default-policy.ts`) compare
     `ROGO_DEFAULT_HARNESS`'s value with `'dsh'` and `'claude_code'`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
4. **One shared driver runs every spawned harness.** A new harness brings a launch profile, never a
   session or headless runner of its own. Claude Code's SDK adapters are the one standing exception.
   - A spawned harness is driven over ACP by `harnesses/acp/`.
   - A `LaunchProfile` holds the command, args, env, per-run files, config options, tool-name map,
     resume and close capabilities, state dir and provider.
5. [judgement] **Harness configuration is written fresh for each run.** It goes into the run's temp
   directory and is removed afterwards. No harness settings file is kept anywhere else.
   - It is written from the profile, the provider map and the run's cwd.
   - No harness settings file is tracked in this repo, mounted into a container, or edited in
     place.
   - To hold: no `files[]` entry adds a tracked harness settings file, or a compose or Dockerfile
     mount of one; the spec that writes it per run (under `apps/api/test/`) passes at code review.
6. [judgement] **Provider routes are read in one place.** A route is a provider row's URL and
   wire plus its credential variable, resolved once per run and handed to the adapters. A child
   process sees only its own route's key.
   - Routes come from `IProviderRegistry.route(model)` (`models/core/ports/ProviderRegistry.port.ts`),
     resolved by `resolveModelRoute` (`models/core/domain/providers/route.ts`); no harness reads
     `ROGO_PROVIDER_*` itself.
   - The credential variable is always `ROGO_PROVIDER_<ID>_KEY` (`providerKeyEnv`).
   - An adapter strips every `ROGO_PROVIDER_*_KEY` from a child's environment and sets back only
     the one its route names.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
7. [judgement] **A harness keeps only what resume needs.** What it must keep across a container
   recreation lives in its own data folder, and only what resume needs. Everything else it writes
   stays inside the container.
   - The folder is `$DATA_DIR/harness/<id>/`.
   - To hold: every path the harness keeps is under `$DATA_DIR/harness/<id>/`, as its launch profile
     (`apps/api/src/agent-execution/infrastructure/agents/harnesses/<folder>/launch-profile.ts`) names
     it; why resume needs it is not judged.
8. [judgement] **A harness runtime stands on its own.** It is installed, never imported and never
   bind-mounted, and its install reaches nothing outside.
   - `harness-runtimes/<id>/` is a self-contained pnpm workspace with its own lockfile and its own
     `allowBuilds`.
   - `install.sh` reaches no network, provider or credential.
   - The folder is found by the marker walk in
     `agent-execution/infrastructure/agents/harness-root.ts`, never by counting directory levels.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
9. [judgement] **Session tools are reached over a private loopback door.** Each session has its own
   secret path and token. Anything else is answered not found.
   - The host is `SessionToolHttpHost`: loopback HTTP, one listener per process.
   - One unguessable path and bearer token per session, compared in constant time.
   - Anything else is answered 404.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
10. [judgement] **A question to the owner waits for the answers.** The call blocks and returns the
    answers. Only closing or reclaiming an idle session while it waits ends it early, and every host
    does that the same way.
    - The call is `awaitOwnerAnswer`.
    - Only a close or idle reclaim while a call is parked resolves it `pending`, with the open
      question ids.
    - Every host — `AcpSession`, `ClaudeSdkInteractiveSession`, the fake and the recorded runner —
      resolves a parked ask the same way.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
11. [judgement] **A submit gate lives in its own tool handler.** There is no hook seam before a tool
    runs: the gate is the first lines of the tool's own handler. A thrown error is what the model
    sees.
    - There is no `PreToolUse` seam.
    - A thrown error is the model-visible `isError` result.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
12. [judgement] **Every harness is always registered.** Registration is unconditional; no
    environment variable gates a harness into existence.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
13. [judgement] **A session resumes only within its change request.** A session resumes only within
    its change request's lifetime and on the same worktree.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
14. **Headless steps run where an assignment puts them.** A headless step runs the agent its
    assignment names: on a rig, the Claude ⇄ GPT pair — Claude Code on Opus and Codex on GPT, on
    the operator's subscriptions, each the other's fallback.
    - The defaults: `globalDefaultPolicy` in
      `apps/api/src/agent-execution/core/assignments/global-default-policy.ts` (the
      `claudeChain` / `gptChain` agents) and the table in `subscription-chain-policy.ts`.
    - The profiles: the `headless-claude-*` and headless Codex entries of
      `apps/api/src/agent-execution/core/domain/profile-catalog.ts`; the agents in
      `apps/api/prisma/seed-agents.ts`.

## Rationale

dsh was first wired as a tool with its own infrastructure rather than as one harness of
several: its native `DSH_HOME` became Rogo's configuration, so every place that handles
configuration grew a dsh-shaped piece — a host folder the deploy had to locate, mounts over
files the image already carried, four operator variables, hand-written Dockerfile blocks and
three enumerations of the id set. A deploy broke on exactly that. The five parts exist so
the answer to "what does harness N+1 cost" is a list somebody can read, and so the answer to
"what does this box need" never mentions a harness.

ACP is the boundary because the alternative is a session implementation per harness, and
the two Rogo had came to roughly 4,700 lines that behaved differently under cancel, resume and
permission. One implementation over a stable protocol makes permission plumbing, turn
counting, tracing, usage folding, cancel, resume and the headless policy exist once.

## Details

The parts and their files:

| Part | Where |
|---|---|
| Id set | `packages/api-schemas/src/agent-execution/agent.ts` (`harnessIdSchema`) |
| Declaration | `apps/api/src/agent-execution/core/domain/execution-profile.ts` (`CAPABILITIES`) |
| Catalog | `apps/api/src/agent-execution/core/domain/profile-catalog.ts` |
| Runtime | `harness-runtimes/<id>/`, its README, `scripts/harness-runtimes.sh` |
| Shared ACP adapter | `apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/` |
| Per-harness adapter | `apps/api/src/agent-execution/infrastructure/agents/harnesses/<folder>/` (`claude-code/`, `dsh/`, `codex/`, `grok/`) |
| Providers | `apps/api/src/models/core/ports/ProviderRegistry.port.ts`, `apps/api/src/models/core/domain/providers/route.ts` |
| Runtime discovery | `apps/api/src/agent-execution/infrastructure/agents/harness-root.ts` |
| Composition | `apps/api/src/infrastructure/wiring.ts` |

`harnesses/acp/`, `harnesses/record-replay/` and `harnesses/scripted/` sit under `harnesses/`
without being harnesses: the first is the shared implementation, the second wraps the ports, so a
cassette is a cassette whichever harness recorded it, and the third wraps the session runner port
for the e2e stack's scripted sessions (refused in production).

The gate: `pnpm check` runs `harnesses:verify` and the `AcpSession` spec against the
scripted fake ACP agent; `pnpm harness:smoke -- --harness <id> --model <provider/model>` runs
one real headless step (only dsh may leave `--model` out). As a release step, not a plan item, a
change under a domain's `infrastructure/agents/` ships on a green `pnpm cr:test` on develop;
`pnpm check:all` is necessary and not sufficient. Changing the headless path invalidates the
cr:test seed library.
