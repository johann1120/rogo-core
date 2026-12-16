# Run it yourself

A deeper guide than the README quickstart — how to boot the stack, switch
agents, find the worktrees, and drive the Phase 10 lifecycle demos.

This is a single stack on a laptop. On a box that also runs prod, develop and
e2e, a bare `docker compose up` without the box's `.env` and
`docker-compose.override.yml` binds prod's ports — set up local as
`_docs/deploy.md`, First bring-up step 10, describes.

## 1. Boot the stack

```bash
docker compose up -d                          # Postgres, Redis, Temporal, API, web
pnpm --filter @rogo/api db:migrate:deploy
pnpm --filter @rogo/api db:seed
```

Endpoints:

| Service     | URL                              |
| ----------- | -------------------------------- |
| Web         | http://localhost:3500            |
| API         | http://localhost:4500            |
| Temporal UI | http://localhost:8233            |
| Grafana     | http://localhost:3505 (anon dev) |
| Loki        | http://localhost:3501            |

## 2. Auth — `AUTH_BYPASS`

In dev the API and Socket.io run with `AUTH_BYPASS=true`: every request is
treated as the stub user `dev-bypass-user`, no Auth0 token required. The
notification projector and the human-loop agent both address notifications to
this same user, so the header bell shows them. To exercise real Auth0, unset
`AUTH_BYPASS` and fill in the `AUTH0_*` vars in `.env` (web login is the Auth0
device flow; out of MVP scope to script).

Key env vars:

| Var                  | Purpose                                                              |
| -------------------- | ------------------------------------------------------------------- |
| `AUTH_BYPASS`        | Skip JWT validation; use the `dev-bypass-user` stub.                |
| `DATA_DIR`           | Root for bare clones + per-CR worktrees.                            |
| `CLAUDE_CODE_OAUTH_TOKEN` | Required only for real Claude Code agents. Claude runs on the operator's subscription (`claude setup-token`), never an Anthropic API key. |
| `REDIS_URL`          | Event stream + consumer groups.                                     |
| `TEMPORAL_ADDRESS`   | Workflow engine.                                                    |

## 3. Switching agents (Null → Headless → Interactive)

Each activity resolves to an agent via an `activity_agents` assignment,
scopable global → client → … → change_request. The seed assigns every activity
to the **Null** agent (auto-approve), so a CR runs end to end with no AI and no
human. To change one activity:

```bash
# Assign `developer` to the real headless Claude agent for one repository:
curl -XPUT localhost:4500/api/activity-assignments -H 'content-type: application/json' -d '{
  "activityType": "developer",
  "agentId": "<claude-code-headless agent id>",
  "scopeLevel": "repository",
  "scopeId": "<repositoryId>"
}'
```

An agent row's `type` says who it is (`model | human | system | null`); its
execution profile says how it runs (see CLAUDE.md "Harnesses and session modes").

- **Null** — auto-approves; never rejects, never blocks. Default with no
  credentials.
- **dsh-qwen3-8-headless** (`model`, profile `headless-dsh-qwen3-8`) — DeepSeek
  Harness on a local model, and the ONLY way a step runs unattended: headless
  is dsh, always. Needs `ROGO_PROVIDER_OLLAMA_URL` (or whichever route its model id
  names) and `ROGO_DEFAULT_HARNESS=dsh`, which makes it the headless default. Its
  reviewing sibling (`headless-dsh-qwen3-8-review`, one effort rung
  lower so the two rows have distinct names) takes every review step, because
  an agent row may not review its own work.
- **human** — a person resolves a ticket in the UI (the CR parks on the
  human-wait; resolve it from the CR page).
- **claude-code-interactive** (`model`, profile `auto-session-claude-sonnet`) —
  Rogo starts a hosted Claude Code session the moment the step parks; answer it
  in the UI. Default for `request_intake`.
- **claude-code-user-session** (`model`, profile `user-session-claude`) — a
  person opens the step in their own VS Code (the "VS Code" button), works it
  on their own Claude Code, and delivers with the `/rogo-verdict` skill.
  Default for the architect at design depth `full` (no person sits on an L3
  review by default: those run headless).

## 4. Worktrees / `DATA_DIR`

The CR create flow clones a bare repo under `DATA_DIR` and checks out a
`feature/cr-<n>-<slug>` worktree (the CR number and title slug, the same key as
its `_rogo/change-requests/CR-<n>-<slug>/` docs folder). The branch name and the
path are on the `ChangeRequest` row
(`worktreePath`). **Cancel** removes the worktree (Phase 10); a **failed** CR
keeps it for inspection. Inspect inside the API container:

```bash
docker exec -u node rogo-api-1 ls -la "$DATA_DIR"
```

## 5. The Phase 10 lifecycle demos

### Pause / resume

Start a CR, then on its page click **Pause** — the bar shows `Pausing…`, then
`paused` once the interpreter reaches the next step boundary (pause is
cooperative; a long activity finishes first). Click **Resume** to continue to
`completed`. While in `implementation`, the pause is fanned to the active phase
child too, so it parks mid-phase rather than only at CR-step boundaries.

### Cancel + worktree cleanup

Start a CR, click **Cancel**. The CR transitions to `cancelled` and the
worktree directory is removed (best-effort; a cleanup failure never blocks the
cancel).

### Blocker → resume

Two ways to force a recoverable blocker:

- A `gate_cycle` whose validator keeps rejecting until `maxCycles` is spent
  → CR parks `blocked` (unless the gate is configured `onBlock: 'fail'`, which
  fails terminally).
- An `activity` step with `onFailed: { rerunStep, max, onExhausted: 'block' }`
  → after the retry budget is spent the step parks `blocked` instead of
  failing. Resume hands the step a fresh retry budget.

Either way a `blocker` notification lands in the header bell and a banner on the
CR page offers **Resume** after you fix the underlying issue.

## 6. Observability

- `pnpm logs` — recent errors across all services, correlation-id linked.
  `pnpm logs corr <id>` traces one request end to end.
- **Grafana → Explore → Loki** for ad-hoc LogQL.
- **Temporal UI** (http://localhost:8233) to inspect a workflow's event
  history, pending signals, and child workflows.

## 7. Verify

```bash
pnpm check     # typecheck, lint, unit, integration and web component tests (fakes, stubbed api, browser mode), replay, deploy tests, build — side by side — then e2e:smoke (needs Docker; left out, and said so, without it)
pnpm e2e:smoke # the 8 kept e2e files (3 api, 5 web) on the one isolated e2e stack, rogo-e2e-1 — pnpm check's last stage, alone
pnpm check:all # check (coverage, cold), then test:real and test:sim — when the operator asks
pnpm smoke     # just the lifecycle e2e (pause/resume · cancel+cleanup), on the e2e stack
```

`pnpm check` is the single source of truth for "still working" — it must be
green before a change is considered done.
