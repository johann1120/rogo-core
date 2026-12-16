---
id: arch.conversations
title: Conversations — one base every chat is built on, a purpose plugs into it
description: The base every chat is built on — one record, one inbound path (check, echo, delivery), hold and flush, background re-open, one live state — and what a purpose adds.
kind: architecture
status: active
concerns: [architecture, boundaries]
activities:
  designer: >
    Design a chat as a purpose on the base conversation and cite the Constraints your design
    touches. A design that echoes a person's message from a purpose, holds or flushes messages
    itself, re-opens a session inside a request, adds a second inbound path beside `deliver` and
    `answer`, or branches on a harness id is a breach; change this document first if the design
    needs it.
  planner: >
    A new chat is one step: a `ConversationPurpose` (its key prefix, find, access, accept,
    turnText, reopen, end rule) beside the feature it is about, registered from the composition
    root. No route set, no echo, no socket path of its own.
  coder: >
    Follow the Constraints. Reach the base only through the ports
    `agent-execution/core/ports/ConversationPurposes.port.ts`, `Conversations.port.ts`,
    `ConversationStore.port.ts`, `ConversationRoom.port.ts` and `ConversationWorkspaces.port.ts`;
    agent-execution never imports a purpose. Every message and answer goes through `deliver` /
    `answer`; code a chat reads goes through `workspace` and `mountWorkspace`.
  reviewer: >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. An
    `owner.text` or `owner.answer` written anywhere but the base's echo point, a message sent to
    the model before it is echoed, a purpose that holds or flushes, a store query on the shared
    table that does not filter its purpose, or a branch on a harness id are each a rejection on
    their own.
functionalAreas: [conversations]
paths:
  - apps/api/src/agent-execution/core/conversations
  - apps/api/src/agent-execution/core/ports/ConversationPurposes.port.ts
  - apps/api/src/agent-execution/core/ports/Conversations.port.ts
  - apps/api/src/agent-execution/core/ports/ConversationStore.port.ts
  - apps/api/src/agent-execution/core/ports/ConversationRoom.port.ts
  - apps/api/src/agent-execution/core/ports/ConversationWorkspaces.port.ts
  - apps/api/src/agent-execution/infrastructure/data/prisma/PrismaConversationStore.ts
  - apps/api/src/agent-execution/features/conversations
  - apps/web/src/agent-execution/components/conversation
  - apps/web/app/(agent-execution)/conversations
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/agent-execution/core/conversations/ConversationService.ts
    - apps/api/src/agent-execution/core/ports/ConversationPurposes.port.ts
    - apps/web/src/agent-execution/components/conversation/Conversation.tsx
    - apps/web/src/agent-execution/components/conversation/useConversation.ts
owner: platform
---

## Summary

A **conversation** is a hosted session plus a **purpose** that plugs into it. Every chat — change
request intake, target chat, a CR step's interactive session, the retro follow-up, a joined
session — is one purpose on one base, so each gets the same capabilities: the person's message
lands at once, the model's live state shows, questions and answers, attachments, re-open after a
park, and the same rules for who may write.

| The base owns | A purpose adds |
|---|---|
| The record (`agent_execution.conversations`), open, send, queue, park, re-open, close | When it opens and what ends it |
| The transcript (`agent_session_events`, by session key) | Its own records (proposals, decisions, deliverables) |
| The person's message landing at once, the live state | Context added to each turn (target chat's `<target-state>`) |
| Questions, answers, hold and flush | Its own tools and their checks (`accept`) |
| The one inbound path, REST and socket | Which toolsets it may offer |
| The check point for who may read and write | The scope it lives in (customer, CR, work item) |
| The workspace: checking code out read-only, mounting it on a harness that reads extra directories, releasing it | Which code it reads (`workspace`: repositories and branches) |

A purpose (`ConversationPurpose`) is registered from the composition root by its id and session
key prefix: `target_chat` (`target-chat:<id>`), `cr_step` (a key with no prefix: the ticket id, no
row of its own), `plain` (any prefix no purpose claims). The conversation id is the domain id; a
conversation outlives its sessions, so its `state` (open, closed) and its session's
`hosted_sessions.status` (live, parked, ended) are two statuses, kept apart.

The design: `_plans/mvp-rework/02-base-conversation.md` ("The base's interface" is the one
statement of names and signatures).

## Constraints

1. **Only the base echoes a message.** A person's message and answer are written to the transcript
   only by the base. No purpose, route, bridge or socket handler echoes on its own.
   - A message is written as `owner.text` and an answer as `owner.answer`, by
     `ConversationService.deliver` / `answer`.
2. **A message is checked, then echoed, then delivered.** Nothing is echoed for a refused message,
   and nothing reaches the model that was not echoed first. Purpose context and system framing are
   exempt from being shown.
   - The checks run first: access, the context parse, dedup and the purpose's `accept`.
3. **Only the base holds and flushes messages.** A message typed while a question batch is open is
   a normal message, held until the batch closes and then sent in order. A purpose never sends held
   input itself.
   - A held message is `owner.text.held`; once the batch closes it goes, in order, `'next'`.
4. **A parked conversation re-opens in the background.** A message to a parked conversation is
   echoed, accepted at once and delivered by a re-open off the request. A session busy elsewhere is
   reported, never delivered to.
   - The message is answered 202.
   - A lease held elsewhere (`SessionBusyError`) is "busy elsewhere, try again", never delivery.
5. **One call at a time per key.** Each key's deliveries run in order in the api process, so a
   retried message is answered as a duplicate and accepted once.
   - A retried `localId` is answered `duplicate`, and the purpose's `accept` runs once.
6. **Every purpose shares one table, filtered by purpose.** One table holds every purpose's
   conversations. A purpose's store reads and writes only its own rows.
   - The table is `agent_execution.conversations`; a store touches only rows of its own `purpose`.
7. **Nothing branches on a harness id.** The harness comes from the assignment's execution profile
   through the runner registry, as for every other session.
8. **Every chat is one shared view.** A purpose adds to that view through its slots, never a second
   thread, status line or send path. The person's message shows at once; one the api did not take
   stays, with Retry.
   - A chat is `<Conversation>` over `useConversation`
     (`apps/web/src/agent-execution/components/conversation/`).
   - It holds the status line (`liveStateOf`, the same states for every harness), the thread,
     question sets, permission asks and the composer.
   - A purpose adds rows (`renderItem`), its own events through the purpose-event registry
     (`registerPurposeEvent`), and the `aside`, `below` and `composer` slots.
   - The person's message shows under its `localId` and the echo replaces it.
9. **The base owns the workspace.** A purpose only says which code it reads; the base checks it
   out, mounts it and releases it. A purpose never checks code out or removes a checkout itself.
   - A purpose names a repository and a branch, with a fallback, in `workspace(conv)`.
   - Its open path mounts it through `mountWorkspace` before `host().open` and wraps its params in
     `withWorkspace`.
   - The base checks it out read-only under `$DATA_DIR/worktrees/conversations/<id>/`, locked
     `rogo:<stack>:conversation:<id>`.
   - It mounts it only on a harness that reads extra directories (`readsDirectories`), with reads
     confined to `cwd` plus those folders.
   - It releases it on `close` after the session is gone, on a park other than `shutdown`, at boot
     for the sessions the api stopped under, and by a sweep of this stack's closed rows.
   - A failed open releases it, except when the session is already open
     (`SessionAlreadyOpenError`): that session is not this open's to tear down.

## In the browser

- `useConversation({ id, sessionKey? })` follows the conversation (the counted subscription of
  `useSession`) and sends through `/api/conversations/:id/{messages,answers}`; a purpose that must
  make the conversation first (target chat opens it on the first message) passes its own `deliver`.
- `liveStateOf(projection, pace, connected)` (`live-state.ts`) says received, starting again,
  working (a tool's label, writing, thinking), still thinking / not responding (the web's silence
  timer), your turn, waiting for you, held, parked, stopped or reconnecting. A held message says
  why on its row until its batch closes.
- The pop-out is keyed by conversation: `/conversations/<id>`, for any purpose (a CR step's id is
  its ticket's; `/sessions/<ticketId>` redirects there).

## Rationale

- Each chat built its own hosted conversation, and each got a different subset right: intake
  never echoed, target chat matched its pending row by text, typed text during questions became an
  answer in one chat and a comment in another. One base fixes each once, for every chat.
- A purpose that only fills hooks cannot get the order wrong: the base runs check, echo and
  delivery, so a refused message never shows and a shown one always reaches the model.
