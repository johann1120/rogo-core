# Move one customer from Rogo MVP to Core

Use the offline importer on a restored dump and a fresh Core staging database.
Keep Core workers, schedulers, webhook deliveries and hosted sessions disconnected
from staging. A rehearsal does not transfer ownership of live work.

## Preparation

1. Inventory customers, products, repositories, work items and open deliveries.
   Record the source migration, backup digest, repository revisions and webhook owners.
   Keep both the database and the attachment directory backup private. Inventory
   unfinished plan filings. Finish them with the original MVP version before moving.
2. Keep existing work with its current writer. Stop admitting new changes for this
   customer on MVP. Finish in-flight changes there. Quiesce the customer's write
   sessions, source jobs and attachment processing before taking the final snapshot.
   Hold cutover until held_in_mvp is zero and the customer has one reviewed route
   for each request. Keep the pre-move application and data available for rollback.
3. Take a PostgreSQL custom dump of organization, product and work_tracking and
   public._prisma_migrations from the same frozen source. Restore pre-data and data
   into an empty rogo_move_source_* database on Core local. Exclude organization.systems.
   The migration check requires 20261126140000_product_plan_format_version and
   its repository checksum. Restore Core's migrated schema into a separate empty
   rogo_move_target_* database. Use restricted database credentials on loopback
   port 19303. Do not run this import against a live database.
4. Set MVP_DUMP_URL, CORE_IMPORT_URL and MOVE_CUSTOMER (one UUID) in the private
   shell. Run `pnpm --filter @rogo/api exec tsx scripts/import-from-mvp.ts`.
   Keep the report. Run it again and confirm that every inserted count is zero.
   A conflict, interrupted run or mismatched link aborts the transaction. Restart
   from the same snapshot. A new snapshot needs a clean target.

## What moves

The client and declared customer come first, then their products, projects and
repositories. Review clone paths, direct merge settings and repository credentials
before activation. Clone code from the approved remotes separately. Re-enroll
people from the approved identity list and grant their product roles under stored
grants. The pinned MVP schema has no Core people or grant records. Authors are
retained as history. An author string does not establish a person's access.

The importer retains native area IDs and parent links. A legacy project area becomes
a product root under that project's product. Each feature becomes a child area
using its original ID, with descriptions, revisions, notes and work links retargeted.
Duplicate names and execution scopes need review. Ambiguous projects abort the run.
Code-map alignments stay in the archive. Confirm free areas before enabling the site.
Each placed work item becomes a request with its own ID. Work item kinds, projects,
functional areas, completion dates and order survive. Unplaced initiatives remain
work-tracking history until assigned. Never invent a project for them.

MVP keeps the original CR links, ongoing execution, approvals, decisions, chat,
ideas, receipts, attachment metadata and file bytes. Retain read-only access to the
archive. Compare file hashes and authorize any later file transfer separately.
Never present a missing attachment as copied. Verify history links in the archive
before removing MVP write access.

## Verification and switch

Compare each selected row and link with staging. The importer checks full row
content after conflict handling. Verify no other customer, no missing request IDs,
the area tree, work order and descriptions. Compare the counts of archived files,
changes and unplaced rows. Resolve all gaps with the operator before activation.
Preview with a viewer and a requester. Disable MVP writes and its webhook receiver
for the repository before enabling Core's webhook and writers. Keep one receiver
per repository, confirm delivery and record the change. If switching fails, stop
Core writes and its receiver first. Reconcile any new Core work before returning
ownership to MVP. Restore the MVP receiver and jobs only after confirming that
there is no concurrent writer.

## Local rehearsal, 2026-12-16

A local MVP dump contained two customers and 59 items. The selected customer
contributed 2 products, 5 projects, 5 repositories and 56 items. One legacy root
and two features became three areas, with three area links and two descriptions.
All 56 request IDs matched their work items and no other customer was present.
Interrupting after product.work_items left zero customers and items. Resuming
inserted 254 rows across all selected tables. Both reruns inserted zero.
The snapshot had 35 in-progress items, 49 CR links and one file to retain on MVP.
This was a rehearsal. No live routing, identities or production data changed.
