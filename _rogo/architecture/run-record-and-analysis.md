---
id: arch.run-record-and-analysis
title: Run records and the Run Analysis Service — what a run leaves behind, and who reads it
description: How every change request run is captured into one immutable run record off the step's path, and how the Run Analysis Service, its only reader, answers questions about runs by rules or by models.
kind: architecture
status: active
concerns: [architecture, boundaries, persistence, data-model, security, reliability]
activities:
  solution_architect: >
    Design against the Constraints below and cite the ones your design touches. A design that
    reads a run record anywhere but in the Run Analysis Service, records from a step's path,
    changes a stored part, or lets a cross-run tool leave the asker's customer is a breach;
    change this document first if the design needs it.
  detailed_design: >
    Design against the Constraints below and cite the ones your design touches. A design that
    reads a run record outside run-insights/core/run-analysis, records from a step's path,
    changes a stored part, or lets a cross-run tool leave the asker's customer is a breach;
    change this document first if the design needs it.
  planner: >
    Keep recording and analysis apart: a phase that adds what a record holds adds an assembler
    and its source port; a phase that adds a question adds a rule check or an analysis kind.
    Neither phase edits the other area's core.
  coder: >
    Follow the Constraints. Write records only through RunRecordWriter, read them only through
    RunRecordReader and RunRecordCatalog from run-insights/core/run-analysis, and read what is captured from
    anywhere else only through CaptureLedger. Never call the recorder from the executor, an
    agent or workflow code.
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. A write to
    run_records outside the writer or purge(), a recorder call on a step's path, a record read
    outside run-insights/core/run-analysis, a write tool in run_record, or an unscoped cross-run
    tool are each a rejection on their own.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [run-record, run-analysis]
paths:
  - apps/api/src/run-insights/core/run-record
  - apps/api/src/run-insights/core/run-analysis
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/agent-execution/infrastructure/data/prisma/traceRetention.ts
    - apps/api/src/shared/infrastructure/data/prisma/PrismaEventLog.ts
owner: platform
---

## Summary

Every change request run leaves one **run record** in Rogo's own database (schema
`run_insights`): a manifest naming **parts** stored once by the SHA-256 of their bytes. An
`attempt` part holds an attempt's rows, a `transcript` part each harness transcript
(secret-scrubbed, gzip), a `code` part a git bundle of the attempt's commits; at seal the
CR-level parts follow (`cr`, `phases`, `redos`, `events`, `intake`, `work`, `workflow_history`,
`logs`, `asked`, `review_threads` — the review threads and review follow-ups as they stood). A record is a CR's `final` record or a `snapshot` of an unfinished one. An
assembler that cannot build its part returns a **gap** with a reason, so a record always says
what it is missing.

The run record is not stored in mutable BlobStore. Its parts and references remain in
`run_insights` under the immutable writer and audited purge contract; it shares digest code
with BlobStore, not its tables or deletion lifetime.

The **Run Recorder** (`run-insights/core/run-record`, in the run-insights domain) captures an attempt once its rows are complete, seals a
CR when it ends, and takes snapshots. An event consumer (`rogo-run-recorder`) makes capture fast
and a sweeper makes it complete; nothing on a step's path calls the recorder.

The **Run Analysis Service** (`run-insights/core/run-analysis`) is the only reader of run records. It answers
a question about one or more runs either by **rule checks** — pure functions over a typed
`RecordView` — or by a **model** on the operator's subscriptions, reading the record through the
`run_record` tools and the run's code through read-only checkouts. Every question, answer and
finding is stored. People, bots, pipeline steps and the audit and retrospective services ask it.

## Constraints

1. [judgement] **A record is immutable.** Its tables refuse every update and delete. The one
   exception is the purge, which empties a part's body but leaves its digest.
   - The tables are `run_insights.parts`, `records`, `record_parts` and `purges`; a trigger
     refuses every UPDATE and DELETE.
   - The exception is `run_insights.purge(digest, by, reason)`: it nulls a part's body, stamps it
     and logs the purge, leaving the digest.
   - The writer port has no update or delete method (`rule.run-record-immutable`).
   - To hold: the spec that keeps it exists and passes at code review, and no migration under
     `apps/api/prisma/migrations/` drops the run record's immutability trigger.
2. [judgement] **A record outlives its change request.** It holds plain ids and no foreign keys, and
   captures a change request's identity when it starts.
   - No foreign key points into `public`.
   - A `BEFORE DELETE` trigger on `change_requests` leaves a deletion trail the sweeper seals
     from.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
3. [non-blocking] **Recording is off the step path.** A recorder failure never fails a step. An
   attempt is captured only once it is marked ready for capture.
   - The change imports the recorder into no executor, agent or workflow code.
   - A step never takes a snapshot (`rule.recording-off-the-step-path`).
   - Ready means `activity_records.capture_ready_at` is set, after `postRun` and every session
     write.
4. [judgement] **Captures are final or incomplete.** A transient source failure leaves an incomplete
   capture the sweeper retries. Only a final capture is skipped.
   - The two states are `final` and `incomplete`.
   - Only a `final` capture lets the turn sweep delete its turns.
   - A snapshot never writes an attempt capture.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
5. [judgement] **Sealing waits for its sources.** Each source is read only once it is complete;
   after 30 minutes the missing part is a gap. The final record and its outbox row are written in
   one transaction.
   - The workflow history is read once Temporal describes the workflow as closed.
   - `event_log` is read once it holds the CR's terminal `cr.workflow.*` event.
   - The outbox row is in `sealed_outbox`; a relay publishes `cr.run_record.sealed`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
6. [judgement] **Only change requests started after the cutoff are recorded.** A change request
   started before the recording cutoff gets no record. Each sweep pass is bounded.
   - The cutoff is the `shared.sweep_cursors` value at key
     `run_insights.run_record_settings:recording_since`.
   - Release A preserves the legacy settings row as a compatibility projection; its changes are
     mirrored into the shared cursor.
   - Recorder queries and the deletion recorder read that shared cutoff.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
7. [code] [non-blocking] **Only analysis reads records.** The change imports the record readers only on the
   analysis side. Its recording side reads only the capture ledger.
   - The change imports `RunRecordReader` and `RunRecordCatalog` only in
     `run-insights/core/run-analysis`, their adapters and the composition root.
   - The recorder, the sweeper and the turn sweep read only `CaptureLedger`.
   - Rule: `rule.run-record-read-only-by-analysis`.
8. [judgement] **Analysis changes nothing.** Analysis has no write tool. Its run searches return
   only the asker's customer's runs.
   - No write tool in `run_record`.
   - A kind may mount read-only context tools beside its record tools — reads of work items,
     change requests and commits, registered in `AnalysisContextTools`; never a write tool.
   - `READ_ONLY_DISALLOWED_TOOLS` on every `held` analysis run and conversation.
   - A `checked` link runs only in a throwaway look-only copy.
   - `runs_find`, `runs_step_history` and `run_search` return only the asker's customer's runs;
     only `service` and `operator` askers cross customers.
   - Rule: `rule.run-analysis-read-only`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
9. [judgement] **Rule checks are pure.** A check reads only its view of the record: no I/O, no
   clock. The same record always gives the same answer.
   - The view is its `RecordView` (`rule.rule-checks-are-pure`).
   - Saved completion references are resolved from captured attempts by exact record id and
     selected assessment digest. Missing or ambiguous targets stay unavailable; the view never
     reads a live attempt or selects proof by recency. This is presentation of captured facts,
     not a second completion-policy decision.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
10. **Analysis models run on subscriptions only.** The analysis and conversation agents, and every
    fallback link, are subscription harnesses or the Null agent, never an API-key route. The
    chain is the assignment's.
    - The agents are those of `run_analysis` and `run_conversation`.
    - Rule: `rule.analysis-on-subscriptions-only`.
11. [judgement] **Analysis never takes a step's slot.** An analysis holds a lease kind of its own,
    outside the step cap, with its own cap. Hosted sessions take no slot.
    - The lease kind is `analysis`, outside `maxConcurrent`.
    - `Subscription.maxAnalysis` caps it alone.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
12. [judgement] **A finding's fingerprint is the record's own.** It is the check or kind, step,
    category and target, never an audit-log event.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.

## Rationale

- One record per run, with everything, so the history of a run has one source of truth and
  survives every retention window: Temporal's 24 hours, the turns' and harness files' 30 days,
  the worktree, the branch and the CR row itself.
- Capture from events and a sweeper, never from the step: recording must never slow or fail a
  change request, and activity events are at-most-once, so the sweeper is what makes it complete.
- One reader, so who saw what is one question, and the cross-customer rule is enforced in one
  place.

## Details

- The design, with every table, part and tool: `_plans/cr-retro/run-analysis-service.md`.
- The audit checks: `_plans/cr-retro/run-audit-service.md`; the retrospective kinds:
  `_plans/cr-retro/run-retrospective-service.md`.
- Env: `RUN_RECORD_SWEEP_INTERVAL_MS`, `RUN_ANALYSIS_READ_BUDGET`, `RUN_ASK_TOOL`
  (`.env.example`).
