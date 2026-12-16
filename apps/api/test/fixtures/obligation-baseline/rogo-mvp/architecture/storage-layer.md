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
    Read and write through the owning port. Scope blob digests by domain, retain reader-needed
    documents before cleanup, and preserve transaction boundaries and immutable run records.
  reviewer: >
    Reject duplicate authoritative stores, cross-domain blob deletion, lost retained documents,
    changed audit semantics and weakened session fencing.
functionalAreas: [workflow, activities, cr-page, pipeline-view]
paths:
  - apps/api/src
  - apps/api/prisma
severity: blocking
delivery: summary
evidence: cite_file
owner: platform
---

## Summary

Each fact has one domain owner. Other copies are projections or exports and must be rebuildable
from that owner. Shared mutable content, sweep coordination through release A, and ordered
event history with durable delivery and confined CR-folder exports are implemented. Sweep
release B is prepared separately; its production prerequisites remain pending. Domain repositories remain the record store, and the
settings registry remains the settings store. This is not a generic replacement for Prisma
repositories.

## Constraints

1. **One owner per fact.** Active change request progress belongs to the CR state; the other
   records own their referenced payloads. Events and files do not independently derive current
   progress.
   - Progress belongs to `CrState`, durably exposed through `ICrStateReader`.
   - Activity records, tickets, sessions, documents and evidence own their referenced payloads.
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
   consolidated. Session epochs, subscription capacity and preview ownership stay in their domain
   tables.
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
7. **Change request folders are exports.** Durable state determines accepted progress. After
   cleanup, readers use state and record-owned retained revisions.
   - `IWorkspace` confines Rogo's CR-folder writes over `IGitService`.
   - Step commits carry the exact captured pre-result state generation/sequence, retained content
     in immutable `.retained/<digest>` files and a `state.json` manifest.
   - Stage only the current delivery's paths and derived export files, preserving parallel draft
     isolation.
   - The existing commit receipt stays.
   - Git and path helpers stay.

## Details

### Storage map

| Fact | Owner and existing store | Projections and planned destination |
|---|---|---|
| Domain entities | Per-domain repositories in Postgres | API views; repositories stay |
| CR progress | Workflow `CrState`, `cr_state_projection`, `ICrStateReader` | Compatibility status columns and UI; unchanged |
| CR controls | `cr_control_inputs` and durable source rows | Workflow input references; unchanged |
| Documents | `IProducedDocumentRepository`, revision metadata and scoped `document` blob refs | `produced_documents` latest hash index and retained worktree copies; content is in BlobStore |
| CR evidence | `ICrEvidence`, `cr_evidence` metadata; small payloads inline, large new payloads in scoped `evidence` blobs | State evidence references and rendered outputs |
| Attachments | Attachment metadata in `work_tracking.files`, links and scoped `content` blobs | Legacy disk fallback until the idempotent leased migration has retained each file |
| Verification output | Activity output's masked tail and bounded browser facts | Private Playwright state; no new log or screenshot capture in this plan |
| Settings | Platform settings registry over `SettingOverride` | Effective settings reads; unchanged |
| Run record | `RunRecordWriter`, immutable `run_insights` parts and records | Audits and analysis; unchanged, never BlobStore |
| Audit and analysis | Run-audit, analysis and retrospective domain repositories | Run insights and Grafana views; unchanged |
| Sweep leases | `ISweepLeases`, `shared.sweep_leases` | Release A atomically claims the legacy row too; eight old stores remain for compatibility |
| Sweep cursors | `ISweepCursors`, `shared.sweep_cursors` | All six settings tables copied and mirrored, including compatibility lease-value copies unused for coordination |
| Durable events | `IEventLog`, `PrismaEventLog`, `shared.event_log` / `shared.event_log_streams` | Existing `IEventLogRepository` readers; Redis is a projection after durable append |
| Outbox delivery | Existing `platform.agent_signal_outbox` has separate `signal` / `event` lanes; `sealed_outbox` and bot-hook deliveries retain their domains | Generic `EventDeliveryRelay` publishes exact TEXT envelopes; scoped signal queries never read or mark generic rows |
| Session events | `PrismaAgentSessionLog`, gap-free sequence by session | Hosted session replay and relay; unchanged |
| Session and capacity leases | `session_leases`, `subscription_leases`, `preview_leases` | Domain-fenced session writes and capacity checks; unchanged |
| Audit facts | `IAuditEmitter` to Loki and admin `/v1/logs` | Admin deduplication and audit timelines; synchronous/no outbox unchanged |
| Git and CR folder | `IGitService`, recorded worktree paths and step commits | Captured state and retained-content exports through `IWorkspace`; other git operations unchanged |
| Agent turns | Agent trace repository | Run-record capture; direct writes unchanged |

### Stores outside the shared layer

- Temporal history owns durable execution and replay. It does not become a content repository.
- Redis is transport; losing it must not erase required durable facts.
- Loki, Tempo and Prometheus own operational logs, traces and metrics under their retention.
- `DATA_DIR` scratch and harness runtime files are temporary execution inputs, not retained CR
  evidence; transcripts already have run-record capture.
- Session leases retain epoch checks inside the same SQL statements as fenced writes; a generic
  lease call must not replace that atomicity. Subscription and preview leases retain their
  domain meaning.
- The session event log already has its own ordered append and relay contract.
- Audit facts and immutable run records retain their distinct delivery and purge rules.

### Implemented content and sweep boundaries

`PrismaBlobStore` implements `IBlobStore` over `shared.blobs` and `shared.blob_refs`. Current
roles are `change-requests` / `change_request` / `document`, `change-requests` /
`change_request` / `evidence`, and `work-tracking` / `attachment` / `content`. Bodies are
canonical JSON, gzip bytes or identity bytes used by SQL backfill; all digests cover original
uncompressed content. A repeated digest keeps the first representation. Reference creation
shares the owner's transaction; owner rows do not cascade through a reference foreign key.
CR deletion has an explicit cleanup hook for parent cascades, while stranded reset removes
its refs with the reset. Attachment deletion and sweeping remove row, ref and unowned bytes
in that order. Domain-scoped references protect other owners sharing the same content.

Postgres blobs participate in database dumps: 14 daily dumps, default 10 retained pre-deploy
dumps and default 90 days of drive copies. Live deletion does not change older backups.
Attachment reads retain disk fallback while the leased, idempotent migration copies existing
files, commits their refs and removes migrated disk content. Attachment orphan cleanup uses
the existing one-hour grace.

`PrismaSweepLeases` implements fixed-TTL acquisition/release and same-holder re-entry. During
release A it atomically claims both shared and legacy rows; a savepoint rolls back both on a
refusal inside a caller-owned transaction. Legacy namespaces are the six settings tables
(`run_insights.run_record_settings`, `run_insights.run_audit_settings`,
`run_insights.bot_hook_settings`, `run_insights.run_retrospective_settings`,
`work_tracking.target_chat_settings`, `work_tracking.attachment_settings`) and
`platform.leases` / `work_tracking.leases`. Arbitrary new keys use only shared storage.

`PrismaSweepCursors` keeps exact text at keys of the form `schema.table:<old-key>`. Every row
of the six settings tables is copied, including unknown keys and encoded lease values. The
lease-value cursor copies are compatibility projections, not lease authority. Setters write
legacy then shared; legacy INSERT/UPDATE/DELETE triggers mirror late old-worker changes.
Recording and retrospective cutoffs survive under their namespaced keys, and recording SQL
and the deletion recorder read the shared cutoff. None of the legacy stores has been dropped;
release B requires release A to have run in production first. Its prepared patch stays outside
active migrations. Every A API/worker process must stop before the contract migration; no CR
in flight alone does not stop sweepers. Code-only rollback to A after drops is incompatible.

Migrations implemented at this checkpoint: `20261024100000_mutable_blobs`,
`20261024110000_cr_content_blobs`, `20261024113000_cr_blob_owner_deletion` and
`20261024120000_shared_sweep_expansion` and `20261025090000_durable_event_log`.

### Durable event boundary

`PrismaEventLog` implements `append` / `read`; concrete `appendIn` and `appendEventIn` participate
in caller-owned transactions. Stream names are `cr/<id>` or
`platform/<entity-type-or-workflow>/<entity-id-or-global>`. Existing event identities deduplicate
retries without consuming a sequence. `PrismaCrStateProjection` commits its event with state;
other transactional writers retain their own retry boundary. Batched cross-CR queries stay on
`IEventLogRepository` and `PrismaEventLogRepository`.

Generic outbox rows use `delivery_kind = event`, a UUID, cause `event:<internal-id>` and TEXT
`envelope`; logical signal rows use `delivery_kind = signal` and retain complete scoped subjects.
The envelope is the original ordered Redis field-string array. JSON key order and an absent
wire event id survive unchanged. Every signal read/mark filters its lane independently of type.

`DurableEventPublisher` commits history and delivery before `EventDeliveryRelay` attempts raw
Redis transport. The relay starts at boot, retries periodically and stops on the first failure.
Its raw publisher prepares consumer groups once per connection, again after reconnect, before
both queued delivery and non-transient orphan fallback. Redis Lua appends before setting a
30-day delivery-id deduplication marker. Shutdown drains the current relay before disconnect.
Frozen notification consumers keep the same `rogo:events` wire contract.

`retireEventArchiver.ts` imports the old group's pending and unread messages without transport
envelopes, commits before ACK, and uses an atomic pending/unread guard before group destruction.
Passes stop after 1,000 messages or 20 seconds and retry readiness later. Malformed or trimmed
pending messages refuse retirement. The old group is a migration source, not a current writer.
`cr.changed` remains transient; a deleted CR has no new history, while its original signal still
publishes and retains its source retry behavior on transport failure. Audit facts are unchanged.

Git operations stay on `IGitService`; `IWorkspace` confines CR-folder writes and exports
captured state with retained bytes in each existing delivery commit. Sweep release B remains prepared outside active migrations
until its production prerequisites are met.

See `_docs/storage-layer.md` for concrete ports, adapters, owner roles, retention and how to
add a store; `_plans/common-storage-layer.md` for rollout; `arch.cr-state` for CR state
ownership; `arch.attachments` for attachment lifetime; and `rule.run-record-immutable` for the
run record's blocking contract.
