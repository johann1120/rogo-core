# Storage layer

How Rogo stores what it knows: which port owns each fact, where its bytes live, and what every
other copy is. Each fact has one owner; everything else is a projection or an export rebuilt from
it. Every fact about a change request is owned by the CR store, `ICrStore` ("Facts, projections and
stores kept separate" below). Shared mutable content, sweep coordination (release A, with its
legacy compatibility stores), durable event-log delivery and CR-folder exports sit beside the
domain repositories, which stay the record store. Sweep release B is prepared separately and not
active ("Migrations and backfills").

The rules are `arch.storage-layer` (`_rogo/architecture/storage-layer.md`), cited here by
obligation id (`arch.storage-layer#<n>`); this document explains them and does not restate them.

## Blocks and boundaries

| Block | Current port and adapter | Store and responsibility |
|---|---|---|
| Domain records | Each domain's repository ports and Prisma adapters | Domain schemas; entity identity, relationships and metadata remain domain-owned |
| CR store | `ICrStore` (`change-requests/core/ports/CrStore.port.ts`), `PrismaCrStore` and its `PrismaCrStore*.ts` siblings; `FakeCrStore` | `change_requests.cr` (the document `doc`, a `CrView`, with its generation, version and index columns), `cr_outbox`, `cr_leases`, `cr_transcripts`, `activity_records`; every CR fact, progress included — "Facts, projections and stores kept separate" below |
| CR progress and run history | `ICrStateReader` / `ICrStateProjection` (`CrStoreStateProjection`), `IRunHistory` / `IRecordPlacement` (`CrStoreRunHistory` / `CrStoreRecordPlacement`) | The domain ports kept, each implemented over `ICrStore`: `doc.progress`, `doc.runs`, and the placement columns on `activity_records` |
| Product context | `AreaStore`, `IdeaStore`, `DescriptionStore`, `NoteStore`, `FeatureLinkStore`, `AreaMappings`, `AreaSynchronizationStore`, `ProductAreaActivation`, `ProductReceipts`, `AttachmentOps`, plan check/filing stores | `product` schema; nested areas/content, product work context and versioned direct-area sets, repository-qualified mappings, recoverable publication, verified offline activation, append-only revisions, receipts and ordered attachment outbox |
| Ticket boards | Product ports, Prisma adapters and in-memory fakes | `TicketBoardConnections` owns `product.ticket_board_connections` (pair, sealed token, columns, labels, group, modules with Product IDs and switches, catch-all item and owner). `TicketTriageStore` locks each ticket in `product.ticket_triage` and indexes its open question round and pending Done check. The document retains the label and operation ID of a confirmed Status write across follow-ups. `TicketPreviews` stores verdicts, planned operations and evidence digests in `product.ticket_previews` for 15-minute runs. Saving prunes expired previews. `TicketTriageFailures` keeps one row per failing ticket in `product.ticket_triage_failures` (attempts, last failure category, first and last failure, when triage gave up, whether the failed label was written); it is deleted when the ticket succeeds or restarts. |
| Product owner controls | `ProductWorkPolicy`, `RequestHolds` (`product/core/ports/`), `PrismaProductWorkPolicy` / `PrismaRequestHolds`, `FakeProductWorkPolicy` / `FakeRequestHolds`; `OwnerHolds` (`dispatch/core/ports/`) reads holds per work item | `product.work_policies`: one row per product with its `accept`, `start` and `release` mode (`manual` or `auto`, `manual` when there is no row), who set each and a version a write must match. `product.request_owner_holds`: one row per request with who held it, when, the change requests the hold paused and the hold's and release's operation ids, released in place so a replay answers what it did. |
| Monday work links | `TicketWorkLinks`, `PrismaTicketWorkLinks`, `FakeTicketWorkLinks` | `product.ticket_work_links` holds one reservation per connection and create key, including direct work. Each reservation stores either a parent ID for a child or a group ID for top-level work. The connection lock protects the rolling daily count. The key lock protects the Development item ID, proposal decision, work item, link update and last mapped status. Direct reconciliation checkpoints use `ISweepCursors`. See [ticket triage](features/ticket-triage.md). |
| Person preferences | `PersonPreferences` | `platform.person_preferences` and receipts; one value per person/key, rebased settings and monotonic `product.seen` |
| People and grants | `PeopleStore` via `PrismaPeopleStore` | `organization.people`, `person_identities` and `person_grants`. The provider and subject identify one person. Revocation sets `revoked_at` and preserves bootstrap history. |
| Project writes | `OrgWrites` | `organization.projects` versions and `project_write_receipts`; create/rename only, independently of frozen org CRUD |
| Work-item creation | `WorkItemCreator` | `work_tracking.work_item_create_receipts`; an immutable create result in the create transaction, so cross-domain retries return the same work item |
| Mutable content | `IBlobStore`, `PrismaBlobStore` | `shared.blobs` and `shared.blob_refs`; content addressed within an owner domain |
| Sweep leases | `ISweepLeases`, `PrismaSweepLeases` | `shared.sweep_leases`; fixed-TTL single-holder coordination, with legacy claims during release A |
| Sweep cursors | `ISweepCursors`, `PrismaSweepCursors` | `shared.sweep_cursors`; exact text values interpreted by the owning domain |
| Settings | `ISettingOverrides`, `PrismaSettingOverrides` and the platform settings registry | `platform.setting_overrides`; configuration remains separate from sweep coordination |
| Event history | `IEventLog`, `PrismaEventLog`; existing `IEventLogRepository` / `PrismaEventLogRepository` readers | `shared.event_log` and `shared.event_log_streams`; ordered durable history before transport |
| Event transport | `IEventPublisher`, `DurableEventPublisher`; `IEventDeliveryOutbox`, `PrismaSignalOutbox`; `EventDeliveryRelay`, `RedisStreamsEventPublisher` | Existing `platform.agent_signal_outbox`, generic event lane; exact Redis wire fields are a transport projection |
| CR-folder export | `ICrFolderExport` (`CrFolderExport`) over `IWorkspace` (`GitWorkspace`) | Confined `_rogo/change-requests/CR-<n>-<slug>/` files written from the stored revisions the change request's outbox names; never read back as a source |
| Git | `IGitService` and its adapters | Recorded worktrees, branches, commits and PRs; existing commit receipts and path helpers stay |

Shared ports live in `apps/api/src/shared/core/ports/`; their shared Prisma adapters live in
`apps/api/src/shared/infrastructure/data/prisma/`. The existing outbox adapter stays at
`apps/api/src/platform/infrastructure/data/prisma/PrismaSignalOutbox.ts`. Domain code uses ports, and infrastructure
wiring supplies the adapters. The shared layer is not a generic replacement for domain
repositories.

The attempt's `documents_delivered.roundProfile` fixes the complete delivered document profile
per round, activity and seat. Retries and person-answer attempts reuse it; the delivery summary
merges beside it. The CR store owns the attempt field, and no worktree file is read back as this
snapshot's source.

## Mutable content

`IBlobStore<Transaction>` exposes `put`, `get`, `stat`, `refIn`, `unref` and `delete`. Its
transaction parameter is backend-neutral; Prisma stays in infrastructure. `PrismaBlobStore`
also supplies `putIn`, `getIn` and `unrefIn` for callers already holding a transaction.

A blob's identity is `(scope, digest)`. `scope` names the owning domain; equal bytes in
`change-requests` and `work-tracking` remain separate blobs. SHA-256 covers original bytes,
or canonical JSON with keys sorted by UTF-16 code units, before compression. The shared
implementation is `shared/core/domain/content-digest.ts`; run-record `part.ts` reuses it.

`shared.blobs` holds scope, digest, kind, encoding, JSON or byte body, original byte count and
creation time. Encodings are `json`, `gzip` and `identity`; ordinary byte puts gzip content,
while SQL document backfill uses uncompressed identity bytes. A repeated put keeps the first
representation and metadata. JSON and byte representations of the same digest can coincide,
so readers normalize the returned value to the format their domain needs.

A reference identifies scope, owner kind, owner id, role and digest. It has no foreign key to
its owner, and a restrictive foreign key to the blob. The ref is created inside the owner's write
transaction and removed with its owner; bytes go only when no ref remains (`arch.storage-layer#3`).
`PrismaBlobStore.delete` locks the blob before checking references, so an in-flight reference
cannot lose its content to concurrent deletion.

### Current owners and retention

| Scope / owner / role | Domain metadata and readers | Lifetime |
|---|---|---|
| `change-requests` / `change_request` / `document` | `IProducedDocumentRepository` and `PrismaProducedDocumentRepository`; `produced_documents` indexes latest content, `produced_document_revisions` retains revision identities and hashes | Every retained revision stays until CR deletion; a restart or a stranded reset keeps the earlier runs' revisions |
| `change-requests` / `change_request` / `evidence` | `ICrStore.evidence` (`PrismaCrStoreEvidence.ts`), read through `ICrEvidence` (`CrStoreEvidence`); the document's `evidence` entries keep identity, kind, key, generation and digest | Retained with the CR across generations and runs; removed on CR deletion |
| `change-requests` / `change_request` / `transcript` | `ICrStore.transcripts` (`PrismaCrStoreTranscripts.ts`); a `cr_transcripts` row per copied harness file | Kept with the CR; the rows are deleted with its `cr` row |
| `change-requests` / `change_request` / `phase-diff:<phaseId>` | `ICrStore.documents.put` (`PrismaCrStore.ts`), from `CrStorePhases.recordChanges`; the document's `phases` entry keeps the digest | Kept with the CR; removed by the deletion hook above, bytes another CR still references kept (contract: "deleting a change request removes its document's bytes no other change request keeps"). Refs written as owner kind `cr` before were rewritten by migration `20261110700000_cr_document_blob_owner` |
| `work-tracking` / `attachment` / `content` | `Attachments`, `PrismaAttachmentStore`; `work_tracking.files` keeps metadata/hash and `work_tracking.links` keeps owner links | Linked files remain; unlinked files expire under attachment retention, default 24 hours. Owners include a change request (`change_request`), a waiting proposal (`work_item_proposal`) and a plan check (`plan_check`, 30 days) |

What a step tried and what the owner approves are not blobs. A step's trials (`experiments`: each
file written in its trial workspace, with every check result) are a part of its delivery on the
activity record — on the record's draft while the step runs, written by `ExperimentLog` through the
artifact persister. An intake's trials are on the intake's engine draft
(`IIntakeStore.readEngineDraft`, key `experiments`), one list per intake, read for the page through
`core/cr-intake/trials.ts`. The owner's `needs` are on the proposal version that was submitted
(`IIntakeStore.proposalAt`), and become the change request's requirements at approval.

Document tables no longer hold content. Readers hydrate it from blobs, including historical
revisions, and a missing blob is an error, never empty content (`arch.storage-layer#9`):
`PrismaProducedDocumentRepository` throws on a missing retained blob, and `evidencePayloadOf`
(`change-requests/core/state/cr-store-evidence.ts`) on missing evidence content or a digest that
does not match. `ICrDocumentRetention` captures documents before cleanup, so closed-CR readers can
still answer after the worktree disappears.

A detailed design review's optional independent check keeps two entries per reviewed delivery
(`doer-review-and-do/evidence-store.ts`): the claim taken before the check runs (kind
`review_evidence_claim`, key `review-evidence-claim:<delivery>`) and its result (kind
`review_evidence`, key `review-evidence:<delivery>`), saved only under that claim. One entry per
generation and key is the store's own rule, so a second attempt cannot claim or run it again. A
reviewer note left open on purpose carries `disposition: { kind: 'deferred', deliveryId }` on its
`doc.comments` entry.

A code review that may fix keeps two entries of its own. `review_fix_base` (key
`review-fix-base:<delivery>`, `fix-base-store.ts`) is the snapshot of the tree it started from.
`review_fix_changes` (key `review-fix-changes:<reviewed>:<published>`, `fix-changes.ts`) is the
files and the bounded diff between the two deliveries, saved at every publish and written once. The
changes read returns it for `reviewRecordId` beside `phaseId`, also after the worktree is gone.

Evidence content is always a blob: `ICrStore.evidence.save` (`PrismaCrStoreEvidence.ts`) applies
the document entry, puts the canonical-JSON blob and adds its ref in one serializable transaction.
`20261110301000_cr_store_evidence` moved every payload the old `cr_evidence` rows kept inline onto
blobs; a row from before evidence was digested keeps the digest of its stored text and reads
`checked: false`. Evidence identity and generation fencing remain in the CR domain.

CR deletion removes the change request's refs in its own transaction
(`PrismaChangeRequestService`), then deletes each digest no other ref still holds. A stranded
reset deletes nothing: it closes the earlier run, and that run's revisions keep their content. The
explicit `change_requests.remove_cr_blob_content()` deletion hook also covers repository and
ancestor cascades, preserving blobs still referenced by another CR. No owner foreign-key cascade
is added to `shared.blob_refs`.

Attachment reads prefer blobs and fall back to `$DATA_DIR/attachments/<id>` while migration
remains. The leased sweep verifies and copies legacy bytes, adds the ref while the file row is
locked, then removes disk content after commit. Repeated passes are idempotent. Deletion keeps
the order file row, ref, then unreferenced content. The sweep also repairs dangling attachment
refs and collects orphan attachment blobs older than the one-hour grace.

All blob bodies are in Postgres, so database backups cover them: 14 daily dumps, up to the
configured pre-deploy retention (default 10), and drive copies under the configured retention
(default 90 days). Removing live content does not rewrite existing backups. Per-role growth
and retention are listed in `_docs/environments.md`, "What grows, and what keeps it down".

## Activity replay start evidence

Run Insights owns an optional private development export. Set
`ROGO_REPLAY_CAPTURE_CR` to one CR UUID on the Core worker before it starts.
Only `NODE_ENV=development` on `rogo-core-local` or `rogo-core-develop` enables
capture. Remove the setting and restart the worker to stop recording.

Before placing or opening the selected attempt, the executor supplies the
scheduled input, starting HEAD, repository ID and resolved assignment. Run
Insights reads the CR document, version, generation and earlier attempt rows
and their placements through `ICrStore`. The CR store adapter exports the
selected CR’s historical parent rows for isolated restoration. Run Insights
captures the Git index, tracked files and visible untracked files when the worktree
is available, checks the fence and attempt inventory for movement, scrubs sensitive
values and records redaction gaps. Ignored files, external caches and private
provider session state require separate evidence.

Each version 1 JSON file lives at
`$DATA_DIR/activity-replay/starts/<cr UUID>/<record UUID>.<attempt>.json`.
The writer publishes a private file once per key. The opt-in subscription
observer records one private, checksum-named file per invocation in the adjacent
`<record UUID>.<attempt>.json.requests/` directory. These files contain the attempt
key, harness, fresh or continued session flag and hashes of the resolved inputs.
Their ownership and retention follow the corresponding start. Readers validate its scope,
schema and digest. A failed capture logs `executor.replay.capture_gap` without
payloads and leaves the activity result unchanged. No schema or blob role changes.
Files remain until the operator removes the selected CR directory after disabling
capture and verifying the saved case. The run record purge and copy teardown
leave these files alone. Keep the directory private even after redaction.

## Sweep coordination — release A

`ISweepLeases.acquire(key, holder, ttlMs)` admits one holder, permits same-holder re-entry and
allows takeover after expiry. `release(key, holder)` releases only that holder. These leases
have fixed acquisition TTLs and no session epoch/fencing semantics. Domain `takeLease` /
`releaseLease` ports remain; their adapters delegate to the shared helper.

Keys retain their legacy namespace: `schema.table:<existing-key>`. Release A atomically claims
both the old row and `shared.sweep_leases`. A refused claim rolls back both, including when a
caller uses concrete `acquireIn` inside its own transaction. The helper uses a savepoint and
requires sequential calls within a supplied transaction. Release updates both stores.
Arbitrary keys outside the eight legacy prefixes use only the shared table.

| Legacy namespace retained during expansion | Default lease key |
|---|---|
| `run_insights.run_record_settings` | `sweep_lease` |
| `run_insights.run_audit_settings` | `sweep_lease` |
| `run_insights.bot_hook_settings` | `dispatcher_lease` |
| `run_insights.run_retrospective_settings` | `reconcile_lease` |
| `work_tracking.target_chat_settings` | `sweep_lease` |
| `work_tracking.attachment_settings` | `sweep_lease` |
| `platform.leases` | `sweep_lease` |
| `work_tracking.leases` | `work_signal_sweep` |

`ISweepCursors.get/set` read and write exact strings. Migration copies every key from all six
settings tables into namespaced shared cursor rows, including unknown keys and compatibility
copies of encoded lease values. The lease-value cursor copies do not coordinate acquisition;
`shared.sweep_leases` and the legacy claims do.

The recording cutoff is the shared cursor key
`run_insights.run_record_settings:recording_since`; the retrospective cutoff is
`run_insights.run_retrospective_settings:retrospectives_since`. Run-audit checkpoints preserve
`run_insights.run_audit_settings:<lease-key>:swept_until@<set-version>`.

Cursor writes for the six recognized namespaces update legacy first and shared second in one
transaction. `shared.sync_legacy_sweep_cursor()` mirrors legacy INSERT, UPDATE and DELETE,
including late writes from an old worker. Recording queries and the deletion-recording hook
read the shared cutoff. The eight old lease stores and six settings tables are still present
for compatibility. Release B removes them only after release A has run in production.

## Facts, projections and stores kept separate

Every fact about a change request has one owner: the CR store, `ICrStore`
(`change-requests/core/ports/CrStore.port.ts`; `arch.storage-layer#1`). Its small facts are one
versioned document per change request — `CrView` (`@rogo/api-schemas`
`change-requests/cr-view.ts`), stored in `change_requests.cr.doc` — changed only by `apply` /
`applyChanges` with a `CrChange` (`core/domain/cr-store/changes*.ts`), each kind with one pure rule
(`apply*.ts`) that the Postgres adapter (`PrismaCrStore`) and the fake (`FakeCrStore`) both run.
Its larger or shared data are child collections of the port (`attempts`, `documents`, `evidence`,
`leases`, `transcripts`, `outbox`, `decisions`); what spans change requests is its `index`, read
from columns the store writes beside each document. The domain ports that predate the store
(`IPersonAskStore`, `IRunHistory`, `IRecordPlacement`, `IPhaseService`, `IRedoRequests`,
`IStepIns`, `ICrControlInputs`, `ICrEvidence`, `ICrStateProjection` / `ICrStateReader`, `IPlanFileStore`,
`IRunInterventions`, `IClaimDisputes`, `IPreviewLeaseStore`, …) are kept; each is implemented by a
`CrStore*` class over `ICrStore`.

Every write is fenced as the state projection's always was:

- **Generation.** A write at another generation is refused for good, never retried. Only
  `recoveryStarted` (a recovery restart, a stranded reset's draft) moves `cr.generation`, so an
  activity left over from a terminated execution cannot write.
- **Receipt.** The operation id (`opId`, unique per change request in `cr_outbox`) is the
  receipt: the same id with the same change returns what it applied, once; with another change it
  is refused. `applyChanges` gives one decision's changes one fence: the first change's receipt
  is the op id, each later one's `<opId>#<n>`.
- **Version.** A stale `version` is refused with the current document; the caller re-decides
  against it before applying again.
- **One transaction.** The `change_requests` row, then the `cr` row is locked (`crFenceDecision`
  in `apply.ts` orders the checks: generation, receipt, version); the rule runs; the document, the
  index columns, an outbox row per change and the durable event are written together. A progress
  change appends `cr.state.changed` with the id the projection always used; every other change
  appends `cr.fact.changed` (`cr-store:<crId>:v<version>`, `core/domain/cr-store/event.ts`).
  `cr.changed` stays transient.

| CR fact | Where the store keeps it | Exports, ids and index copies |
|---|---|---|
| Progress: position, steps, gates and their budgets, panels, counters, park, inputs awaiting application, lifecycle, delivery, design correction | `doc.progress` (`progressWritten` — reset, project, cancel draft, restart — and `progressAdvanced`, the ops of one checkpoint) | Temporal holds `crId`, the generation and the version last applied (below); `cr.status` / `waiting_on` and the change request's status, `pr_url`, `started_at`, `completed_at`, `paused_at`, written in the same transaction; the `CrState` snapshot (`read-cr-state-view.ts`), its record ids derived from placement |
| Generation | `cr.generation`, moved only by `recoveryStarted` | The workflow's start input and memo |
| Merge priority and review visits | `doc.mergeOrders` (`mergeOrderRecorded`) and `doc.reviewArrivals` (the existing progress checkpoints) | Pair priorities mirror both CRs; first-to-review is fixed once, and the signal outbox deduplicates each side’s notice |
| Merged branch head | `doc.branchHead` (`branchHeadRecorded`), fenced by run, generation and latest phase commit; discarded as identity when a newer phase commits | Holds the committed merge head/base together before the base row advances; the dispatch decision's overlap score and release admission read the same identity |
| Stop point | `doc.control.stop`, including the captured `source` (`stopSet` at selection; `stopReached` on arrival, release or pass; missing legacy source reads unknown) | `change_requests.stop_after`, `stopped_at`, `released_by` / `released_at` |
| Asks of the person and their answers, every run's | `doc.asks` (`askDrafted` … `askWithdrawn`) | `index.askOwner` |
| Verifier disputes | `doc.disputes` (`disputeRecorded`) | `index.disputes()`, the review bench |
| Runs, their steps and rounds; the current run | `doc.runs`, `doc.currentRunId` (`runOpened`, `runEnded`, `runPlaced`) | `index.runOwner` |
| Implementation phases and what each commit changed | `doc.phases`; a diff's text on `ICrStore.documents` | `index.phaseOwner`; `plan.yaml` and `phase-plan.md` exports |
| Redos, step-ins, attempt comments, legacy review threads | `doc.redos`, `doc.stepIns`, `doc.comments`, `doc.reviewThreads` | `index.holding` on `redos` and `stepIns` (jsonb containment, a GIN index per section) |
| Step-in requests and notes for running steps | `doc.interventions` | A `change_request` wake on `rogo:work-signals`; nothing else in Redis |
| Skipped plan steps | `doc.skips` (`stepSkipped`, `stepSkipWithdrawn`; one per plan phase and step), written and read only by `owedSteps` (`core/pipeline/owed-steps/`) | The snapshot's `planSkips`; nothing else holds it |
| Merge conflicts and their items | `doc.baseConflicts` | `index.holding` on `baseConflicts` |
| A change request's decision actions | `doc.decisionActions` | `index.holding` on `decisionActions`; the decision log itself stays `change_requests.model_decisions`: some rows have no change request and it outlives one |
| Functional area list revisions | `doc.areaListRevisions` | The list's document, the CR's `assessment/areas.md` |
| Control inputs | `doc.inputs` (its dedup key unique by rule) | `cr.pending_inputs` for the cross-CR sweep (`index.pendingInputs`); workflow input references |
| Evidence | `doc.evidence` entries (kind, key, generation, digest) through `ICrStore.evidence.save`; bytes on `shared.blobs` | Evidence references in the progress |
| Exact submitted checks and a person's waiver | `doc.submissionChecks` (`submissionObserved`, `checkWaiverGranted`, `checkWaiversConsumed`): candidate + checked-facts digests, physical attempt, named check and one-use receipt; decision content is also CR evidence | A delivery's saved check says `waived`; a retry or changed candidate/facts cannot consume the older grant |
| Attempts and the step → attempt link | `activity_records` through `ICrStore.attempts` (`list`, `get`, `find`, `start`, `update`, `updateWhile`, `placementOf`, `placed`): `step_key`, `run`, `round`, `seat`, with `run_id`, `round_id`, `seat_kind`, `seat_key` | `agent_turns`, `model_requests` and sessions keyed by the attempt (their own repositories) |
| Preview and verification leases | `change_requests.cr_leases` through `ICrStore.leases` (a table: capacity is counted across change requests under a lock) | `index.leases(state)`; Docker `rogo.*` labels only find the objects |
| Harness transcripts | `change_requests.cr_transcripts` through `ICrStore.transcripts`, bytes on blobs, copied when the run ends or by the sweep | `index.untranscribed`; the harness's own files under `$DATA_DIR/harness/<id>/`, kept for resume, read live only before the copy |
| Applied changes | `cr_outbox`, one row per change (its op id, version and change) | Earlier progress folded from it (`progress-history.ts`) |
| CR folder documents | `IProducedDocumentRepository` (`produced_documents`, `produced_document_revisions`, bytes on blobs); each revision puts an export entry on `cr_outbox` in its own transaction | The CR folder in the worktree and on the branch, written by `ICrFolderExport` ("CR-folder workspace and exports") |
| Design decisions — per repository, not per change request | `ICrStore.decisions` (`governance.design_decision_revisions`, `design_decision_imports`) | `_rogo/decisions/*.md`; read at a branch's base by `WorktreeDecisionMemory` |

Git, Temporal and the file system own no CR fact:

- **Git** holds the code and `_rogo/decisions/` (and the other records a target repository keeps,
  committed by the closer before the change lands — `_plans/cr-lands-as-one-commit.md` 2.4). The CR
  folder is written into the worktree for the agents to read and is **never committed**: the git
  adapter keeps it out of every commit and a squash lands none of it (1.3). `deliveredSha` is the
  branch head a step delivered on — the code it saw. A person's file written in place in a step
  folder — their dev worktree's (`user_session`) or the CR worktree's (`human`) — is imported into
  the store under the ticket's attempt (`reconcile-ticket.ts`, `importPersonDelivery`); the decision files at a branch's base are imported once, on its first
  read (`ICrStore.decisions.land`).
- **Temporal** holds ids and execution: the workflow keeps `crId`, the generation and the version it
  last applied; its progress is the store's (`readCrProgressFn` at every new run,
  `applyCrChangesFn` at every checkpoint, `_docs/mvp_architecture.md` → "The CR store").
- **The file system** holds worktrees (exports), harness session files (a resume's input; copied
  into `cr_transcripts`) and scratch. No `state.json`, `.retained/` or `trace.ndjson` is written.

| Other fact | Owner | Other copies |
|---|---|---|
| Attachment | Work-tracking file record and its content ref | Links from conversations, work items, proposals, plan checks and change requests; temporary exported copies. Which files a change request has is the CR store's fact (`ChangeRequestFiles`); its link only keeps the bytes. The copies in its folder's `files/` are written by `CrFolderExport`, a zip unpacked |
| A conversation's name and pin | `agent_execution.conversations.name` and `pinned_at`, written only through `ConversationStore.rename` / `pin` (the base conversation's) | None |
| Historical run | Immutable run record | Analysis, audit and retrospective findings cite that record |
| Known fact | `governance.known_facts` through `IKnownFactStore` (`_docs/features/known-facts.md`); every write is a transition applied to the row's version | `_rogo/facts/<area>.md` in the target repository, written by a later change request and acknowledged once merged; the documents delivered from it |
| What the Dispatcher did, and what `next_to_run` / `unblock_cr` did for a change request | Owner `dispatch`: `dispatch.actions`. The Dispatcher's acts (`start`, `pause`, `resume`, `resume_interrupted`, `release`, `redo`, the switch) through `IDispatchStore`, whose readers select those kinds only; and since `20261106090000_dispatch_action_history` the history of the two services (`kind` = `next_to_run` \| `unblock_cr`) through `IActionHistory` / `PrismaActionHistory`. An act is claimed `pending` under its `claim_key` (unique among rows that have one, `actions_one_claim_per_key`) before it is sent and settled once; an unsettled claim keeps its key; `next` (`moved` \| `same`) is filled in by a later decision | The run record's `work` part copies a change request's rows of every kind |

The run record is **not on BlobStore**. `run_insights.parts`, `records`, `record_parts`,
`purges` and attempt captures retain their own ports, immutability triggers and audited
`run_insights.purge()` exception. Sharing digest code does not share their mutable lifetime.

Session leases retain SQL epoch fencing; subscription leases retain domain capacity/ownership;
preview and verification leases are the CR store's (`cr_leases`). `PrismaAgentSessionLog` retains its ordered session log and relay.
`IAuditEmitter` remains synchronous, nonthrowing and without an outbox. Temporal history,
Redis transport, Loki/Tempo/Prometheus and harness/`DATA_DIR` scratch keep their own contracts.
Verification capture remains its existing masked tail and bounded browser facts; this change
adds no full logs or screenshots.

## Durable event history and delivery

`IEventLog.append(stream, event)` and `read(stream, fromSeq, limit)` are implemented by
`shared/infrastructure/data/prisma/PrismaEventLog.ts`. `shared.event_log_streams` holds the
per-stream counter; `shared.event_log` holds unique `(stream, seq)` rows. Streams are
`cr/<cr-id>` or `platform/<entity-type-or-workflow>/<entity-id-or-global>`, as defined by
`streamForEvent`. Stream sequence is independent of `CrState.seq`.

A counter-row lock allocates a gap-free sequence for successful appends. Event identity makes
retries idempotent, including when two streams race for the same event id. Historical imports
can preserve a missing event id using their fixed database row id. `PrismaEventLog.append`
retries serialization/deadlock failures. Its concrete `appendIn` / `appendEventIn` joins the
caller's transaction: the owner row is locked before the stream counter, and the caller retries
the entire transaction through `retryEventLogTransaction`, rather than a fragment of an aborted
transaction. `PrismaCrStore` commits a change request's document, its outbox row and its event
together. Setting/provider
writers and seeded history use the same append boundary; writes without a transport envelope
remain database-only.

Existing batched and cross-CR readers remain behind `IEventLogRepository`, including
`latestOfType`, `allForCr` and `since`; moving the writer does not replace their query semantics.
`PrismaPastEvents`, `PrismaPipelineFacts` and `PrismaRunSources` read through that port.

`DurableEventPublisher` retains each non-transient `WorkflowEvent` and queues its transport in
one transaction before attempting delivery. The existing `platform.agent_signal_outbox` has two
lanes: `delivery_kind = signal` retains scoped signal semantics, and `delivery_kind = event`
contains generic deliveries. Every signal query and mark filters the discriminator, including
queries without a type prefix; a generic `cr.signal.*` delivery is still not a signal row.

Generic rows have a UUID identity, cause key `event:<internal-event-id>` and a TEXT `envelope`.
The envelope is the ordered Redis field-string array, including the already-serialized `data`:
JSON key order and an absent wire `eventId` (`''`) survive database round-trips. Internal event
identity is separate from that original wire field. Optional subject/customer columns are null
only for generic rows; scoped signal rows remain complete by the database CHECK.

`EventDeliveryRelay` drains the generic lane under its advisory lock, at boot and every second.
It uses the raw `RedisStreamsEventPublisher`, never the durable publisher recursively, and stops
on the first failed delivery to preserve order. Redis failure leaves the row pending. Lua
performs `XADD` before setting its delivery-id deduplication key; retry after a lost acknowledgement
therefore publishes once while the transport marker survives. Keys expire after 30 days. The
`rogo:events` field contract remains unchanged, including for frozen notification consumers.
Shutdown stops the timer and drains the current relay before Redis disconnects.

Transport readiness creates consumer groups before delivery, once per connection and again
after reconnect. Raw non-`cr.changed` publishes also cross this barrier, including the fallback
for a signal whose CR was deleted. `cr.changed` remains a transient refetch signal: it bypasses
the durable log and generic outbox. A known deleted CR cannot gain history; its original event
still goes to the raw transport, and a transport failure reaches the source signal's retry path.

The old `rogo-archiver` group is retired by
`shared/infrastructure/events/retireEventArchiver.ts` before new queued delivery proceeds.
Pending and unread legacy messages are appended without an envelope and acknowledged only after
commit; absent old ids use `redis:<stream-id>`. Each pass is bounded to 1,000 messages or 20 seconds.
A pending pass throws so the readiness retry continues later. An atomic Redis guard refuses group
destruction if a pending message or a racing unread claim remains. Malformed or trimmed pending
messages refuse retirement; excluded `cr.changed` and gone-CR history are acknowledged explicitly.
This importer does not republish legacy messages. There is no current background event archiver.

`IAuditEmitter`, session event logs, work-signal streams and immutable run records keep their own
contracts. Audit facts remain synchronous and nonthrowing, without an outbox. Git remains behind
`IGitService`; CR-folder writes and retained exports use the workspace boundary below.

## Run history

`IRunHistory` and `IRecordPlacement` live in `change-requests/core/ports/`; their one
implementation each, `CrStoreRunHistory` and `CrStoreRecordPlacement`
(`change-requests/core/run-history/cr-store-runs.ts`), reads and writes the CR store. The types and
pure rules are `change-requests/core/domain/run-history.ts`; the store's rules for runs and phases
are `core/domain/cr-store/runs-phases.ts`. The model (run, step, round, seat, attempt) is in
`_docs/mvp_architecture.md`, "Run history — run · step · round".

| Where | Holds |
|---|---|
| `doc.runs` | One entry per start-over: `number`, `reason` (`start` · `restart`), the start-over's `redoRequestId`, `endReason` (`restarted` · `stranded_reset`, null while current), and its `steps` |
| `doc.runs[].steps` | One entry per workflow step a run reached. `parentRoundId` is null at the top and names the round a child step runs in: implementation → `phase-<n>` → the phase's steps |
| `doc.runs[].steps[].rounds` | One entry per time a step began a cycle of work in its run, numbered per step. `openedBy` (`first` · `send_back` · `redo`, with its `redoRequestId`), the `gateCycle` it ran at, the `phaseId` it ran for, and `source` |
| `doc.currentRunId` | The current run (what `change_requests.current_run_id` was); null before the first start and after a stranded reset |
| `doc.phases` | Every implementation phase, superseded generations included, with its `runId` and what its commit changed (the diff's text a store document) |
| `activity_records` | The attempt's placement, written only by the store in `attempts.start`: `run_id`, `round_id`, `seat_kind` (`single` · `panel_member` · `panel_consolidator`), `seat_key`, and the link `step_key` (the round path), `run`, `round`, `seat` (`<kind>:<key>`); `review_threads`, legacy threads never written by live code |

Writers. `openRun` runs at a start and a start-over, idempotent by its cause: one run per first
start, one per start-over redo request; one write ends the open run, opens the next and moves
`currentRunId` (`runOpened`). `endRun` is the stranded reset's (`runEnded`): it ends the current
run, and the draft's next start opens the next. `place` runs in the attempt's start (`runPlaced`):
it creates each step and round along the path that is not there yet and returns the ids. A round's
facts are those of its first placement.

The foreign keys the tables had are rules now, each with a contract case: an attempt's run and
round belong to its change request and its round to its run (`assertAttemptStart` in
`attempts.start`), a phase's run is its change request's (`phaseCreated`), a round's phase exists,
and a round a redo opened names a redo of the document (`runPlaced`). Only the intake record has no
run and no round.

A restart keeps every earlier run. Its records, tickets, asks, step-ins, sessions, transcripts and
document revisions are closed and kept; its live phases are superseded. A redo from a later step
stays in the current run and deletes what it replaces: the `redoStamped` change's `clear` removes
the run steps under its prefixes, and in the same write the store deletes the attempts of the
removed rounds, the attempts with no round filed under a cleared step key and those of the
superseded phases (`redoClearedAttemptIds`), with their documents, transcripts, tickets and turns.
`attempts.start` checks and inserts under the change request's lock, in one transaction. `produced_documents`
stays the latest-by-path index of the current tree, rebuilt from the paths the restart carries.

The tables `cr_runs`, `run_steps`, `step_rounds`, `implementation_phases`, `phase_changes` and the
column `change_requests.current_run_id` were folded into the document
(`20261110100000_cr_store_runs_phases`) and dropped (`20261110101000_drop_runs_phases`); the
backfill script that placed older records is gone with them. Records placed before the workflow
told placement keep the `source` (`inferred` · `backfill`) they were placed with.

## CR-folder workspace and exports

`IWorkspace` lives in `change-requests/core/ports/Workspace.port.ts`; `GitWorkspace` implements it
under `change-requests/infrastructure/git/worktree-docs/`. `open({worktreePath, crDocsDir})` returns
CR-relative `read` and `write` operations. The descriptor accommodates existing plan readers
that have a folder but no CR identity. The adapter confines paths to one CR folder and rejects
traversal and symlinks; writes use the existing `IGitService` boundary.

`CrDocumentRetention.write` stores the durable full-content revision first, then exports it: the
exporter (`ICrFolderExport`, `change-requests/infrastructure/git/cr-folder-export.ts`) writes that
revision's bytes into the worktree through the workspace. `retain`
stores accepted external bytes without overwriting a person's newer working copy. The plan
(`CrStorePlanFileStore`) and step delivery read and write the store; artifact paths outside the CR
folder keep their existing Git path.

Every revision puts one export entry on the change request's outbox (`cr_outbox`, `version` NULL,
`op_id` `export:<revision id>`, the attempt that wrote it) in the revision's own transaction. An
entry is no change of the CR document: it takes no version and appends no event. A step's
serialized delivery writes only its own attempt's entries into the worktree — its step folder, its
own files and the documents rendered beside it — each path at its newest revision, so a parallel
renderer's draft is never another delivery's; nothing is committed (the store revision is the
step's receipt). The entries are marked `exported_at` once written: a crash between the write and
the mark writes the same bytes again. A write no attempt owns (a plan update, a reset) is marked
once its bytes are in the worktree. Where git no longer restores the folder — a redo's reset (as
of the redone run's start), a restart, a seed, a person's dev worktree — it is written whole from
the store (`ICrFolderExport.materialize`; an empty newest revision is a removal). No `state.json` or
`.retained/<digest>` is written: the outbox holds every applied change, so an earlier
progress is folded from it (`progressAfter`).

The delivery happens before the result checkpoint; workflow command ordering is unchanged. The
reconciler's idempotency is the digest of the answer revisions it projected
(`deliverable.receipt`), not a branch head. State decides accepted progress;
retained drafts are evidence.

Snapshot CR-document content/listing, reconciliation repair and gate-history document reads
use durable state and retained revisions. They survive worktree removal. Initial human Git
delivery remains an input captured once; repeated delivery of a resolved ticket returns
`not_pending`. Ordinary source-code citations and current code diffs remain Git reads.

## Adding storage

How each kind of new storage fits the owners above; the rules it answers to are
`arch.storage-layer`'s.

- **A new fact about a change request is a `CrChange` and a `CrView` field**, written through
  `ICrStore`, not a new table or file outside it (`arch.storage-layer#1`):
  - the field (or section) in `crViewSchema` (`@rogo/api-schemas` `change-requests/cr-view.ts`),
    and a backfill migration when the fact existed before;
  - the change in the closed union (`core/domain/cr-store/changes*.ts`) and its one pure rule in
    `apply*.ts`, which refuses a transition the document is not in (`CrChangeRefusedError`), so a
    caller decides on the document it read and the store applies it only to that document;
  - a caller-derived operation id, so a retry carries the same one and the receipt applies it once;
  - a contract case in `apps/api/test/port-contracts/CrStore.contract.ts` (run against the fake in
    `pnpm check`, and against Postgres by `apps/api/test/e2e/cr-store.e2e.spec.ts`); a key a table
    would have enforced is that rule's case.
  - Data too large or too shared for the document is a child collection of the port (as
    `attempts`, `leases` and `transcripts` are) with its own table under the store's adapter.
- **The fence refuses anything else** (`arch.storage-layer#8`). The eslint rule
  `rogo/cr-facts-through-the-store` (`eslint-rules/cr-facts-through-the-store.js`, lists in
  `eslint-rules/cr-facts.json`) reports, anywhere in `apps/api/src` but the store's adapter (every
  `change-requests/infrastructure/data/prisma/PrismaCrStore*.ts`), the specs and test helpers: a
  Prisma delegate call on a CR model through any client (`prisma`, `tx`, an alias), a CR relation in
  an `include` / `select`, and a CR table named in raw SQL. It runs as an error, and its options
  schema has no `allow` key: the allow-list it kept while the facts moved in is gone. A new CR table
  is added to those lists. `pnpm cr-facts:check` (`scripts/cr-facts-check.mjs`) prints how many
  files outside the store reach a CR table (0) and exits 1 if any do.
- Domain metadata goes through that domain's existing repository; the shared layer is no
  generic record store.
- For mutable content, choose the owner-domain scope and an explicit owner/role. Hash original
  bytes or canonical JSON and create the ref in the owner transaction; the role's deletion, reset
  and cascade paths come with it (`arch.storage-layer#11`).
- Add a sweep key for fixed-TTL background coordination. Keep an existing namespace when
  replacing a legacy sweeper; new keys can use shared-only storage. Keep session/domain leases
  on their own ports.
- Add a textual cursor key for a sweeper's checkpoint/cutoff. Its owner defines parsing and
  missing-value behavior; a migration keeps existing cutoffs and arbitrary old keys, as
  `20261024120000_shared_sweep_expansion` did.
- Append new durable events through `IEventLog` (`arch.storage-layer#6`); choose a stream with
  `streamForEvent`. Add a transport envelope only when the event should reach `rogo:events`, in the
  same transaction.
  Keep current batched readers on `IEventLogRepository` and audit facts on their own emitter.
- Write a CR-folder file through `ICrDocumentRetention` (the revision, then its export); the
  worktree is not read back as a source (`arch.storage-layer#7`). Read accepted progress through `ICrStateReader` (over the
  store) and immutable record-owned revisions. Keep ordinary source-code citations, diffs and Git
  operations on `IGitService`.

## Migrations and backfills

| Migration | Implemented effect |
|---|---|
| `20261024100000_mutable_blobs` | Creates shared blobs/refs with scoped identity and restrictive reference protection |
| `20261024110000_cr_content_blobs` | Backfills full latest/revision document content as identity bytes and refs; replaces inline document content with hashes; enables referenced CR evidence |
| `20261024113000_cr_blob_owner_deletion` | Explicit CR-owner cleanup hook covers direct deletion and parent cascades |
| `20261024120000_shared_sweep_expansion` | Creates shared leases/cursors, copies all six settings tables and eight lease sources, mirrors late legacy cursor writes and updates the deletion recorder's cutoff |
| `20261025090000_durable_event_log` | Backfills canonical streams and per-stream sequence in historical `(created_at, id)` order, initializes counters, and adds generic event delivery to the existing signal outbox while retaining its scoped signal CHECK |
| `20261101120000_run_history_expand` | Creates `cr_runs`, `run_steps` and `step_rounds`; adds nullable placement, seat and `review_threads` columns to `activity_records`, `run_id` to `implementation_phases` and `current_run_id` to `change_requests`; the keys on existing tables are added `NOT VALID` |
| `20261102120000_run_history_open_run_one` | Opens run 1 (`reason = 'start'`, `source = 'inferred'`) for every change request that was ever started and has no run, and points `current_run_id` at it; a never-started draft gets none (its intake is outside runs) |
| `20261106090000_dispatch_action_history` | Adds `mode`, `action`, `claim_key`, `fingerprint`, `detail` (jsonb, default `{}`) and `next` to `dispatch.actions`; widens its kinds by `next_to_run` / `unblock_cr` and its outcomes by `suggested` / `none`; a history row must name its change request, mode and act (`actions_history_whole`); the partial unique index `actions_one_claim_per_key` and an index on (`change_request_id`, `at`). Additive, no back-fill |
| `20261109200000_cr_store` | The CR store: `change_requests.cr` and `cr_outbox`; one `cr` row backfilled for every change request (empty document, version 0, its projection's generation, its status and park as the index) |
| `20261109210000_cr_store_asks`, `20261109220000_drop_person_asks` | `person_asks` into `doc.asks` (a GIN index for `index.askOwner`), then the drop |
| `20261109230000_attempt_link` | `step_key`, `run`, `round`, `seat` on `activity_records`, backfilled from the run history tables |
| `20261110100000_cr_store_runs_phases`, `20261110101000_drop_runs_phases` | `cr_runs`, `run_steps`, `step_rounds`, `implementation_phases`, `phase_changes` and `current_run_id` into `doc.runs`, `doc.currentRunId`, `doc.phases`, then the drops |
| `20261110200000_cr_store_records`, `20261110201000_cr_store_records_conflicts_actions_areas`, `20261110202000_drop_cr_record_tables` | `redo_requests`, `step_ins`, `step_comments`, `review_threads`, `base_conflicts` (with `base_conflict_items`), the decision actions of `model_decisions` and `functional_area_list_revisions` into their document sections, then the drops (`model_decisions` stays) |
| `20261110300000_cr_store_inputs` … `20261110303000_drop_cr_inputs_evidence_preview_leases` | `cr_control_inputs` into `doc.inputs` with `cr.pending_inputs`; `cr_evidence` into `doc.evidence`, its content on blobs; `preview_leases` into `cr_leases`; then the drops |
| `20261110400000_cr_lease_kinds`, `20261110401000_cr_transcripts` | Verification leases (`kind`, `lease_key`, the owning attempt) in `cr_leases`; `cr_transcripts` |
| `20261110500000_cr_progress`, `20261110501000_cr_progress_record_ids` | Every `cr_state` row into `doc.progress`, then the drop; the progress loses its record ids (read from placement) |
| `20261110600000_cr_outbox_exports` | Export entries on `cr_outbox` (`version` NULL, `export:<revision id>`, `activity_record_id`) |
| `20261110601000_design_decisions` | `governance.design_decision_revisions` and `design_decision_imports` |

Attachment disk migration runs in the existing leased sweep rather than SQL, since SQL cannot
read `$DATA_DIR`. Test contracts cover fake/Prisma behavior, transaction rollback, shared bytes,
concurrent ref/deletion, retained documents, both lease claims and legacy cursor changes.

The separately prepared sweep contraction (release B) is in `_plans/releases/common-storage-layer-b/`
and is not active: production A has not been verified, so its migration stays outside
`apps/api/prisma/migrations/`. Its README records the preconditions — every A api and worker
process stopped before the migration, background sweepers included (no CR in flight is not
enough), and no code-only rollback to A once the legacy tables are dropped — together with the
isolated preservation tests and the recovery procedure.

## Product writes and delivery reads

Product stores serialize each customer's mutations with the same advisory transaction lock.
After scope and activation admission, receipts precede version/existence checks: identical replay
returns the original answer, changed commands return `OP_MISMATCH`, stale versions return `STALE`.
Area parents are fenced by customer/product and cycle checks in that transaction. Areas have
arbitrary depth and content; retained project-scoped roots keep legacy identities. Native areas
need no unique title: never merge conversion sources by label.

`product.work_items` retains product and execution-project context independently of links;
`product.work_areas` stores only the complete direct set. Replacement is normalized and atomic,
with one monotonic context version even after unlinking every area. Derived ancestor membership
and counts deduplicate by work-item id. The `FeatureLinkStore` port name remains for continuity;
its runtime API is native context/set reads and replacement. Legacy feature tables/raw adapters
are retained offline conversion sources without a runtime writer.

Area deletion and idea-to-area conversion change content, provenance, receipts and attachment
outbox atomically. The ordered leased outbox links destinations before removing sources, fences
deleted targets and caps retries. Inactive customers are skipped before consuming attempts.
`ProductReceipts.remember` keeps a reversible act's original pre-edit inverse; Undo uses the
resulting revision/version, refuses subsequent edits and never overwrites history.

`product.repositories` records explicit participating scope; `product.area_mappings` binds a
product-area id to repository-qualified functional-area identity and published revision. Canonical
definitions remain in Git, read through `RepositoryFunctionalAreas`. `AreaSynchronizationService`
serializes publication/settings under a separate customer coordination lock, with durable commands,
basis and pending/failed/conflicting state in `product.area_sync_operations`. It delegates canonical
writes to governance's `FunctionalAreaPublication`; rendering/caching alone cannot complete an
operation. Published refresh notifications plus startup/retry reconciliation rebuild the projection.

Plan checks/filings carry explicit `format_version`: database default 1 preserves original-build
writes and native adapters write 2. Format-1 payloads are raw readable history. Unfinished old
reservations block native filing and conversion; finish them with the retained old owner. Native
checks capture organization scope and mapping identities/revisions; filing retries resume the
original reservation/check and normalized commands, with one final audit and no intake.

`product.area_activation` records offline conversion/verification evidence per customer: format,
converted/active status, source/backup digests and verification time. Runtime's read-only
`IProductAreaActivation.requireActive` requires format 2, active and verified; it never infers
activation from empty tables or migrated schema. No seed/startup conversion. The explicit `_wip`
converter backs up and atomically converts the declared scope while writers are stopped, aligns
through the shared coordinator, verifies preserved content/context/mappings, then activates.
Failed verification remains inactive; rollback refuses later database/repository changes. Retain
legacy sources and receipt/history bytes. See [`../_wip/product-area-cutover.md`](../_wip/product-area-cutover.md).

Delivery uses dispatch's existing cached view through `InFlightItems`; the Dispatcher retains the
live-only `WorkInFlight` contract. Paged terminal history reads the CR store index. Host merge
observations belong to the completed generation in the CR document and clear on recovery;
shipped dates use merge time rather than workflow completion time.

## Overlap evidence and its sources

Overlap scores are not stored. The dispatch decision works a candidate's score out in sync,
against everything in flight, from facts — functional areas, files, same lines, collisions read
from git once per head — with no job, no model and no stored score. `20261113060000_drop_overlap_scoring_jobs`
dropped `dispatch_overlap_scores`, its budget and the scoring jobs and attempts;
`20261113100000_drop_retired_overlap_cleanup` removed the parent-table cleanup triggers and
functions that still named the jobs table, so CR and repository/ancestor deletions no longer fail
on it.

What remains is identity and source metadata, never a second CR fact or body store:

- **Snapshot identity.** The decision and the locked start admission compute an overlap
  snapshot's identity (`withSnapshotIdentity`, `dispatch/core/overlap-score/snapshot.ts`) from the
  accepted design/planner outputs, the selected revision identities, run, generation, committed
  base/head, file completeness, the code map's revision and the extraction policy. Unrelated
  progress does not move it. Churn uses a fixed 90-day window anchored to a freshness epoch;
  `dispatcher.overlapChurnFreshnessMs` is a global restart setting (one day by default, between one
  minute and seven days), and repeated passes use the same epoch.
- **`dispatch.overlap_snapshots`** (`DispatchOverlapSnapshot`) is still in the schema, with
  foreign keys that cascade CR and repository deletion. Nothing wired writes it today:
  `PrismaOverlapSnapshotStore` and `OverlapEvidenceService` are not constructed in
  `infrastructure/wiring.ts`.
- **Source hashes.** The original brief's UTF-8 SHA-256 is a generated column,
  `change_requests.requirements_content_hash` (`20261112040000_overlap_brief_metadata`), so source
  selection reads metadata only. Rendered requirements revisions carry a semantic
  `source_content_hash`, computed by the document writer with the requirements renderer's context
  exclusion and filled on every new document write. Legacy revisions are prepared by
  `OverlapSourcePreparation`, run by the worker's `overlap_scoring` loop (every
  `dispatcher.overlapWorker.pollMs`, at most `dispatcher.overlapWorker.maxPerPass` change requests
  a pass) through `prepareSourceHashes`, at most 100 revisions at a time; until a source is
  prepared it is unavailable, and a later pass retries it. The change-impact jobs below read these
  sources.
- **Code map revisions.** Governance publishes only the compiled map's current revision hash in
  `governance.code_map_revisions` (`PrismaCodeMapRevisionStore`). The compiled tree stays with its
  in-memory/Git owner. A compare-and-set refuses an older concurrent compile; unchanged content
  reuses its revision. Source publication (`SelectedSourcePublication`) and release admission
  compare the current revision with the one they used; a mismatch means refreshed evidence. The
  repository foreign key cascades deletion.

The overlap worker settings other than `pollMs` and `maxPerPass` (`dispatcher.overlapWorker.*`:
concurrency, per-customer, runtime, lease, attempts, retry) are still registered in
`platform/core/domain/settings/dispatcher.ts`, but nothing reads them since the jobs were dropped.

## Ask execution audit

`models.model_asks.execution_audit` is additive nullable JSON, owned by Ask. It records the
support-policy version, resolved per-link units/ceilings, context/input/response limits, current
required/completed coverage, cumulative response bytes, manifest IDs and failure classification.
It contains no evidence bodies. Older rows remain readable without an inferred budget.
`schema_errors` still means schema errors; history still reads the existing outcome vocabulary.

The execution-budget owner uses existing harness turn units and operator/profile caps. Ask
captures scoped cap settings and the assignment once per question, including subscription links.
Configured dollar ceilings and task-token nudges are forwarded for evidence runs; the latter
remain guidance rather than a stop. Its original answer and one shape repair share a finite deadline and aggregate evidence budget.
A fresh substantive fallback clears coverage while retaining cumulative metering. Shape repair
reuses valid coverage and the original answer; it cannot read evidence to start another judgement.

The named `evidence-support-v1` policy caps raw preparation at 10,000 parts, 16,777,216 UTF-16 code units of selected
content and 1,048,576 code units of names/provenance. It uses a conservative 128,000-token capacity when
capacity is unknown, one UTF-8 byte per token for constructed input, and reserves host/reasoning,
tool argument, output and repair overhead. The supported input allowance is 80% of the smallest
resolved context. A purpose's ceiling remains subject to its operator caps and the finite policy
ceiling (256 counted units, six minutes); the evidence purposes declared in
`models/core/ask/declarations.ts` (`evidence_summary`, `overlap_score`, `change_impact`) each
declare 96. The policy is `EVIDENCE_SUPPORT_POLICY` in `agent-execution/core/domain/execution-budget.ts`. Refused
work is typed `evidence_unsupported` before a model call. Exhausted runtime metering returns
`evidence_budget`; neither creates a score.

Evidence servers declare a 48,000-character serialized MCP result-envelope ceiling and a
4,096-byte argument ceiling. Both tool hosts use the same envelope calculation. Aggregate calls
and UTF-8 response bytes are limited by the resolved context budget, including failed reads.
An unserved page earns no coverage. Other servers retain their existing result/error handling.

Change-impact opts into bounded evidence reduction when context or turn preparation refuses
its whole evidence. Ask first groups small parts losslessly to remove per-part tool overhead.
When that does not fit, `evidence_summary` reads every selected fragment through the same
coverage-enforced tools and retains relevant facts and uncertainty. Summaries are reduced again
only when necessary; a summary that cannot faithfully retain the relevant evidence refuses the
assessment. Every call uses the pinned execution and existing primary/fallback limits, shares
one assessment deadline, and the reduction admits at most 128 summary questions. Unknown
context capacity is unchanged. The final audit's optional `reduction` records its summary Ask
ids and the original source manifest ids; summary questions have their own coverage and costs.
Ordinary questions retain their original refusal behavior unless they explicitly opt in.
The one-time `20261113110000_retry_impact_evidence_with_reduction` migration requeues terminal
`evidence_unsupported` impact jobs with a fresh per-job attempt allowance; their source fences,
epochs, prior attempt receipts, failed judgements and daily budgets remain intact. The normal
worker checks current sources and claims the next epoch before retrying.

`20261112120000_retire_obligation_judge_use` removes only
`models.model_uses.use_id = 'ask.obligation_judge'`, whose provider-backed purpose went when
judging moved to the subscription harness. Historical model asks and model entries remain intact.

## Database process runtime

`shared/infrastructure/data/prisma/DatabaseRuntime.ts` owns construction and shutdown for both
API and worker. `wireSharedPorts` gives stores its existing Prisma client; domain store ports
are unchanged. The runtime owns an external application `pg.Pool` (default maximum 10) and a
separate diagnostics pool (maximum 1, bounded query/connection timeouts). Pool-state snapshots
expose counts and process-scoped connection names, never credentials. Names include the process
role, PID and a random boot identity, so separate containers cannot collide on PID 1.

Prisma uses `disposeExternalPool: false`. Runtime shutdown disposes Prisma before ending both
pools, closes them once even if disposal fails, and refuses new starts/diagnostics after draining
begins. Diagnostics does not consume an application-pool connection. Application transaction
semantics remain characterized independently of runtime ownership; transaction disposal safety
is the runtime adapter's responsibility, rather than individual stores or diagnostics.

`SafePrismaPg` implements the public SQL factory/transaction contracts for disposal safety.
It owns each checked-out transaction client until terminal SQL and release have completed.
Engine-issued commit/rollback SQL is tracked; a bare or late discard sends rollback before
release. Cleanup failure or a connection error destroys that client. Queries and disposal share
one transaction tail, and repeated disposal cannot affect a later borrower. Shutdown drains
owned and pending starts before the runtime ends its pools. A public `pg.Pool` query facade
reuses the pinned PrismaPg codecs and error conversion, without private-field access. The
characterized dependencies are Prisma client/adapter/utilities 7.8.0 and pg 8.21.0; the retained
legacy reproduction and shared fake/PostgreSQL lifecycle contracts govern removing this guard.

`DATABASE_POOL_MAX` resolves the application allowance once at process startup (default 10).
The runtime supplies the same effective limit to API/worker construction and sampled diagnostics;
its separate diagnostics allowance remains 1 per process. Before closing pools it drains injected
diagnostic dependents, including script consumers. The transaction watch retains at most 10
private backend PID/state/age/query-fingerprint details; no query text is collected or exposed.

## Durable assessment jobs

Dispatch owns `change_impact_jobs`, its immutable attempt receipts (`change_impact_attempts`) and
UTC budget reservations (`change_impact_budget`). Overlap scoring has no jobs: it is worked out in
sync. The job rows contain selected reference tokens, never document bodies or a second CR record.
The narrow job reader/command/worker ports (`IImpactJobs`, `PrismaImpactJobs`) have shared
fake/PostgreSQL contracts. Impact keys include CR, basis/arrival, landed head and
selected-source/map version, independently of churn. Current advice and its job settle atomically
under the canonical source/map publication locks. Paid attempts reserve quota at claim, including
failures; a late result or an expired/replaced claim cannot write either advice or quota.

Job states are queued, running, ready, waiting_budget, waiting_model, retryable_failed,
unsupported and obsolete (`IMPACT_JOB_STATES`). No capable impact model produces one free
no_model judgement and a truthful receipt with no Ask id; later checks wait for a capable
assignment without generating another judgement or spending quota. A paid no_model after an
assignment race refunds that reservation. Impact failures retry once after
`dispatcher.judgeRetryMs`, and each paid retry counts toward `dispatcher.judgeMaxPerDay`. The impact
daily ledger initially included existing legacy judgements, then owns all new reservations.
Obsolete-source revival resets that source's attempt allowance, while retaining its epochs,
receipt history and daily spend. Budget waits expose the next UTC reset.

The worker (`wireScoringWorkers`, the `change_impact_scoring` loop) has process concurrency and a
shared per-customer claim limit under `dispatcher.impactWorker.*` (polling, concurrency,
per-customer limit, enqueue/pass limit, runtime and lease). Defaults poll every 5 seconds, allow
one run per customer, two process runs and eight new jobs per pass. Heartbeats extend only a
current claim; worker restart recovers expired claims. Job and attempt rows live until their CR or
repository is deleted: the triggers `remove_impact_jobs_after_cr_delete` and
`remove_impact_jobs_after_repository_delete` (`20261112090000_change_impact_jobs`) remove them with
the owner.

The schema changed expand-first, and the rollout followed `arch.storage-layer#10`: snapshot and
result references and execution audits are nullable for old rows, the new job tables and inactive
model-use markers are additive, and no destructive cleanup was part of the migration. Current
result matching requires the new source/policy identity, so old processes could read old records
during rollout, while background processing waited until the api and the worker both ran the new
code.

Versioned impact advice (`dispatch.judgements`) also carries a private `source_write_nonce`.
Version-aware store writes rotate it. A compatibility trigger
(`20261112110000_change_impact_legacy_write_fence`) preserves an already-versioned row when an old
process tries to update it without a fresh nonce, so a legacy writer cannot replace a verdict while
retaining another writer's source token. The nonce is storage fencing, never public judgement
content; legacy unversioned rows and inserts keep their existing read/write contract. The additive
columns and the trigger were deployed before the new writers, and stay while any old writer can
run. New readers still require a current selected-source token rather than trusting legacy advice.
