# Code review — CR-5 One base conversation for every model chat: images, files, shared tools, your message at once

## Verdict

**Approved**

- Approve the K2 socket subset, but with one major catch: while every tab still sends over the socket, a failed transcript append now drops the owner's typed message with no visible refusal (f1).
- The subset itself is correct and tested: typed messages are recorded before they steer, they share one per-ticket queue with card answers, and card answers keep their logged best-effort echo.
- Criteria 1–2 fail for most of the phase: K1, K3, K4 and K5 have no code or test because phase 1's turn service and Conversation view are missing, filed out of scope as f3 together with the still-owed check:all and e2e:smoke.
- Criterion 3 passes: the typed append error propagates on purpose to client_message_failed. Criterion 4 holds for today's hosts, and the doc (conversations.md:498) leaves bounded delivery to the missing turn service.
- Criteria 5–7 pass: the queue reuses the repo's inline promise-chain idiom, only the planned bridge, spec and doc change, and the K2 writer-revert list matches the diff.
- m2's dispute of check.harness-change#12 does not stand: the item asks the change to state its gates, and conversations.md item 12 does. CLAUDE.md runs check:all when a phase completes, and this phase is blocked, not complete.
- A failed owner.text append still advances the turn cursor, which leaves an orphan turn id (f2, minor).

## Findings

- **f1** `apps/api/src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.ts:393` · major · correctness · static_confirmed
  - With K3 and K5 blocked, every tab sends over the socket, so a failed transcript append now silently drops the owner's typed message: the agent never gets it and the composer shows no error.
  - recordOwnerTurn rethrows the append failure. handleClientMessage catches it and only logs client_message_failed on the server, and nothing goes back to the room or the socket.
  - useSession.send adds an optimistic seq-0 row and emits user_message with no acknowledgement or timeout, so the row stays pending until a reload discards it.
  - Before this change the same failure logged owner_echo_failed and still steered the agent, as the remaining echoOwnerTurn comment says.
  - design.md:176 rightly prescribes fail-closed for a socket send, but pairs it with the HTTP route, whose 4xx/5xx returns text and files to the composer (design.md:150). Shipping the fail-closed half without any refusal signal leaves the owner with nothing.
  - Evidence: Read the code: AgentSessionBridge.ts:597–605 records before sendMessage and rethrows, :429–441 only logs, and useSession.ts:356–396 has no ack, error state or timeout.
  - Evidence: The spec 'a stale socket message does not steer when its append fails' asserts the drop (send not called, no owner.text emitted) and nothing client-visible.
  - ```
    await this.ownerMessage(ticketId, message);
    ```
- **f2** `apps/api/src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.ts:597` · minor · correctness · static_confirmed
  - A failed owner.text append still advances the turn cursor, so agent events relayed afterwards are stamped with a turn that has no owner message, and a retry opens yet another turn.
  - TurnClock.next() mutates the cursor before recordOwnerTurn's append at :598 can throw, and nothing rolls it back.
  - Thread.tsx:166 marks a reply only when an earlier owner turn shares its turnId, so the agent's continuing reply loses its reply marking.
  - Evidence: session-event-envelope.ts:29–33: next() increments turn and reassigns id unconditionally, and record() stamps with current().
  - Evidence: m2 reported a fault injection producing owner.text at t1 and the continuing agent.text at t2 after a refused send.
  - ```
    this.turnFor(ticketId).next();
    ```
- **f3** `_docs/conversations.md:342` · major · design_fit · static_confirmed
  - Phase 4 delivers none of its three Delivers: no HTTP message route, no shared Conversation view and no hosted-step shared-tool composition.
  - K1, K3, K4 and K5 have no diff. K2 lands only a text-only local queue, without turn rows, attachmentIds, retry dedup or delivery receipts.
  - The blocker is upstream: ConversationTurns, ConversationTurnStore and Conversation.tsx are absent, so the doer cannot close this within the phase's files. The doer discloses this, and a person must re-plan.
  - The phase's completion gates, pnpm check:all (required for infrastructure/agents edits) and e2e:smoke, have not run (conversations.md:461). They stay owed when the phase completes, not now.
  - Evidence: The working tree changes only AgentSessionBridge.ts, its spec and _docs/conversations.md (plus Rogo's plan.yaml).
  - Evidence: The doc itself records K1–K5 as blocked and check:all and e2e:smoke as not run (conversations.md:342–347, :461–467).
  - ```
    Phase 4 is blocked by missing earlier-phase implementations, not by a refused
    ```

## Dropped (uncited)

None — every finding cited a file in the worktree.
