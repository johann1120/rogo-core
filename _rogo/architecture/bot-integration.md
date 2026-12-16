---
id: arch.bot-integration
title: Bot integration — hooks out, one toolset in, a person approves what a bot files
description: How a customer's bot learns of finished work by signed hooks scoped to its customer, acts only through /api/mcp and the System routes, and files work only on a person's approval.
kind: architecture
status: active
concerns: [architecture, boundaries, security, persistence]
activities:
  designer: >
    Design against the Constraints below and cite the ones your design touches. A design that
    puts record content in a hook, delivers one customer's event to another's subscription,
    gives a bot a tool that skips its route's service or customer guard, or lets a bot file a
    work item or record a decision without a person's approval is a breach; change this
    document first if the design needs it.
  planner: >
    A new hooked event type is one step: its type in workflow.ts, its publisher and its entry in
    the hooked types. A new tool is one step: its input schema in @rogo/api-schemas, a thin call
    to the service its route calls, and its line in the guard spec.
  coder: >
    Follow the Constraints. Write a delivery only through the bot-hooks fold, sign every POST
    with its subscription's secret, keep hook bodies to ids and links. Write a tool as a call to
    the route's service behind the same customer check; never import a store from
    run-insights/features/bot-tools.
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. An unsigned
    delivery, a delivery to a subscription of another customer or to a built-in System, record
    content in a hook body, a tool that reads a store or skips the customer check, a decision a
    System records without approvedBy, a proposal filed without a person's accept, or an ops
    tool that writes anything but a proposal or returns a customer's content are each a
    rejection on their own.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [bot-hooks]
paths:
  - apps/api/src/run-insights/core/bot-hooks
  - apps/api/src/run-insights/features
  - apps/api/src/run-insights/infrastructure
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/platform/features/middleware/systems.ts
    - apps/api/src/run-insights/core/run-audit/RunAuditSweeper.ts
owner: platform
---

## Summary

A **bot** is a customer's System (an Auth0 machine client, `rule.systems-default-deny`) running
outside Rogo — the improvement bot, the next one. Rogo tells it that something finished with a
**hook**: a signed POST to the URL its subscription names, for the events of its own customer.
The bot then reads and acts through **one toolset**, Rogo's MCP server at `/api/mcp`, whose tools
call the same services as the System routes, behind the same customer guard. A bot never files
work on its own judgement: it proposes, a **person approves** — on the Work items page or the CR
page, or in a chat with the bot — and the decision records who approved.

The operator's own Claude Code or Codex session is a **person**, reached through
`POST /api/agent-tools/mcp`, not a System token. The same catalog and permission guard serve
every tool there. The editor asks before an act; a shared act is filed and immediately approved
by that same person, while an act without a card calls its person service path directly.
Conversations keep their existing tool lists and approval cards. This editor behavior was
decided on 2026-10-21 in `_plans/every-tool-in-my-editor.md`.

The area (`serving-bots`) sits in the run-insights domain (`apps/api/src/run-insights/`): `run-insights/core/bot-hooks` (subscriptions, the event → delivery fold, the
dispatcher's pass, its ports), its store (schema `run_insights`), the `rogo-bot-hooks` consumer and
the dispatcher's timer, a person's hook routes (`/api/systems/:id/hooks`) and the toolset
(`run-insights/features/bot-tools`).

## Constraints

1. [judgement] **Hooks carry no record content.** A hook body holds ids, states and the API paths to
   read what the event names. The bot reads the rest through its tools, under the guard.
   - The body is `{id, type, occurredAt, changeRequestId, customerId, data, links}`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
2. [judgement] **Hooks are signed and reach only their customer.** Every delivery is signed with the
   hook's secret. It goes only to a subscription of the event's customer, or to the operations
   System's.
   - The rule: `rule.bot-hooks-signed-and-scoped`.
   - Every delivery carries `X-Rogo-Signature: sha256=<HMAC(secret, raw body)>`.
   - It goes only to an active subscription whose System's customer is the event's customer.
   - The one widening: the operations System's subscription (no customer, not built in) receives
     every customer's events of its types, for the operator who watches every customer's change
     requests (_plans/change-request-agent-interface.md, 5.5).
   - Live delivery and a redelivery make the same check, `deliversTo`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
3. [judgement] **Hooks are delivered at least once, through an outbox.** Each matching subscription
   gets one delivery, retried until it lands or a day passes. The pull feed stays as the backstop.
   - The consumer writes one delivery per matching subscription, unique per subscription and
     event, so a redelivered event is a no-op.
   - The dispatcher posts it, retries with backoff and gives up after 24 h, keeping the failure.
   - One dispatcher pass runs at a time, under a lease row.
   - The pull feed is `GET /api/run-retrospectives`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
4. [judgement] **Secrets are shown once and kept encrypted.** The hook's secret is returned on
   create only; the row keeps it AES-GCM encrypted.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
5. [non-blocking] **The bot tools are guarded like the routes.** Each tool calls the service its
   route calls, through the same customer check, and refuses as the route would. A person is refused
   here.
   - The toolset is `/api/mcp`; the customer check is `allowsSystems`' rule.
   - A refusal maps to a tool error with the route's code.
   - A person is refused on this System HTTP MCP; their editor reaches the same catalog through
     the person-only route and guard described above.
   - `run-insights/features/bot-tools` never imports a store.
6. [judgement] **The ops toolset reads Rogo-wide, for operations only.** It serves the operator's
   ops bots, and only an operations System may use it. It reads across Rogo but never a customer's
   content, and its one write is a proposal.
   - It is `/api/mcp/ops` (`_plans/cr-retro/hermes-bot-platform.md`).
   - It reads providers and model entries, agents, the global assignments, the effective
     assignments of the proposals customer's repositories (`assignments_effective`),
     subscriptions, summed run costs, open change requests by number and status, the system
     status and the deployed SHA.
   - Only an operations System — a registered System of no customer — passes
     (`allowsSystems({ operations: true })`); a person and a customer's System are refused.
   - An operations System reaches no customer route and not `/api/mcp`, apart from the agent
     interfaces below.
   - Every ops tool but one only reads: none changes Rogo, releases or deploys, and none returns a
     customer's content (a title, a brief, a record).
   - A repository's id and name are not a customer's content: `assignments_effective` returns
     them, with the repository's project.
   - The one write is `work_item_propose`: a proposal into the System's proposals customer
     (`proposes_for_customer_id`), inert until a person accepts it there.
   - `work_item_proposals` returns the System's own proposals by id, key, status, link and the
     filed item's number — never the work item's title or text.
   - Through the editor, `assignments_effective` instead reads the person's selected customer
     under `cr.view`; the System's proposals-customer default and boundary do not change.
   - The two proposal names reach a person through `rogo` only, leaving the `rogo-ops` copies
     System-only.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
7. [judgement] **Agent interfaces write only under policy or approval.** They act for the operator,
   serve the operations System alone and read any customer's work. A write runs at once only when
   the policy in code allows it alone; any other waits for a person's approval.
   - They are `/api/change-requests/agent-interface/mcp` and
     `/api/work-items/agent-interface/mcp`.
   - A customer's System is refused with `OPERATIONS_ONLY`, a person with `SYSTEMS_ONLY`.
   - They read any customer's change requests and work items, each tool naming its `customerId`.
   - They write only as their `policy.ts` decides.
   - On a work item, the only call the facts allow alone is `mark_done`, when its change requests
     all completed and every "Done when" line is covered, re-checked in the write's transaction.
   - Every other call is stored in `agent_action_requests` and runs once, as asked, only after a
     person approves it on the person-only `/api/agent-approvals` routes.
   - The approval records the System as requester and the person as approver.
   - Each tool calls the service its route calls, with that route's checks.
   - Their signals (`cr.signal.*`, `work.signal.*`) are hooked events like any other, carrying
     ids, states and links only (_plans/change-request-agent-interface.md,
     _plans/work-tracking-agent-interface.md).
   - To hold: the spec that keeps it exists and passes at code review, and `.dependency-cruiser.cjs`
     keeps `agent-interface-calls-services-only`.
8. [judgement] **A bot proposes; only a person's approval files.** Every bot starts a work item with
   a proposal that does nothing until a person accepts it. A System records a person's decision on a
   finding only with that person named as approver.
   - The rule: `rule.bot-files-only-on-approval`.
   - Every bot proposes the same way, with `work_item_propose` on its toolset: `/api/mcp` into its
     own customer, `/api/mcp/ops` into the operations System's proposals customer.
   - One proposal per System and key, inert until a person accepts it on the Work items page; Rogo
     then files the draft as that person, with the System as reporter
     (`work-tracking/core/work-items/proposals.ts`,
     `_plans/cr-retro/bots-work-items-messaging-routines.md`).
   - A System records a person's decision on a finding only with `approvedBy`, and only on a
     finding it proposed on.
   - An accept links the work item it filed in the finding's customer; the decision reads
     `<approvedBy> via <system>`.
   - `TechDebtFiler` stays a person's accept, on the page or through `finding_decide` in that
     person's editor; a System never reaches it.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
9. [judgement] **A person may propose or act from their editor.** A person proposes work and decides
   findings from their editor as themselves. This never relaxes what a System needs approval for.
   - A proposer is `{ kind: 'system', id, name }` or `{ kind: 'person', sub }` on a person's page;
     model output replaces a person's identity with `you` or `person N`.
   - A person's work proposal keys and lists are scoped by both person and customer.
   - Accepting it uses the existing person route, files as the accepting person and names the
     proposer as reporter.
   - A person's proposal writes no `work.signal.proposal_decided` hook signal; its `systemId`
     remains a System uuid.
   - `work_item_create` files as the editor person.
   - Their `finding_decide` requires neither `approvedBy` nor a pre-filed work item; supplying
     either is refused.
   - These are the person's actions, after the editor's confirmation, and do not relax a System's
     approval requirements.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.

## Rationale

- Pushing beats polling for a bot that should answer within seconds; an outbox with a unique key
  per subscription and event makes the push at least once without a second copy, and the feed
  covers a bot that was down for longer than the retries.
- Ids and links in a hook, content through the tools, keep one place — the guard — deciding
  what a machine token may read; a hook URL is outside Rogo and may log what it receives.
- One toolset in Rogo rather than tools in each bot's repository keeps the customer guard in one
  place, and the next bot reuses it.
- A bot's chat is where the operator reads its candidates; recording their approval there, with
  their name, keeps "a person decides" true without sending them to the page.

## Details

- The design, with every table, route and tool: `_plans/cr-retro/improvement-bot.md`.
- Who a System is and what it reaches: `rule.systems-default-deny`.
- The retrospectives a bot reads: `arch.run-retrospectives`.
