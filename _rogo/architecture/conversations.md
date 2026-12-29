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
    Attest each Constraint by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. An
    `owner.text` or `owner.answer` written anywhere but the base's echo point, a message sent to
    the model before it is echoed, a purpose that holds or flushes, a store query on the shared
    table that does not filter its purpose, or a branch on a harness id are each a rejection on
    their own.
  code_review_l2: *code-review
  code_review_l3: *code-review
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
| The one inbound path, REST and socket; the Rogo tools, the same for every purpose (`personTools`) | |
| The check point for who may read and write | The scope it lives in (customer, CR, work item) |
| The workspace: checking code out read-only, mounting it where the session can read it, releasing it | Which code it reads (`workspace`: repositories and branches) |

A purpose (`ConversationPurpose`) is registered from the composition root by its id and session
key prefix: `target_chat` (`target-chat:<id>`), `cr_step` (a key with no prefix: the ticket id, no
row of its own), `plain` (any prefix no purpose claims). The conversation id is the domain id; a
conversation outlives its sessions, so its `state` (open, closed) and its session's
`hosted_sessions.status` (live, parked, ended) are two statuses, kept apart.

The design: `_plans/mvp-rework/02-base-conversation.md` ("The base's interface" is the one
statement of names and signatures).

### Ask — one purpose, a start per kind

Every "Ask" a person opens — plain **Ask** in the app header, **Ask about this CR**, **Ask about
this intake** — is one purpose, `assist` (key prefix `assist:`; the CR assistant's `cr-assist:` is a
legacy prefix of it, so a conversation opened before keeps its key, its resume anchor and its
transcript). What differs between them is data, never code (`agent-execution/core/assist/`,
`_plans/intake-reruns-and-ask-about-intake.md`):

- An Ask is opened by its **start** (`AskStart`: `kind` `ask | cr | intake | work_item`, `subjectId?`,
  `customerId?` for plain Ask, `firstAsk?`), through one route (`POST /api/assist`) and one service
  (`AskService`: open, reuse, re-open, session, caps). One open Ask per person and start: a second
  open, a reload or another window gets the same conversation; another person gets their own.
- A **kind** is one entry of the `AskStarts` registry, filled in the composition root: its
  customer, its subject's name, title and prompt lines, its code, the permission it is read and
  joined under. `cr` (`change-requests/core/assist-starts/cr.ts`): the CR's customer, "CR-12
  <title>", its repository at its branch, read under `cr.view`. `intake`
  (`change-requests/core/assist-starts/intake.ts`): the work item's customer, "B-20 intake 1", the
  prompt saying the shape is the person's call (the analyst's verdict only suggests it), its
  repositories, read under `work.view`. `work_item` (`work-tracking/core/assist-starts/work-item.ts`,
  "Ask about RQ-22" in the work item pane's header): the work item's customer, "RQ-22 <title>", the
  prompt saying it is groomed for as long as it lives (its edits offered as cards), its projects'
  repositories, read under `work.view`. `ask` (`agent-execution/core/assist/plain.ts`): no subject
  and no code; the person's only customer they may open an Ask on, the one they picked when they
  have several (`PICK_CUSTOMER` hands the opener the list), refused `NO_CUSTOMER` with none — and
  always the person's own grants on that customer, never Rogo-wide ones.
- Stored mode reserves full access for an all-access operator. Ask and target chat check grants
  at open and reopen, limit repository mounts to the visible projects and check each tool call.
  An earlier transcript with broader access stays separate. A grant change leaves any context
  already loaded into a running model in memory.
- Every conversation reaches the same Rogo tools through one guard, and its acts are cards:
  `rule.conversation-toolsets-one-guard`; how it works is `_docs/features/agent-interface.md` §12.
  A new kind is one registry entry and an `AskButton` — no service, route, purpose,
  activity, page or tool list of its own.
- `agent-execution/core/assist/pictures.ts` selects picture tools for each conversation and
  builds Core guidance from the mounted names. Full and confined Core Asks can draw Mermaid
  diagrams and before/after wireframes even without a workspace or catalog tools. A customer
  also enables mockups and code images. The running turn's sender must still have write access
  on every call. Stored pictures belong to the Ask under `ask_conversation`.
- When the Ask's subject identifies one product, `site_show_activity` draws its changes.
  `product/core/activity/core-activity.ts` resolves the subject again on each call, limits
  projects and request titles to the sender's `work.view` grants and uses `WorkActivity`
  for rows and totals. A missing or ambiguous product leaves the tool out.
- Site Ask retains opener-only tools under the site server. Work-item and form chats offer
  only diagram and comparison to their opener. The shared schemas in `assist/picture-events.ts`
  validate events before append. Core's `pictureEvents.registration.ts` checks payloads again
  and registers each renderer for the purposes that can show it.
- On the web one button (`AskButton kind subjectId? customerId?`) opens each Ask in its own window,
  through one opener page and one registered view (`AskView`). Its composer takes a file pasted,
  dropped or picked, stored under the Ask's customer and sent with the next message; the purpose's
  `accept` links it to the Ask and the turn names it in a `<files>` block, as the site Ask's does.
- The **site Ask** (a customer's Product site, `SiteConversations`) is one conversation per person
  and place: opening returns the current one, and a new one closes the others. Opening sends the
  agent nothing, so it never greets: its session starts with the person's first message. Re-opened after its
  session is gone, it starts from a **primer** (`site-primer.ts`): the earlier turns and the
  conversation's files, with the answer marked `summarised`; a session the host still holds
  resumes instead (`SessionHost.open` answers `resumed`). A turn the agent could not take (its
  session failed to open or relay, `session.status` `error`) reaches the site as an `answer` with
  `notAnswered`, in product words without the reason; the message stays undelivered and goes with
  the next one, and the primer leaves the notice out.
- A purpose may name what the person is looking at on each message (`contextLabels`): the base
  echoes them on `owner.text` (and on a held message) beside the text and attachment ids, so the
  person sees exactly what the agent was told. The site Ask labels up to three viewed subjects and
  adds a `<viewing>` block and a `<files>` block to the turn.

## Constraints

1. [judgement] **Only the base echoes a message.** A person's message and answer are written to the
   transcript only by the base. No purpose, route, bridge or socket handler echoes on its own.
   - A message is written as `owner.text` and an answer as `owner.answer`, by
     `ConversationService.deliver` / `answer`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
2. [judgement] **A message is checked, then echoed, then delivered.** Nothing is echoed for a
   refused message, and nothing reaches the model that was not echoed first. Purpose context and
   system framing are exempt from being shown.
   - The checks run first: access, the context parse, dedup and the purpose's `accept`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
3. [judgement] **Only the base holds and flushes messages.** A message typed while a question batch
   is open is a normal message, held until the batch closes and then sent in order. A purpose never
   sends held input itself.
   - A held message is `owner.text.held`; once the batch closes it goes, in order, `'next'`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
4. [judgement] **A parked conversation re-opens in the background.** A message to a parked
   conversation is echoed, accepted at once and delivered by a re-open off the request. A session
   busy elsewhere is reported, never delivered to.
   - The message is answered 202.
   - A lease held elsewhere (`SessionBusyError`) is "busy elsewhere, try again", never delivery.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
5. [judgement] **One call at a time per key.** Each key's deliveries run in order in the api
   process, so a retried message is answered as a duplicate and accepted once.
   - A retried `localId` is answered `duplicate`, and the purpose's `accept` runs once.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
6. [judgement] **Every purpose shares one table, filtered by purpose.** One table holds every
   purpose's conversations. A purpose's store reads and writes only its own rows.
   - The table is `agent_execution.conversations`; a store touches only rows of its own `purpose`.
   - `name` (at most 80) and `pinned_at` are the base's: written only through the conversation
     store's `rename` and `pin`, read by any purpose. `listOf` filters by `q` (the name or the
     subject's `ref.name`, any case) before its limit, and `pinnedOf` selects a match's pinned
     rows, the last pinned first.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
7. [judgement] **The change branches on no harness id.** The harness comes from the assignment's
   execution profile through the runner registry, as for every other session.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
8. [judgement] **Every chat is one shared view.** A purpose adds to that view through its slots,
   never a second thread, status line or send path. The person's message shows at once; one the api
   did not take stays, with Retry.
   - A chat is `<Conversation>` over `useConversation`
     (`apps/web/src/agent-execution/components/conversation/`).
   - It holds the status line (`liveStateOf`, the same states for every harness), the thread,
     question sets, permission asks and the composer.
   - A purpose adds rows (`renderItem`), its own events through the purpose-event registry
     (`registerPurposeEvent`), and the `aside`, `below` and `composer` slots.
   - The person's message shows under its `localId` and the echo replaces it.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
9. [judgement] **The base owns the workspace.** A purpose only says which code it reads; the base
   checks it out, mounts it and releases it. A purpose never checks code out or removes a checkout
   itself.
   - A purpose names a repository and a branch, with a fallback, in `workspace(conv)`.
   - Its open path mounts it through `mountWorkspace` before `host().open` and wraps its params in
     `withWorkspace`.
   - The base checks it out read-only under `$DATA_DIR/worktrees/conversations/<id>/`, locked
     `rogo:<stack>:conversation:<id>`.
   - It mounts it on a harness that reads extra directories (`readsDirectories`), with reads
     confined to `cwd` plus those folders. An Ask with full access mounts it on every harness:
     its reads are not confined, and the prompt names the folders.
   - It releases it on `close` after the session is gone, on a park other than `shutdown`, at boot
     for the sessions the api stopped under, and by a sweep of this stack's closed rows.
   - A failed open releases it, except when the session is already open
     (`SessionAlreadyOpenError`): that session is not this open's to tear down.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
10. [judgement] **Only the base stops a turn.** `Conversations.interrupt(person, key)` checks
    `canSteer`, runs in the key's order with `deliver`, and acts only on a turn in progress: an
    open session whose latest status since the turn began is a running one and that has no stop
    yet. It calls `SessionHost.interrupt`, then writes one `system.note` keyed `turn.stopped:…`;
    a failed interrupt writes nothing. The socket's `interrupt` goes through it. A steer
    (`priority: 'now'`) is a message, never a stop.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.

## In the browser

- `useConversation({ id, sessionKey? })` follows the conversation (the counted subscription of
  `useSession`) and sends through `/api/conversations/:id/{messages,answers}`; a purpose that must
  make the conversation first (target chat opens it on the first message) passes its own `deliver`.
- `liveStateOf(projection, pace, connected)` (`live-state.ts`) says received, starting again,
  working (a tool's label, writing, thinking), still thinking / not responding (the web's silence
  timer), your turn, waiting for you, held, parked, stopped or reconnecting. A held message says
  why on its row until its batch closes.
- `<Conversation>` is the one chat, and it owns every capability chats share: the status line
  (the live state, or a purpose's own line in its `statusLine` slot, with the base's controls
  always beside it), the person's one detail level (Focus / Normal / Verbose: its control, the
  filter and the rows' length), question sets, permission asks and approval cards, reconnecting,
  and the pop-out. A purpose turns capabilities on and adds its own pieces through slots
  (`renderItem`, `above`, `below`, `aside`, `actions`, `composer`, `composerNote`); it never
  replaces a part of the base, so a capability added to the base reaches every chat. It says only
  how it treats tool calls: `tools: 'level'` follows the level, `'hidden'` shows none (its own
  line's feed has them); `hide` leaves out its own rows, never a tool call.
- Each purpose registers its ONE view (`conversationViews.ts`, `registerConversationView(purpose,
  { View, title, tools })`, loaded by `registeredViews.ts`): the view renders the purpose's chat
  from `{ conversationId, placement }` alone, loading its context from the conversation's ref, so
  it shows the same pieces wherever it is. A purpose with none renders the base view
  (`ConversationView`).
- A chat's placement is `dock` (on its page), `dialog` (over it) or `window` (its own). The base
  owns the pop-out by it: docked and in a dialog ⧉ opens the window straight from the click, and
  while it is out the chat is one line with Bring back; a blocked window is a strip. In a window
  the base announces itself and offers no ⧉. No view wires a pop-out of its own, so a window can
  never also listen as its own opener and dock itself.
- The window is keyed by conversation: `/conversations/<id>`, for any purpose (a CR step's id is
  its ticket's; `/sessions/<ticketId>` redirects there). It renders the purpose's registered view
  in the `window` placement under the registration's `title`, so a window shows what its dock
  shows.
- A chat a person opens about a subject before it has an id opens its window by the subject: an
  Ask's opener, `/conversations/assist/<kind>/<subjectId>` (the CR assistant's old
  `/conversations/cr-assist/<crId>` redirects there), asks the server for the person's open Ask on
  the start (or opens one), then names its window by the conversation and shows
  `/conversations/<id>` — one window per conversation, whichever way it was opened. The browser
  remembers no conversation of its own.

## Rationale

- Each chat built its own hosted conversation, and each got a different subset right: intake
  never echoed, target chat matched its pending row by text, typed text during questions became an
  answer in one chat and a comment in another. One base fixes each once, for every chat.
- A purpose that only fills hooks cannot get the order wrong: the base runs check, echo and
  delivery, so a refused message never shows and a shown one always reaches the model.
