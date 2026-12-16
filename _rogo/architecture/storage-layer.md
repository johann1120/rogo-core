---
id: arch.storage-layer
title: Storage ownership and shared content
description: Every durable fact has one domain owner; shared content, sweep coordination, durable events and CR-folder exports stay behind ports.
kind: architecture
status: draft
concerns: [architecture, boundaries, state, persistence, concurrency, reliability]
activities:
  designer: >
    Identify the owning store for each fact and distinguish exports from authoritative data.
    Preserve run-record immutability and domain session fencing.
  coder: >
    Read and write through the owning port; a change request's facts only through ICrStore, a new
    one as a CrChange and a CrView field. Scope blob digests by domain, retain reader-needed
    documents before cleanup, and preserve transaction boundaries and immutable run records.
  reviewer: >
    Reject duplicate authoritative stores, a CR fact written or read outside the CR store,
    cross-domain blob deletion, lost retained documents, changed audit semantics and weakened
    session or generation fencing.
functionalAreas: [workflow, activities, cr-page, pipeline-view]
paths:
  - apps/api/src
  - apps/api/prisma
severity: blocking
delivery: summary
evidence: cite_file
owner: platform
base: crosscutting/data
explainedIn: _docs/storage-layer.md
---

## Summary

Each fact has one domain owner. Every other copy is a projection or an export and is rebuildable
from that owner. Every fact about a change request is the CR store's (`ICrStore`). Shared mutable
content is a domain-scoped blob store; fixed-TTL sweep coordination is shared sweep leases and
sweep cursors; ordered workflow-event history is a durable event log written before transport;
a CR folder is an export of stored revisions. Domain repositories remain the record store and the
settings registry the settings store: the shared layer is not a generic replacement for Prisma
repositories. The run record keeps its own immutable store.

## Constraints

1. **One owner per fact.** Every fact about a change request is owned by the CR store, which is
   its one writer and its one reader. Events, Temporal and files do not independently hold or
   derive any of it.
   - `ICrStore` (`change-requests/core/ports/CrStore.port.ts`) owns the change request's document
     (`CrView` in `change_requests.cr`: progress, asks, runs and rounds, phases, redos, step-ins,
     comments, review threads, merge conflicts, decision actions, the functional area list,
     inputs, evidence entries, submission checks, disputes, interventions, skipped plan steps,
     merge orders, review arrivals, the merged branch head, the stop point) and its child collections:
     attempts (`activity_records` and their placement), documents, evidence content, leases
     (`cr_leases`), transcripts (`cr_transcripts`), the outbox (`cr_outbox`) and a repository's
     decisions.
   - Only the store's adapter (`PrismaCrStore*.ts`) reaches those tables; the eslint rule
     `rogo/cr-facts-through-the-store` reports any other reach. The older domain ports
     (`ICrStateReader`, `IRunHistory`, `IPersonAskStore`, …) are kept, each implemented over the
     store.
   - The workflow holds the change request's id, generation and the version it last applied;
     every transition is written through the store (`applyCrChangesFn`).
   - Run history (the document's `runs`, placement and seat on activity records) is history, never
     read to decide progress.
   - Tickets, sessions, agent turns and model requests keep their own repositories, keyed by the
     attempt.
2. **Documents are retained before cleanup.** A worktree copy is an export, never the only
   surviving copy needed by a reader. Persistence failures prevent cleanup.
   - `ICrDocumentRetention` retains full documents and immutable revisions through
     `IProducedDocumentRepository`.
3. **Mutable content is scoped to its domain.** Equal bytes in different domains remain separate
   blobs. Content is deleted only after all references in that scope are removed, so one domain's
   cleanup cannot erase another's bytes.
   - `IBlobStore` stores content by `(scope, digest)` with explicit owner/role references.
   - Reference creation participates in the owner's transaction.
4. **The run record stays immutable.** Its tables and final captures keep their own writer and
   audited purge path, and never move to the mutable blob store. They reuse the canonical JSON
   and SHA-256 digest rules, not mutable tables or reference lifetimes.
   - The tables are `run_insights.parts`, `records`, `record_parts` and `purges`.
   - They never move to the mutable BlobStore.
   - The triggers in `20261004110000_run_records/migration.sql` refuse updates, deletion and
     truncation.
   - The exact exceptions are governed by `rule.run-record-immutable`.
5. **Coordination is not domain state.** Only fixed-TTL sweep leases and sweep cursors are
   consolidated. Session epochs and subscription capacity stay in their domain tables; preview
   and verification-run ownership is the CR store's (`cr_leases`).
   - Domain `takeLease` ports remain the boundary for existing sweepers.
6. **History precedes transport.** Durable workflow-event history is written in the owner's
   transaction, before the event is relayed. A few events and the audit facts are the stated
   exceptions.
   - `IEventLog` owns durable workflow-event history in `shared.event_log`.
   - Counter-row locks allocate independent per-stream sequences.
   - Append in the owner's transaction, lock owner before counter, and retry the complete
     transaction on serialization/deadlock failure.
   - The existing outbox's generic event lane commits the exact TEXT wire-field envelope with
     history, then relays it to Redis.
   - Consumer readiness and the bounded legacy backlog import precede delivery.
   - `cr.changed` bypasses history.
   - A known deleted-CR event keeps its original transport without inventing history.
   - Audit facts retain their synchronous, nonthrowing emitter with no outbox.
7. **Change request folders are exports.** The store determines accepted progress. After
   cleanup, readers use the store and record-owned retained revisions; nothing reads the CR
   folder back as a source.
   - `IWorkspace` confines Rogo's CR-folder writes over `IGitService`.
   - Every stored revision is an export entry on the change request's outbox, put there in the
     revision's own transaction; a step's delivery writes only its own attempt's entries into the
     worktree, each path at its newest revision, and marks them exported
     (`ICrStore.outbox.acknowledge`) once written. The CR folder is never committed: the git adapter
     keeps it out of every commit and every squash (`_plans/cr-lands-as-one-commit.md` 1.3).
   - No `state.json`, `.retained/` or `trace.ndjson` is written.
   - A decision file (`_rogo/decisions/<id>.md`) a change request writes is kept as its revision
     in the store's repository-scoped decisions and goes out to its branch through the same export.
   - Stage only the current delivery's paths, preserving parallel draft isolation.
   - The existing commit receipt stays.
   - Git and path helpers stay.
8. [code] **The store's fence takes no exceptions.** No code outside the CR store's adapter
   reaches a CR table, and the lint rule that says so has no allow-list.
   - `rogo/cr-facts-through-the-store` (`eslint-rules/cr-facts-through-the-store.js`) refuses an
     `allow` option; `eslint.config.js` leaves out only
     `change-requests/infrastructure/data/prisma/PrismaCrStore*.ts`, the specs and test helpers.
   - A new CR table is added to the rule's lists in `eslint-rules/cr-facts.json`.
   - `pnpm cr-facts:check` (`scripts/cr-facts-check.mjs`) exits 1 when any file outside the store
     reaches a CR table.
9. [code] **Missing stored content fails loudly.** A reader that hydrates content from the blob
   store throws when the content is missing; it never stands in empty or partial content.
   - Document revisions: `PrismaProducedDocumentRepository` throws on a missing retained blob.
   - Evidence: `evidencePayloadOf` (`change-requests/core/state/cr-store-evidence.ts`) throws on
     missing content, a non-object payload or a digest that does not match.
10. [design] **New background work waits for both processes.** A schema change expands first;
    background processing that relies on it is enabled only once the api and the worker both run
    the new code.
    - New columns are nullable for old rows and new tables additive; no destructive cleanup
      ships in the same migration.
    - Where an old writer could still overwrite a new row, a compatibility trigger fences it
      (`source_write_nonce` on `dispatch.judgements`,
      `20261112110000_change_impact_legacy_write_fence`).
11. [design] **A new blob role brings its cleanup.** A new owner and role on the blob store
    names every deletion, reset and cascade path that removes its references before the role is
    used.
    - The reference is created in the owner's transaction (`IBlobStore.refIn`).
    - Bytes go only when no reference in the scope remains (`PrismaBlobStore.delete` locks the
      blob first).

## Details

### The CR store's fence

Every write through `ICrStore` runs in one transaction and passes three checks, in this order
(`crFenceDecision`, `change-requests/core/domain/cr-store/apply.ts`):

- **Generation.** A write at another generation is refused for good and never retried; only
  `recoveryStarted` moves the generation.
- **Receipt.** `cr_outbox.op_id` is unique per change request: the same id with the same change
  returns its stored receipt and writes nothing; with another change it is refused.
- **Version.** A stale version is refused with the current document.

The document, its index columns, an outbox row per change and the durable event commit together.

The storage map, the blob roles and their lifetimes, sweep release A and the prepared release B,
the event relay, run history and the migrations are explained in `_docs/storage-layer.md`;
`arch.cr-state` covers CR state ownership, `arch.attachments` attachment lifetime and
`rule.run-record-immutable` the run record's exact exceptions.
