---
id: rule.conversation-toolsets-one-guard
title: A conversation reaches Rogo's tools through one guarded path
description: Conversations mount through mountToolsets; editors use the same guard directly and ask before acts. Every tool needs TOOL_ACCESS; conversation acts keep their cards.
kind: rule
status: active
concerns: [security, architecture]
activities:
  solution_architect: >
    A conversation that needs Rogo's facts gets every person tool from the catalog.
    It never keeps a list of its own, never mounts a toolset by hand, never passes a System's
    token to a model, and never offers an act outside the card.
  detailed_design: >
    A conversation that needs Rogo's facts gets every person tool (`personTools`).
    It never keeps a list of its own, never mounts a toolset's server by hand, never passes a
    System's token to a model, and never offers an act outside the card.
  planner: >
    A new conversational tool needs a catalog row and a `TOOL_ACCESS` row; a new purpose needs
    its open path calling `mountFor` / `mountForId` and `withToolsets`. The person's
    editor uses the same guard directly; every tool still needs its access row.
  coder: >
    For conversations, mount through `mountFor` / `mountForId` and `withToolsets` from
    `ConversationToolsets.port.ts`, never a hand-built catalog server. The person's editor
    uses the guard directly and asks before acts. Never call a catalog tool's `run` for a
    person outside `tool-guard.ts`; conversation acts keep their cards.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a conversation session open that bypasses mounting, an editor call that skips the
    same guard or its act confirmation, or a tool without `TOOL_ACCESS`. Editor-only reads and
    card-less acts must stay out of conversations. Cite the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [conversations, agent-toolsets]
paths:
  - apps/api/src/agent-execution/core/conversations
  - apps/api/src/agent-execution/core/ports/ConversationToolsets.port.ts
  - apps/api/src/platform/core/agent-toolsets
level: judgement
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/agent-execution/core/conversations/toolsets.ts
owner: platform
---

## Statement

A conversation the change adds or edits reaches the Rogo toolsets only through the one mounting
path, `mountToolsets`. Each tool the change offers it is wrapped with 12's tool guard, and an act
the change adds reaches a person in a conversation only as a card.

How a session gets its tools:

- The Rogo toolsets are `rogo-cr`, `rogo-work`, `rogo` and `rogo-ops`.
- Every purpose is offered the same tools: every catalog row offered to people (`personTools`).
  None keeps a list of its own. A site Ask and a full-access Ask follow `askAccessPolicy`.
- At every session open, its open path asks `mountToolsets` for the servers.
- `mountToolsets` keeps the catalog rows offered to people (`callers: 'any'`).
- It asks `ConversationAccess.offeredTools` for the person whose action opened the session: their
  grants ∩ the conversation's scope.
- It wraps each tool with 12's tool guard.
- A tool with no `TOOL_ACCESS` entry is never offered.

What the tool guard does on every call:

- The caller of the call is the sender of the running turn.
- The permission is read again.
- The customer is filled in, and every subject is held to it.
- The answer is redacted.

How an act reaches a person in a conversation, as a card (`act-card.ts`):

- It is filed as an approval request, after the same preflight its HTTP call makes.
- It is shown and waited on.
- It is decided by a person's click on the conversation's card route, which checks the clicker's
  own grants.
- It is never acted alone, whatever the policy says over HTTP.

That card requirement is for a conversation. The person's own Claude Code or Codex editor uses
the same permission checks without mounting a conversation, and asks before every act.

- The editor calls `POST /api/agent-tools/mcp`, with the same `offeredTools` / `callGuarded`
  checks.
- A shared act uses `CatalogAct.perform` to file and approve the request immediately as that same
  person.
- A card-less act calls its person runner directly, and refuses a conversation.
- Reads marked `editorOnly` also stay out of conversations.
- Cards remain unchanged (`_plans/every-tool-in-my-editor.md`, decided
  2026-10-21).

A headless step reaches the same tools through `rogo_tools` and `rogo_call` on its own server, and
through the same guard (`callGuarded`): held to its change request's customer, its acts alone only
where the policy says so and never on its own change request, every other act an approval request.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

One catalog, several ways in, one guard: a check that lives in one place is changed in one place,
and a model can never reach further than the person it acts for.
