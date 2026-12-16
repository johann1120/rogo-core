# Code review — CR-5 One base conversation for every model chat: images, files, shared tools, your message at once

## Verdict

**Approved**

- Approved as a preparation subset, with two majors to fix before F4 ships: run conversations now offer ask_person and show_sketch, but no screen can answer or show them (f1), and cross-customer conversations now lose their session, trace and cost rows (f2).
- Criteria 1 and 2 fail for most of the phase: F1's probe, F2's service integration, F3 and F4 are not built, as the doer states at _docs/conversations.md:519-525, so this approval does not close phase 5's follow-up requirements.
- Criteria 3 and 4 pass except for f2: new tool failures use the existing isError channel, and store errors propagate to callers that did not change.
- Criterion 5 is a minor miss: the single-customer rule is written twice in RunConversations (f4).
- Criteria 6 and 7 pass: every changed file outside _rogo/ is on the phase's file list, and the F1/F2 revert sets at _docs/conversations.md:551-552 match the diff.
- None of the 196 attested obligations is breached, so nothing is disputed, and both members' approvals stand.

## Findings

- **f1** `apps/api/src/infrastructure/wiring.ts:1921` · major · correctness · static_confirmed
  - Run conversations now offer ask_person and show_sketch, but the only web screen on them (FollowUpThread) neither shows nor answers a question, so a follow-up whose turn calls ask_person waits on an answer nobody can give.
  - LiveAnswer keeps only agent.text items and opens its session with ticketId null, so agent.questions and agent.sketch are dropped and there is no answer control.
  - The parked ask has no timeout: only the 15-minute idle reclaim ends the wait, and RunConversations.parked ignores an 'idle' park, so the follow-up shows 'Answering…' at least that long.
  - F1 composes these tools for F4's base Conversation, which is blocked, so shipping F1 alone opens the gap.
  - Evidence: The tools reach run conversations with no surface that can answer or show them.
  - Evidence: FollowUpThread.tsx:41 — `.filter((item): item is AgentTextItem => item.kind === 'agent.text' && item.ts >= since)`; :37 — `ticketId: null,`.
  - Evidence: In apps/web/src, runConversationSource (the run-analysis session source) is used only by FollowUpThread.tsx:32.
  - Evidence: compose-shared-tools.ts:12-14 adds showSketch and askPerson whenever hosted is true; ask-person.ts:21 awaits ctx.awaitOwnerAnswer.
  - Evidence: AcpSession.ts:539-549 parks the ask with no timer; env.ts:249 defaults AGENT_SESSION_IDLE_TIMEOUT_MS to 900_000; RunConversations.ts:179 — `if (why === 'idle') return;`.
  - ```
    hosted: true,
    ```
- **f2** `apps/api/src/run-insights/core/run-analysis/conversations/RunConversations.ts:99` · major · correctness · static_confirmed
  - A run conversation over more than one customer's records now stores a null customer, and openSession hands it to the session owner as '', which the uuid column agent_sessions.customer_id cannot hold, so the conversation's session, trace and cost rows are never written.
  - Only an operator, or a service asker without a customer, can open such a conversation; resolveScope refuses missing records, so the partly resolved branch is not reachable through the service.
  - Before this phase the conversation took ownerCustomerOf's customer (the asker's, else the first record's), so a cross-customer conversation was recorded under its first record's customer.
  - FeatureRunRecorder.begin catches the failed insert and only logs agent_session.feature_run.start_failed, so neither the person nor cost reporting sees the loss.
  - The design asks only that a mixed scope get no lookups or files; it does not ask the conversation to lose its owner.
  - Evidence: The null customer reaches a uuid column as '', and the recorder swallows the failure.
  - Evidence: RunConversations.ts:265 — `const customerId = conversation.customerId ?? '';` — and :268 passes it to featureOwner; run-conversations.spec.ts:676 — `expect(cross.customerId).toBeNull();`.
  - Evidence: PrismaSessionTracker.ts:31 — `customerId: params.owner.customerId,` — into a field declared `@db.Uuid` at schema.prisma:935; HostedSessions.ts:183-198 records every feature owner.
  - Evidence: feature-run-recorder.ts:142-147 catches the startSession error, warns and returns undefined, and finish() at :70-71 then records nothing.
  - Evidence: RunAnalysisService.ts:78-79 refuses a cross-customer scope only for an asker with a customer, and :88 throws on a missing record.
  - Evidence: The diff output was truncated, so the pre-change open() was not read; the earlier behaviour is inferred from ownerCustomerOf (RunAnalysisService.ts:338) and the expectation the phase edited at spec line 644.
  - ```
    records.every((record) => record.customerId === first.customerId)
    ```
- **f3** `apps/api/test/unit/agent-execution/run-conversations.spec.ts:658` · minor · tests · static_confirmed
  - The similar_work test only asserts the value its own fixture passes, so it cannot catch wiring.ts dropping includeSimilarWork: false.
  - build() at lines 457-463 re-creates the wiring callback, and workLookups defaults includeSimilarWork to true, so removing the flag at wiring.ts:1922 would put similar_work back into run conversations with no test failing.
  - Evidence: work-lookups.ts:16 reads `includeSimilarWork = true`, and no test runs the wiring.ts:1918-1923 callback itself.
  - ```
    expect(tools).toHaveBeenCalledWith({ customerId: CUSTOMER, includeSimilarWork: false });
    ```
- **f4** `apps/api/src/run-insights/core/run-analysis/conversations/RunConversations.ts:254` · minor · complexity · static_confirmed
  - The rule that every record resolves and all share one customer is written twice, in open() (lines 97-101) and openSession() (lines 253-259), and the two copies must be kept in step by hand.
  - One helper taking the records and the expected count would let open() and openSession() apply the same rule, and would help when f2 is fixed.
  - Evidence: RunConversations.ts:98-99 and :256-257 both compare the resolved count with the requested count and each customerId with the first record's.
  - ```
    const scopedCustomer =
    ```
- **f5** `apps/api/src/run-insights/core/run-analysis/conversations/RunConversations.ts:236` · minor · design_fit · static_confirmed
  - RunConversations compares a harness id ('none') in run-insights core, which rule.harness-id-not-branched allows only in a harness's adapter folder and wiring.ts.
  - The comparison predates this phase, which left it alone on purpose; a capability check, such as whether the harness can hold a hosted session, would replace it.
  - Evidence: _docs/conversations.md:634 records that the comparison predates the phase.
  - ```
    config.harness === 'none'
    ```

## Dropped (uncited)

None — every finding cited a file in the worktree.
