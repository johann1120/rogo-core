---
id: arch.target-chat
title: Target chat — a conversation purpose for talking to a model about a target, proposals a person decides
description: How a person talks to a hosted model about a target (a form draft today) as one purpose on the base conversation, how a target is one adapter, and why the model only ever proposes.
kind: architecture
status: active
concerns: [architecture, boundaries, security]
activities:
  designer: >
    Design against the Constraints below and cite the ones your design touches. A design that
    gives a target a tool that writes, applies a proposal on the server, reads a later request's
    customer instead of the conversation's, or adds a route, session type or transcript store for
    one target is a breach; change this document first if the design needs it. The conversation
    itself — its record, routes, send, hold and live state — is the base's (`arch.conversations`);
    target chat is one purpose on it.
  planner: >
    A new target is one step: a `ChatTarget` beside the feature it is about (its ref, state and
    proposal schemas, its describe, its read tools), registered from the composition root. No
    route, no session type, no store.
  coder: >
    Follow the Constraints. Reach target chat only through its routes and the port
    `work-tracking/core/ports/ChatTargets.port.ts`. A target's tools read through the feature's
    services for the conversation's stored customer. Messages go through the base's `deliver`;
    target chat never echoes, holds or re-opens itself, and its store filters
    `purpose: 'target_chat'`.
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. A target
    tool that writes, a proposal applied anywhere but the caller's own write path, a session
    that loads a writing tool, a conversation a System can open, or a second chat engine beside
    the base conversation are each a rejection on their own.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [target-chat]
paths:
  - apps/api/src/work-tracking/core/target-chat
  - apps/api/src/work-tracking/core/ports/ChatTargets.port.ts
  - apps/api/src/work-tracking/core/work-items/chat-target.ts
  - apps/api/src/change-requests/core/pipeline/base-conflict/chat-tools.ts
  - apps/api/src/work-tracking/features/target-chat
  - apps/api/src/work-tracking/infrastructure
  - packages/api-schemas/src/work-tracking/target-chat
  - apps/web/src/work-tracking/components/target-chat
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/work-tracking/core/target-chat/TargetChatService.ts
    - apps/api/src/work-tracking/core/target-chat/targets/form.ts
owner: platform
---

## Summary

A **target chat** is a person's conversation with a hosted model about a **target** — a form
draft today (the work item pane), a document, a change request or a run tomorrow. The model reads
the target and **proposes** changes; a person accepts or dismisses each proposed field, and the
caller applies an accepted value through its own write path.

A target is **one adapter** (`ChatTarget`, `work-tracking/core/ports/ChatTargets.port.ts`): what points at it,
its state, what the model may read and what it may propose. Target chat is **one purpose** on the
base conversation (`arch.conversations`, `agent-execution`): the base owns the conversation record
(`agent_execution.conversations`, `purpose = 'target_chat'`), its routes, the one inbound path
(check, echo, delivery), holding a message while questions are open, the background re-open and
the live state. The purpose (`work-tracking/core/target-chat`, in the work-tracking domain) owns
what is target chat's own — its key `target-chat:<id>`, opening the hosted session on the first
message, the per-turn `<target-state>`, the working folder and the files in it, the `propose`
tool, the proposals and decisions (schema `work_tracking`), closing and the idle sweep. The generic
`form` target takes its form from the caller (a descriptor), so a new form needs no adapter at all.

`agent-execution/core/assist/pictures.ts` gives the opener of a `work_item` or `form` chat
`site_draw_diagram` and `site_show_comparison`. Both emit inline events without uploading
files. Merge-conflict chat gets neither. The site and customer-scoped Core Asks can upload
pictures. A work-item chat keeps its mockup as a proposal until the person accepts it.

The `work_item` form declares a `mockup` field carrying `{ title, html }`, bounded separately
from Markdown. Its read-only `mockup_check` checks one complete HTML document, before/after
markers and external resource load sites, and returns repairs or ok. Scripts, comments and prose
are not mistaken for load sites. The work-item guide asks for realistic screens in Rogo's tokens;
`form` and `merge_conflict` retain their wireframe guide, and existing wireframe fences still draw.
How a mockup is authored has one owner, `mockupAuthoring(look, { scripts })` in
`work-tracking/core/domain/mockup.ts`, beside `mockupErrors`: the work-item guide uses it with
Rogo's look and scripts allowed, the site prompt with the site's look and no scripts. Each caller
adds only its own delivery line.

## Constraints

1. [judgement] **The model proposes; a person decides.** No target tool writes. A proposal is
   checked and stored, and the server never applies a decision.
   - Rule: `rule.chat-proposes-never-writes`.
   - `propose` checks its changes against the target's proposal schema with the latest state and
     stores them.
   - A person's decision is one row per field.
   - A mockup remains a proposal until Accept: the caller uploads the HTML as the person and
     inserts its encoded attachment reference into the description. The work item's own save
     links it; Dismiss uploads nothing. The check never uploads or invents an attachment id.
   - Both docked Accept and a pop-out await the page's apply before recording acceptance; the
     form bridge acknowledges completion or reports an upload refusal. A refused upload stays
     undecided and can be retried. Rendering uses the attachment sandbox (`arch.attachments`).
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
2. [judgement] **The session only reads.** It reads only its own working folder and the code its
   target names, with every writing tool disallowed and no setting sources.
   - It loads `Read`, `Grep` and `Glob` over its own working folder and its mounted workspace,
     confined to those folders, plus the target's tools.
   - The mounted workspace is the code its target names (`repositoriesOf`): a work item's
     projects, a merge conflict's CR repository.
   - Only the customer's repositories, checked out read-only by the base (`arch.conversations`,
     Constraint 9).
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
3. [judgement] **The state travels with each message.** The caller sends the target as the person
   sees it, so the model always reads what the person sees. No unsaved draft is stored on the
   server.
   - A pop-out window (`/conversations/<id>`) has no form: it asks the window that holds the form
     for its state and descriptor before each message.
   - It hands an accepted proposal back to that window to apply (`formBridge.ts`).
   - With no form open it takes no message.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
4. [judgement] **One customer, stored at open.** The customer is read once; every tool, file and
   project read after is for that customer.
   - It is read with `customerOf(ref)`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
5. [judgement] **The opener talks; Systems do not.** Only the person who opened a conversation
   sends, decides, closes or joins its room. A System is refused by the default deny.
   - The purpose's `access.write` says so at the base's one check point, before anything is
     echoed.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
6. [judgement] **The activity is the target's to allow.** A caller may name one of the target's
   allowed activities; its assignment at customer scope picks the agent.
   - An agent that cannot hold a hosted session is refused (`NO_AGENT`).
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
7. [judgement] **Nothing outlives its use.** A conversation closes with its panel or when idle,
   through the base's close. Its session, room, workspace, folder and files' links go with it.
   - It closes through the base's `close`.
   - Its session, room and workspace go with the base; the workspace also on a park and by the
     base's sweep.
   - Its folder and its files' links go with the purpose's `onClosed`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.

## Rationale

- Run conversations and change request intake each built their own hosted chat; a third and
  fourth were coming. One base conversation keeps the session, the transcript, the inbound path
  and the live state in one place, and target chat is the first purpose built on it; a second
  chat engine means one beside that base. What stays target chat's own is what a target is about:
  its state, its tools, its proposals and its sweep.
- A proposal landing in the field it changes keeps the person looking at the form, not the
  chat, and keeps the decision theirs.

## Details

- The design: `_plans/target-chat-and-attachments.md`; the base it sits on:
  `_plans/mvp-rework/02-base-conversation.md` and `arch.conversations`.
- The files a person attaches: `arch.attachments`.
- In the browser target chat is `<Conversation>` with its proposal rows and its earlier-proposals
  list in the base's slots (`apps/web/src/work-tracking/components/target-chat/TargetChat.tsx`);
  `useTargetChat` opens the conversation on the first message and hands the message to
  `useConversation` with the target in `context`.
