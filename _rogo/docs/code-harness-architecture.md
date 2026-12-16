---
id: ref.code-harness
title: Code harnesses, at a glance
description: The harnesses Rogo declares, the five parts each one is made of, the files that hold them, and the commands that install, verify and smoke one.
kind: reference
status: deprecated
concerns: [architecture, dependencies, documentation]
activities:
  analyst: >
    Read this before classifying a request that mentions a harness, an agent loop, dsh,
    Claude Code, ACP, a model provider route, an execution profile or a session mode.
  solution_architect: >
    Read this for the five parts and the capability table before proposing a change to how a
    step's agent runs; the full description is _docs/code-harness-architecture.md.
  detailed_design: >
    Read this for the file map and the capability table before placing a change to how a step's
    agent runs; the full description is _docs/code-harness-architecture.md.
  planner: >
    Read this for what a harness change touches, so a phase names the right files and the
    right gate.
  coder: >
    Read this for the file map and the commands when working on a harness, its runtime or
    the shared ACP session.
  reviewer: >
    Read this to know which files a harness change may touch and which documents bind it.
functionalAreas: [harnesses, models, agents, assignments, traces]
paths: []
severity: info
delivery: reference
explainedIn: _docs/code-harness-architecture.md
---

## The harnesses

| id | `displayName` | Modes | Efforts | Credential | Model access | Priced |
|---|---|---|---|---|---|---|
| `claude_code` | Claude Code | headless · auto_session · user_session | low…max | subscription, api_key | its own | yes |
| `dsh` | DeepSeek Harness | headless · auto_session · user_session | low, medium, high | api_key, none | a provider route | no |
| `none` | No model | — | — | — | — | — |

`headless` on Claude Code runs on the operator's subscription (`headless-claude-*`), and only
where an assignment names it — the default headless harness is dsh.
`modelApis: []` reads as "owns its model access" for `claude_code` and "runs no model" for
`none`; the validator tells them apart by the id.

## The five parts

| # | Part | File |
|---|---|---|
| 1 | Id — the closed set, written once | `packages/api-schemas/src/agent-execution/agent.ts` (`harnessIdSchema`) |
| 2 | Capability declaration | `apps/api/src/agent-execution/core/domain/execution-profile.ts` |
| 3 | Catalog entries | `apps/api/src/agent-execution/core/domain/profile-catalog.ts` |
| 4 | Runtime, if it ships one | `harness-runtimes/<id>/` |
| 5 | Adapter | `apps/api/src/agent-execution/infrastructure/agents/harnesses/<id>/` |

Registration of all three runners is three lines in `apps/api/src/infrastructure/wiring.ts`.

## The shared ACP adapter

| File | Job |
|---|---|
| `harnesses/acp/launch-profile.ts` | the contract a harness folder fulfils |
| `harnesses/acp/AcpClient.ts` | spawn, initialize, new/resume, config options, prompt, cancel, close |
| `harnesses/acp/AcpSession.ts` | the hosted session (`auto_session`) |
| `harnesses/acp/AcpHeadlessRunner.ts` | the unattended run (`headless`) |
| `harnesses/acp/SessionToolHttpHost.ts` | Rogo's session tools over MCP on loopback HTTP |
| `harnesses/acp/fold.ts` | one fold of the update stream for both runners |

`harnesses/record-replay/` wraps the ports rather than a harness, so a cassette replays
whichever harness recorded it; `harnesses/scripted/` wraps the session runner port the same way,
for the e2e stack's scripted sessions (refused in production).

## Configuration

| What | Where |
|---|---|
| Which profile a step runs | the agent row's execution profile, from the catalog |
| Where a route is, and its key | `ROGO_PROVIDER_<ID>_URL` / `_KEY`, copied into an empty provider row once; the route is resolved from the rows (`models/core/domain/providers/route.ts`) |
| Which harness runs unattended steps | `ROGO_DEFAULT_HARNESS` (`dsh`, or unset for Null) |
| Claude Code's credential | `CLAUDE_CODE_OAUTH_TOKEN` |
| A harness's native configuration | written per run into the run's temp directory, removed after |
| A harness's persistent state | `$DATA_DIR/harness/<id>/` |

A model id names its route before the first slash: `ollama/qwen3.8:27b` runs on route
`ollama`, `openrouter/@preset/rogo-qwen3-8-flash` on route `openrouter`.

## Commands

```bash
pnpm harnesses:verify                  # every runtime's lockfile is in step (inside pnpm check)
pnpm harnesses:install                 # install every runtime; the image build runs this
pnpm harness:smoke -- --harness dsh    # one real headless run through the port
pnpm logs grep harness.run.error       # what a failed run said, with harness, provider, model
pnpm cr:test                           # the release gate for anything under <domain>/infrastructure/agents/
```

## The three session modes

| Mode | Who drives | Where it runs |
|---|---|---|
| `headless` | Rogo, unattended | a Temporal activity in the worker |
| `auto_session` | Rogo hosts it, the person answers in the UI | the api |
| `user_session` | the person, in their own editor | their machine, delivered as a commit |

Full description: `_docs/code-harness-architecture.md`. Where harnesses sit in the wider
agent system: `_docs/mvp_design_agent_system.md` §4.
