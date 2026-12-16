# Sweep preservation baseline

Captured 2026-11-12 for `confirm-api-freeze-and-db-errors.md` step 7.pre, before the shared
sweep-runner migration. This records the implementation being replaced, including its gaps;
it does not prescribe new domain policy. Database transaction characterization is recorded
separately by the database-runtime work.

## Inventory boundary

The 25 `withSweep` call sites below are actual registrations/callbacks. The generic event-delivery
relay is constructed by `wireSharedPorts`, so it runs in both API and worker processes. The other
22 API names and two worker names have the owners shown below. All interval handles are unref'd.
Unless a row says otherwise, a timer's stop only clears its interval: it neither cancels nor waits
for an active pass, and the registration has no independent `stopped` flag. A migration must retain
explicit disable choices, boot work, wake paths and distributed claims; it must not impose one
blanket no-overlap policy where the current owner has another policy.

All source paths in the following tables are relative to `apps/api/src/`. `I` means the interval
passed by composition; named settings are read through the existing boot settings owner, not
re-read by the timer. No runtime database setting or production process was changed for this
baseline.

| Sweep name | Registration and composition caller | Interval / disable | Boot and wake | Local overlap / domain exclusion | Failure and stop |
|---|---|---|---|---|---|
| `event_delivery_relay` | `shared/infrastructure/events/EventDeliveryRelay.ts:startEventDeliveryRelay`; `infrastructure/wiring.ts:wireSharedPorts` (API + worker) | 1,000 ms default; no disable branch | Immediate pass; periodic outage retry | `EventDeliveryRelay.run` returns its existing running Promise; `outbox.exclusivelyEvents` owns the cross-process advisory lane | Relay logs first failed pass and recovery; outer `withSweep` catches uncaught failures. Async stop clears timer, sets relay stopping and drains active work |
| `dispatch` | `dispatch/core/loop.ts:startDispatchLoop`; API `index.ts` | `DISPATCH_SWEEP_MS`, default 60,000; `<=0` disables only this timer | No boot sweep | `sweeping` skips overlapping periodic passes; this does not serialize wakes; no loop-level distributed sweep lease | Warn `dispatch.sweep.failed`, heartbeat `passFailed`; success pulse only on resolved sweep; stop clears interval and pending wake timers, no drain |
| `dispatch_wake` | Same registration; `DispatchWakeConsumer` and `startConsumers.onDispatchWork` call `wake` | Fixed 1,000 ms timeout per customer; first wake owns the deadline | Invalidates immediately; burst dedupes by customer; not reset by later wakes | Independent of periodic `sweeping`; another wake after an evaluation starts can start another evaluation | Warn `dispatch.evaluate.failed`; stop clears pending timers. The current public `wake` still accepts new work after stop |
| `run_record` | `run-insights/infrastructure/data/prisma/run-record/RunRecordSweeper.ts:startRunRecordSweep`; `wireRunRecording` / API `index.ts` | `RUN_RECORD_SWEEP_INTERVAL_MS`, default 120,000; `<=0` off | No boot timer pass; separate run-record consumer remains active | Local `running`; shared sweep lease `run_insights.run_record_settings:sweep_lease`, 30 minutes, released in `finally` | Warn `run_record.sweep.failed`; timer-only stop |
| `run_retrospective_reconcile` | `run-insights/infrastructure/events/run-retrospectives/reconcile-loop.ts`; `wireRunRetrospectives` / API | `RUN_RETROSPECTIVE_RECONCILE_MS`, default 15,000; `<=0` off | No boot pass | Local `running`; reconciler's store lease, 5 minutes; analysis claims remain domain-owned | Warn `run_retrospective.reconcile.failed`; timer-only stop |
| `run_audit` | `run-insights/infrastructure/events/run-audit/sweep-loop.ts:startRunAuditSweep`; `wireRunAudit` / API | `RUN_AUDIT_SWEEP_INTERVAL_MS`, default 120,000; `<=0` off | No boot pass; event consumer independent | Local `running`; audit store lease, 10 minutes | `tracedTick` records ERROR/exception before rethrow; timer warns `run_audit.sweep.failed`; timer-only stop |
| `bot_hooks_dispatch` | `run-insights/infrastructure/events/bot-hooks/dispatch-loop.ts`; `wireBotHooks` / API | `BOT_HOOK_DISPATCH_MS`, default 5,000; `<=0` off | No boot pass | Local `running`; dispatcher store lease, 5 minutes; due delivery retry remains dispatcher-owned | Warn `bot_hooks.dispatch.failed`; timer-only stop |
| `base_conflict_propose` | `change-requests/infrastructure/events/base-conflicts/propose-loop.ts:startProposeLoop`; `wireBaseConflictProposals` / API | `BASE_CONFLICT_PROPOSE_MS`, default 5,000; `<=0` off | Immediately `requeueHeld(holder)`; every tick skips until that settles, even on rejection | Local `running`; each proposal claim/renewal belongs to proposer and conflict store, keyed by holder | Distinct requeue/pass warnings; recovery completion after stop does not recreate interval; active proposer is not drained by stop |
| `run_analysis_checkouts` | `run-insights/core/run-analysis/model/checkout-sweep.ts`; API `index.ts` | 6 hours default; no explicit off branch | Immediate pass; list queued/running analyses (limit 500), then sweep their complement | No timer guard or sweep lease; checkout ownership remains in checkout port | Warn `run_analysis.checkouts.sweep_failed`; timer-only stop |
| `reconcile` | `change-requests/core/reconcile/reconciler.ts:startReconcileTimer` (exported as `startReconciler` by its public barrel); API `index.ts` | `WEBHOOK_RECONCILE_INTERVAL_MS`, default 300,000; nonpositive/noninteger throws, cannot be disabled | No timer boot pass; push webhook/manual rescan/submit are separate early inlets into ticket reconciliation | Timer permits overlap; ticket state and repository operations retain their own claims/serialization | Warn `reconcile.sweep_failed`; timer-only stop |
| `agent_trace_retention` | `agent-execution/infrastructure/data/prisma/traceRetention.ts`; API `index.ts` | `AGENT_TRACE_SWEEP_INTERVAL_MS`, default 3,600,000; interval or retention days `<=0` off | No boot pass | No local guard or sweep lease; capture-aware deletion remains trace store's policy | Warn `agent_trace.retention.failed`; timer-only stop |
| `attachments` | `work-tracking/core/attachments/sweep.ts`; API `index.ts` | `ATTACHMENT_SWEEP_INTERVAL_MS`, default 3,600,000; interval or retention hours `<=0` off | Immediate pass | Local `running`; `Attachments.sweep` takes/releases attachment store lease, 5 minutes | Warn `attachments.sweep.failed`; timer-only stop |
| `product-attachment-ops` | `product/core/attachment-ops/AttachmentOpsWorker.ts:startAttachmentOps`; API `productAttachments.start` from `wireApiPorts` | 10,000 ms default; no off branch | Immediate pass | Local `running`; `product:attachment-ops` shared lease, 60,000 ms; pending limit 50, retry policy remains worker's | `withSweep` catches a rejected pass before the registration's outer catch, so outer `product.attachment_ops.failed` is currently unreachable for it; timer-only stop |
| `transcripts` | `change-requests/core/transcripts/transcript-sweep.ts`; API `transcripts.startSweep` from `wireApiPorts` | Same `RUN_RECORD_SWEEP_INTERVAL_MS`; `<=0` off | No boot pass | Local `running`; `change_requests.cr_transcripts:sweep_lease`, 30 minutes, held/released around copy | Warn `transcript.sweep.failed`; timer-only stop |
| `target_chat` | `work-tracking/core/target-chat/sweep.ts`; `wireTargetChat` / API | `TARGET_CHAT_SWEEP_INTERVAL_MS`, default 60,000; interval or idle minutes `<=0` off | No timer boot pass; API separately awaits `targetChat.recover()` | Local `running`; `TargetChatService.sweep` store lease, 5 minutes | Warn `target_chat.sweep.failed`; timer-only stop |
| `agent_approvals` | `platform/core/agent-approvals/sweep.ts`; `wireAgentApprovals` / API | `AGENT_APPROVAL_SWEEP_MS`, default 60,000; `<=0` off | No timer boot pass; API separately launches one `service.sweep()` with boot warning | Local `running`; service store lease (default 5 minutes) | Warn `agent_approvals.sweep.failed`; timer-only stop; separate initial pass is not tracked by this timer |
| `agent_signals` | `change-requests/infrastructure/events/AgentSignalConsumer.ts`; `wireAgentSignals` / API | `AGENT_SIGNAL_SWEEP_MS`, default 60,000; `<=0` off | No timer boot pass; API separately relays unpublished signals at boot; event consumer also invokes domain work | Local `running`; signal outbox `exclusively` owns relay exclusion; sweep has no outer shared sweep lease | Warn `agent_signals.sweep.failed`; timer-only stop |
| `work_signals` | `work-tracking/infrastructure/events/WorkSignalWatchConsumer.ts`; `wireWorkSignals` / API | `WORK_SIGNAL_SWEEP_MS`, default 300,000; `<=0` off | No timer boot pass; API separately relays unpublished work signals at boot; consumer wake remains separate | Local `running`; `WorkSignals.sweep` takes/releases injected `WorkSignalSweepLease`, 10 minutes; outbox owns relay exclusion | Warn `work_signals.sweep.failed`; domain reports lease/read failures; timer-only stop |
| `functional_areas_refresh` | `governance/infrastructure/git/InMemoryFunctionalAreaStore.ts:startFunctionalAreaRefresh`; API `index.ts` | `FUNCTIONAL_AREA_REFRESH_INTERVAL_MS`, default 600,000; `<=0` off | No timer boot pass; webhook refresh remains immediate regardless of timer off | No timer guard/lease; store has per-repository refresh/publication state | Warn `functional_areas.refresh.failed`; timer-only stop |
| `cr_intake_checkouts` | `change-requests/features/cr-intake/checkout-sweep.ts`; API `index.ts` | 24 hours default; no explicit off branch | Immediate pass; reads current open intake IDs | No timer guard/lease; read-only checkout engine owns per-intake serialization and ownership | `sweepOnce` catches and warns `cr_intake.checkouts.sweep_failed`; timer-only stop |
| `conversation_workspaces` | `agent-execution/core/conversations/workspaces.ts:startWorkspaceSweep`; API `conversationWorkspaces.startSweep` | 6 hours default; no explicit off branch | Immediate pass | No timer guard/lease; conversation/checkout ownership remains in domain/adapter | Warn `conversation.workspace.sweep_failed`; timer-only stop |
| `typical_times` | `change-requests/core/pipeline/in-flight/typical-times.ts:startTypicalTimesRefresh`; API `index.ts` | 1 hour default; no off branch | Immediate read; failed refresh retains current values | No timer guard/lease | Warn `in_flight.typical_times.refresh_failed`; timer-only stop |
| `invariant_monitor` | `platform/features/invariants/invariantMonitor.ts:startInvariantMonitor`; API `index.ts` | `env.INVARIANT_MONITOR_INTERVAL_MS`; `<=0` off | No boot interval pass | No timer guard/lease; violation latch controls repeat reports | Warn on failed sweep; errors only on newly reported violations, debug for known/clean; timer-only stop |
| `worker_restart_watch` | `shared/infrastructure/events/RedisWorkerRestart.ts:watchWorkerRestart`; worker `worker.ts` | 5,000 ms composition constant; no disable branch | No boot poll; compares restart timestamp against worker boot | `polling` skips overlap; stopped flag checked again after `latest()` await; no lease | `watch.onError` logs poll failure; stop sets stopped and clears interval, no drain; valid newer request also stops interval before shutdown callback |
| `leftover_reaper` | `change-requests/core/cleanup/leftover-reaper.ts:LeftoverReaper.start`; `wireLeftoverReaper` / worker | `CR_REAPER_INTERVAL_MS`, default 3,600,000; interval `<=0` or stack `unknown` off; runtime mode `report-only` remains separate | Immediate pass; duplicate `start()` is ignored | Local running/stopping guards; object labels/CR facts/preview leases govern destructive eligibility, not a broad sweep lease | Warn failed pass; stop sets stopping, clears timer and awaits `inflight`; current pass stops at object boundaries before clients close |

## Related timers that are not process sweep registrations

These must not be converted merely because a search finds `setInterval` or `setTimeout`:

| Owner | Timer lifetime and reason |
|---|---|
| `platform/core/agent-approvals/ApprovalService.ts:wait` | One approval wait's cross-process decision poll plus maximum wait timeout; cleared when settled |
| `models/infrastructure/agents/subscriptions/{slots,SubscriptionChatSlots}.ts` | A held subscription/chat slot heartbeat; release owns stop |
| `agent-execution/infrastructure/agents/sessions/SessionLeaseHolder.ts` | A particular hosted session lease renewal; lease-loss teardown owns stop |
| `change-requests/infrastructure/temporal/activities/{execute-activity,run-ask-sandbox}.ts` | Temporal activity heartbeats, bounded by the individual activity |
| `agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.ts` | A particular run's leash/nudge interval, stopped by run completion |
| `change-requests/core/pipeline/base-conflict/propose.ts` | A particular proposal lease renewal; proposer cleanup owns stop |
| `change-requests/core/step-in/intervention-watch.ts` | An active run's intervention poll, not a process maintenance pass |
| API and worker shutdown handlers | Force-exit ceilings, not repeat work |
| Worker invariant schedule (`ensureInvariantMonitorSchedule`) | A Temporal schedule with its own lifecycle/removal contract, distinct from the API in-process invariant timer |
| Redis consumers and session/event watchers | Blocking/watch loops and per-event callbacks remain behind existing consumer lifecycle ports; periodic backstops above may migrate without replacing these event paths |

## Preserved and deliberate changes

Preserve all boot choices, positive/zero validation distinctions, interval sources, local overlap
choices, distributed lease boundaries, holder identities, debounce behavior, work limits and
recovery paths above. In particular, a disabled periodic Dispatcher still accepts wakes, and wake
evaluations remain independent of its periodic `sweeping` guard.

The approved sweep-runner/diagnostics work intentionally changes only these lifecycle/reporting
facts when implemented and tested there:

- A stopped registration refuses subsequent/late scheduling. Dispatcher currently accepts a new
  wake after stop; its explicit characterization must be updated with a deliberate regression.
- Shutdown gets an explicit bounded stop/drain policy. Current timer-only stops do not imply that
  active work ended; timeout reports must retain that distinction. Existing relay/reaper drain
  guarantees remain at least as strong.
- A rejected callback produces a truthful failed terminal observation even where existing
  domain logging or `withSweep` currently catches it. Domain error text/privacy and retry
  behavior remain unchanged. `product-attachment-ops` specifically needs its failed observation
  before error swallowing; no warning is invented as baseline behavior.
- Unique operation/sweep identities must describe concurrent work, never assume an inherited
  sampler AsyncLocalStorage frame caused a stall.

Stop-point wording/provenance changes are owned by the freeze plan's Phase 11. The current park,
next-actions and readiness assertions listed below stay unchanged during database extraction,
transaction disposal and Git batching. They are not implicitly rewritten by the sweep migration.

## Observed verification

- Initial unchanged-implementation baseline: **231/231 tests, 22 files**, command below without
  the added characterization and extended timer files. Log: `/tmp/freeze-sweep-preservation-before.log`.
- Added fake-timer characterizations: **25/25**, covering eight guarded/unguarded timer families,
  boot/off/overlap/stop choices, failure recovery, disabled Dispatcher wakes and wake/sweep independence. Log:
  `/tmp/freeze-sweep-baseline-added.log`.
- Expanded retained command below: **332/332 tests, 28 files**, log
  `/tmp/freeze-sweep-preservation-final.log`. The first expanded run hit sandbox `EPERM` binding
  `127.0.0.1` in the reconciler HTTP file (315 passed, 9 failed); that exact file passed 9/9
  with loopback permission before the complete expanded corpus was repeated with that permission.
  No assertion or implementation changed to address the permission restriction.
- API typecheck, scoped ESLint and Biome pass. Logs:
  `/tmp/freeze-sweep-baseline-{types,lint,format}.log`. These are focused preservation checks,
  not `pnpm check` or e2e claims.

```sh
pnpm --filter @rogo/api exec vitest run \
  test/unit/shared/sweep-preservation.baseline.spec.ts \
  test/unit/dispatch/dispatch-loop.spec.ts \
  test/unit/shared/run-context.spec.ts \
  test/unit/shared/sweep-timer-frame.spec.ts \
  test/unit/platform/dispatch-progress-readiness.spec.ts \
  test/unit/platform/dispatch-heartbeat-readiness.spec.ts \
  test/unit/platform/workflow-task-sweep-readiness.spec.ts \
  test/unit/dispatch/dispatch-held-readiness.spec.ts \
  test/unit/platform/settings-readiness.spec.ts \
  test/unit/platform/model-uses-readiness.spec.ts \
  test/unit/change-requests/readiness-checks.spec.ts \
  test/unit/change-requests/park-resumer.spec.ts \
  test/unit/change-requests/step-park-outcome.spec.ts \
  test/unit/change-requests/decide/park-triage.spec.ts \
  test/unit/change-requests/decide/park-outcomes.spec.ts \
  test/unit/next-actions/park.spec.ts \
  test/unit/next-actions/baseline.spec.ts \
  test/port-contracts/next-actions \
  test/unit/settings-boot-consumers.spec.ts \
  test/unit/change-requests/base-conflict-propose-loop.spec.ts \
  test/integration/reconciler.int.spec.ts \
  test/unit/change-requests/leftover-reaper.spec.ts \
  test/unit/change-requests/agent-interface/worker-restart.spec.ts
```

## Migration implementation (2026-11-12)

All 25 registrations above now use the process `startSweep` facade; the two newer durable
assessment consumers use its explicit coalescing mode. Domain lease keys, boot/off rules,
periodic/wake independence and debounce keys remain with their existing owners. The deliberately
changed post-stop Dispatcher wake is refused. Domain-caught failures mark the shared pass failed.
The runner stops future registrations/ticks and drains with a truthful still-running timeout.
A single root span and pass identity parent the operation observations.

The source inventory remains a record of the original behavior. The bounded transaction watch
is a new registration, not a replacement domain policy. Native runtime sampling has its own one
process lifecycle; per-run lease/heartbeat timers and the owned assessment probe's lease renewal
remain explicit scheduling-fence exceptions. API/worker shutdown stops sweep starts before
clients close. Final verification results belong in the owning implementation plan.
