# Rogo Core

Rogo Core runs work intake and delivery. It owns the Product data and services
that customer-facing sites will use. The separate rogo-product repository will
own the customer experience.

## Local checks

Use Node 24 and the pnpm version in `package.json`. Run `pnpm install --frozen-lockfile`
and `pnpm check:quick`. See [Core environments](_docs/environments.md) for the
private stack layout. Configure fresh credentials for Core before starting services.
The original MVP deployments remain separate.

## Architecture in three bullets

- **Temporal interpreter** — a deterministic workflow walks a data-defined
  list of steps (`activity` / `gate_cycle` / `child_workflow` / `branch` /
  `state_transition`); pause/resume/cancel are cooperative signals it reads at
  step boundaries. See [_docs/mvp_design_workflow_engine.md](./_docs/mvp_design_workflow_engine.md).
- **Redis-Streams realtime** — every workflow event is published to one stream
  after its durable history is written (`IEventLog`), and fanned out by consumer
  groups: a Socket.io per-CR broadcast and a notification projector. See [_docs/mvp_design_events_realtime.md](./_docs/mvp_design_events_realtime.md).
- **Agent seam** — each activity resolves to an agent behind a port. The row
  says who (`model` / `human` / `system` / `null`); its execution profile says
  how — `headless` (unattended), `auto_session` (a hosted session the person
  answers in the UI), `user_session` (the person's own editor) — on Claude
  Code, dsh, Codex or Grok. Swapping is configuration, not code.
  See [_docs/mvp_design_agent_system.md](./_docs/mvp_design_agent_system.md).

## Prerequisites

- Node 24.22.1 or later, below 25 (`nvm use` reads `.nvmrc`; pnpm refuses an older one)
- pnpm 11+ (Corepack: `corepack enable && corepack prepare pnpm@latest --activate`)
- Docker Desktop with Compose v2 (for the full stack)
- Optional: `CLAUDE_CODE_OAUTH_TOKEN` for real Claude Code agents (the Claude
  subscription, from `claude setup-token`; never an Anthropic API key); a GitHub
  App for real merges/PRs. Without them the stack runs end-to-end with Null
  agents and a local bare-repo fixture.

## Layout

```
rogo/
├── apps/
│   ├── api/         # Express 5 + Pino + Temporal + Auth0 JWT
│   └── web/         # Next.js 16 + Tailwind v4 + Auth0 v4
├── packages/
│   ├── eslint-config/
│   └── typescript-config/
├── _docs/           # design docs
├── _plans/          # implementation plans (phase 0 lives here)
└── docker-compose.yml
```

See [_plans/mvp-phase-0-design.md](./_plans/mvp-phase-0-design.md) for the
full Phase 0 specification and rationale.

END
