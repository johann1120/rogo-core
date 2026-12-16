# Code review — CR-15 Codex: one priced model request per rollout token_usage_record

## Verdict

**Revision requested**

Revise because the claimed Codex producer changes are absent from the reviewed worktree, leaving the pricing signals and fixed-reason diagnostics undelivered.

## Findings

- **F1** `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts:64` · blocking · correctness · static_confirmed
  - The promised fixed-reason diagnostic change is absent from the reviewed worktree.
  - tokenCountOf still forwards the raw parse exception, and no request parser emits invalid_counts, bad_timestamp or repeated_response_id.
  - ```
    lineSkipped('codex.rollout', line, error);
    ```
- **F2** `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.ts:182` · blocking · correctness · static_confirmed
  - Codex never reaches the designed pricing outcome event because its recorded session still supplies no requests.
  - priceRun returns immediately for an empty list, before agent.requests.priced or agent.requests.pricing_failed can tell the accounting outcome.
  - ```
    return { usage: usageOfRollout(text), requests: [] };
    ```
- **F3** `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.ts:182` · blocking · correctness · static_confirmed
  - The new per-request token and estimated-cost measurements are absent because every Codex recorded session still returns requests: [].
  - The pinned rollout fixture and requestsOfRollout implementation claimed by the delivery are also absent.
  - Evidence: git diff e336b6bd HEAD --numstat -- apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.ts apps/api/test/unit/agent-execution apps/web/test/e2e/work-tracking/work-items/intake-hosted.spec.ts produced no code changes.
  - ```
    return { usage: usageOfRollout(text), requests: [] };
    ```
- **F4** `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.ts:182` · blocking · correctness · static_confirmed
  - Known-model Codex runs still have no request estimates for the existing operator cost views.
  - The empty request list makes finalization retain the null harness cost.
  - ```
    return { usage: usageOfRollout(text), requests: [] };
    ```
- **F5** `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts:62` · blocking · correctness · static_confirmed
  - Invalid usage counts, timestamps and duplicate response ids have none of the promised rejection diagnostics.
  - The only rollout parser recognizes token_count and silently ignores every token_usage_record.
  - ```
    return payload.type === 'token_count' ? payload : null;
    ```
- **F6** `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts:60` · blocking · correctness · static_confirmed
  - A normal newline-terminated rollout still emits a parse-skip diagnostic for its empty final segment.
  - The claimed blank-line guard and second request scan are absent, so the documented diagnostic volume is not the implemented volume.
  - ```
    const parsed = JSON.parse(line) as { type?: unknown; payload?: unknown };
    ```
- **F7** `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts:64` · blocking · correctness · static_confirmed
  - Raw JSON parse errors still expose rollout text to the diagnostic logger instead of the promised fixed reasons.
  - The shared error scrubber removes credential patterns but does not remove arbitrary prompt text or personal data quoted by JSON.parse.
  - Evidence: A read-only node -e JSON.parse probe using synthetic text returned: Unexpected token 'p', "private-cu"... is not valid JSON.
  - ```
    lineSkipped('codex.rollout', line, error);
    ```
- **F8** `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.ts:182` · blocking · correctness · static_confirmed
  - The design's Codex pricing outcome event cannot run with the delivered empty request list.
  - The existing priceRun guard skips both pricing and its outcome log for these sessions.
  - ```
    return { usage: usageOfRollout(text), requests: [] };
    ```
- **F9** `apps/api/src/agent-execution/infrastructure/agents/harnesses/codex/rollout.ts:64` · blocking · correctness · static_confirmed
  - Raw JSON parse errors still expose rollout text to the diagnostic logger instead of the promised fixed reasons.
  - The shared error scrubber removes credential patterns but does not remove arbitrary prompt text or personal data quoted by JSON.parse.
  - Evidence: A read-only node -e JSON.parse probe using synthetic text returned: Unexpected token 'p', "private-cu"... is not valid JSON.
  - ```
    lineSkipped('codex.rollout', line, error);
    ```

## Dropped (uncited)

None — every finding cited a file in the worktree.
