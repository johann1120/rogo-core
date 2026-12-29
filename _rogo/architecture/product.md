---
id: arch.product
title: Product context and Delivery
description: Domain ownership, idempotent mutations, attachment recovery, published delivery reads and shared Ask tools.
kind: architecture
status: active
concerns: [architecture, boundaries, persistence, security]
functionalAreas: [product, product-tickets]
paths:
  - apps/api/src/product
  - apps/web/src/work-tracking/features/create-work
  - apps/web/app/(authed)/(change-requests)/change-requests/new
  - packages/api-schemas/src/product
severity: blocking
delivery: summary
evidence: cite_file
activities:
  designer: Design against Ownership, Writes and recovery, Reads and pages, and Ask and tools below.
  planner: Keep ports before their users and include receipt replay, scope, stale and failure contracts.
  coder: Follow the domain ports and customer-scoped receipt rules below; never import a foreign store.
  reviewer: Check each section against the proposed behavior and cite any departure.
  code_review_l1: &review Check domain boundaries, customer scope, idempotency, stale checks and recoverable partial writes.
  code_review_l2: *review
  code_review_l3: *review
owner: product
---

## Summary

Product organizes a customer's product context and shapes work. A product contains an arbitrary-depth
area tree; a work item is created from the product and may link directly to several areas. At depth zero, areas have no repository
mapping. Moving to zero clears mappings and preserves the entire tree. At positive depth the
first N levels map to repository functional areas. Descendants inherit the closest mapping.
`ProductAreaReads` returns the tree and any repository and project associated with each area. Delivery composes the existing work and
change-request ports.

## Constraints

1. **Product owns only its schema and reads foreign facts through published ports.**
2. **Customer-scoped receipts precede stale checks; destructive content changes are atomic.**
3. **Every cross-domain partial write is recoverable by retry with the original operation id.**
4. **Shipped means merged; ready-to-close is independent of history windows.**
5. **Reversible Ask edits retain their original inverse and refuse stale Undo.**
6. **Native Product reads and writes require the verified offline activation attestation.**

## Ownership

Product owns nested areas, ideas, descriptions with append-only revisions, notes, product work
context, direct work-area sets, repository-qualified mappings and synchronization operations.
Products/projects/repositories belong to organization: read `OrgDirectory`, write projects through
`OrgWrites`; never import frozen organization CRUD or a foreign store/model into Product.

`subjectKinds` resolves product, project, area and idea identities within the customer. Unknown,
missing and foreign subjects return 404. Area parents must belong to the same customer/product;
the storage transaction prevents cycles. Areas retain content, archive state and idea provenance.
Duplicate titles are permitted: identity and full path distinguish areas. Ideas remain attached
to execution projects; conversion creates an area through the same synchronization owner.

Legacy feature tables and raw adapters remain conversion sources and diagnostic history, without
a runtime feature lifecycle/work writer. Converted features retain their area id. New commands use native area subject kinds.

## Writes and recovery

`AreaService` owns lifecycle/content admission. `ProductWorkService` owns product/execution scope,
creation, explicit files and classification. Their mutations carry customer-scoped operation ids.
Identical replay returns its original answer, changed payload is `OP_MISMATCH`, and a conflicting
version is `STALE`. Area deletion refuses children, live work links and published mappings; subject
content/attachment outbox changes are atomic. Missing-work repair uses the link owner.

Work context persists product and selected execution project even with an empty area set. Store
only normalized direct links; replacing the complete set is atomic and versioned, with an empty-set
tombstone. Never materialize ancestor links or split work because it crosses areas. Each member executes in one project.
`ProductRequests` groups members by the first work item's id. Existing rows identify themselves.
A site request can omit the project. Core groups functional area suggestions by eligible project.
With no matches it uses the only eligible project or refuses an ambiguous choice. A multi-project
command reserves all parts and their order together. Each project has its own creation operation.
All members and dependencies must exist before intake starts. Undo checks every version and
change-request link before cancelling intakes and work and removing the recorded edges.

Creation reserves the original command, calls `WorkItemCreator` with its operation id, retains
empty product context, writes the selected area set, copies only confirmed files, and reads full
detail. Interactive creation additionally starts intake once. `createAndLink`, used by plan filing,
starts no intake. Retries resume committed steps, preserving ids and command identity after a lost
reply. `product.link.failed` records failures. The browser never duplicates this sequence.

Attachments retain the existing ordered leased outbox: link before unlink, fence deleted targets,
retain source ids and cap retries. Converted areas can read their source idea's files while
relinking is pending. Revisions pin files until removed. Inactive customers' operations are skipped
before processing, without consuming attempts. See [attachments](attachments.md).

## Repository alignment

`AreaSynchronizationService` owns mapped creation/rename/reparent/alignment, participating repository
selection, guarded depth changes and reconciliation. `PRODUCT_AREA_SYNC_DEPTH` is a customer-only
nonnegative integer, default 2, resolved through the existing settings registry. Roots are level 1.
Every area through N must map by repository id plus functional-area id in explicitly selected
product repositories; parent mappings must agree in the same repository. No title matching or
implicit write to every repository. Stronger N is refused while its preview has unresolved gaps.

At N=1, creating a Payments root either reuses a selected published definition or publishes a new
Payments definition with its purpose in the selected repository. Below N, existing functional
areas are suggested first and custom areas remain valid; optional alignment preserves area identity.
Canonical definitions remain in the repository's code map. Read work-tracking's
`RepositoryFunctionalAreas`; publish through governance's narrow `FunctionalAreaPublication`, which
reuses the canonical map renderer/validator and non-force default-branch publication. Rendering
YAML or updating a cache is not success. Durable operations retain pending/failed/conflicting state
and original command/basis for retries across process restart.

Governance emits published refresh completion after revision CAS/cache replacement for webhook,
timer and unchanged refreshes. Product reconciles mapped labels/parents and newly enforced nodes
from the published map, with startup catch-up and retry sweeps. Missing definitions expose a
conflict without deleting content. Customer synchronization serialization is separate from short
product transactions; it fences settings and repository publication together.

## Reads and pages

`ProductReadService` and `ProductAreaReads` compose organization, published work reads and
`InFlightItems`. The shared traversal/membership helpers derive full paths and ancestor rollups,
deduplicating by work-item id across sibling or parent-plus-child links. Product association is
authoritative even with no links; infer old unassociated work only where execution context is
unambiguous. Uncategorized is a valid empty direct set. Search, counts, activity and shipped work
read the same complete work set, including paged work sources.

The API flags unavailable activity and preserves content. Linked open work carries its
queued, intake or ready state before a CR exists. Shipped requires a merge and uses merge time.

Delivery groups the same cached rows with `deliveryGroupOf`; its badge uses the same rule.
Ready-to-close work items are independent of the Done window. Terminal history is paged from
the CR store, including completed without merge, failed and cancelled. The Dispatcher reads
`WorkInFlight`, which retains its live-only contract. Peek and the independent CR window render
the CR page's existing controls and live snapshot, never separate ticket-resolution logic.

Delivery's list sections have one owner, `deliverySections()` (`apps/web/src/dispatch/lib`):
Status (by `deliveryGroupOf`), Area (a CR's first declared, else designed, functional area) or
Work item; drafts, intakes, ready work items and the step-in slot are placed there, and the list,
its keyboard order and the peek's area all read it. The grouping and the folded sections per
grouping are the person's `delivery.list` preference, never the URL. Done is a section in every
grouping, folded by default; in Pipeline it is the one switch for finished work — history is
read only while it is unfolded, and the State filter offers Done in Functional areas only.

The CR monitor is the chrome-less window `/windows/delivery-monitor`, opened from the list's
toolbar through `openWindow` (its own placement). It reads the same live view through
`useInFlight` every 20 s (Matrix, Board, Timeline; finished CRs on the Timeline through the Done
read) and shows Delivery's unreadable and outage warnings. A click peeks the CR and posts a
`select` hint on the customer's `deliveryChannel`; Delivery selects it by id. "Open in Delivery"
focuses the opener, or opens `/delivery?cr=<id>`, which Delivery reads once on load.

Preferences live in platform per person/key, with local cache and retry while disconnected.
Capture creates a project idea or a subject note through existing attachment owners. Accepted
System proposals become captured ideas, with one exception: a proposal that names the project it
is filed in (`fileInProjectId`, a flag work-tracking owns and a ticket board's proposals set) is
filed as a work item when accepted. It goes through `fileProposedWork` into that project, or the
one the person picks instead, under the operation id `proposal:<id>` and its acceptor, is linked
to the project's product and starts intake; it is never captured as an idea.

Delivery’s **Create work** opens `/change-requests/new`. The route resolves the header
customer and selected or first product, reads its area tree and keys the work-tracking pane
by customer and product. Creation uses `ProductWorkService` once per operation. Close returns to
Delivery, save opens the item and Create another clears the review for a new draft. The Work
page’s New menu uses its existing direct create path.

## Ask and tools

Product contributes native subject starts and one `product` toolset to the shared conversation
base. Scoped arguments are `productId`, `projectId`, `areaId`, `ideaId` and their `to…Id`
destinations; retain their dedicated customer resolvers. Do not reuse `id` (work item) or `subject`
(next actions). Tools carry `work.view`/`work.edit`; editor acts retain approval policy.

The work pane reuses the shared form conversation to propose existing area ids with short reasons.
Only ids from `product_work_area_options` are eligible; the person confirms or adjusts the complete
set and explicit files before creation. Suggestions create no area and change no links. Manual
selection remains usable without AI. Changed drafts/selections reject stale proposals, and an
uncertain create freezes its original payload/operation id for recovery.

Reversible acts preserve the pre-edit inverse before acting, including after a lost reply. Undo
uses the resulting revision/version and refuses later edits. Description previews, capture and
starter prompts use shared chat. Costly/irreversible acts retain approval.

## The site API

A customer's Product site calls Core under `/site/v1`, on a listener of its own (`SITE_PORT`,
mutual TLS, off unless grants are stored and the port and its three certificate files are set). The
main listener serves no `/site/v1` route. Every route is declared with `declareSite` in
`platform/features/middleware/route-access.ts`: a permission, at the person (`sitePerson`) or at a
product place (`sitePlace`). A person with no role at the place gets `NOT_FOUND`; with a role that
lacks the permission, `NOT_ALLOWED`. One mapping (`site-errors.ts`) turns every refusal into
`{ error: { code, message, retryAt?, reason? } }`; no internal message or detail leaves Core.

`packages/site-api` owns the schemas, route table, client and stream reader. Product copies
its sources unchanged. The quick gate checks compatibility with `compat/recorded.json` and
runs the recorded client against Core. [Local fixture instructions](../../_docs/environments.md#local-product-site)
cover the development key source and the three site roles.

Site invitations grant a role on one product. A legacy project parameter must belong to that
product and confers no additional rights. The site uses the entire product for settings, areas,
events and work. Core project roles remain available to Core users.

The following services live in `product/core/site/` unless a path says otherwise.

- `SiteRequests` reads work through `RequestReads`, including a bug's expected result and
  severity. Ideas have no number or area links. Older done pages take `done=before:<cursor>`
  using the preceding reply's `olderDone` value. A request is complete at the latest completion
  of all its members. The request id breaks ties. Notes and files use the first member. Ordering
  two requests orders every later member after every earlier member.
- `ProductProgress` (`dispatch/core/product-progress/`, port `RequestProgress`) supplies
  status for lists, detail, related work and each change in a workflow. Only a caller with
  `cr.answer` sees “Needs you” for an open question. Others see “With the delivery team”.
  `FinishedActivities` supplies the actual start (null when unknown) and running activity.
  Each station summary describes its recorded activities or state.
- `SiteSimilar` caches match ids and reasons. The current caller's listing supplies the
  status of each match. A related read takes up to 20 ids and omits missing requests.
- `SiteSettings` (`platform/core/site-settings/`) stores the work list per person and place,
  with an optional `density` (`comfortable` or `condensed`). The richer `grouping` keeps
  `groupBy` readable by older clients as `area` or `none`. The conversation layout
  (`placement`: `panels`, `bar` or `full`; the navigator's and the dock's `open` and `width`) is
  stored per person in the customer scope, beside the last place, so it follows the person across
  places and devices. A window placement is live, never stored; only the window's last size and
  position (optional `window`: `width`, `height`, `left`, `top`) are kept, for the next one.
- Functional areas reach the site as components: `RequestProgress.functionalAreasOf` names the
  areas a request's changes touched (the shared rule in `api-schemas` `dispatch/in-flight/areas.ts`),
  and `site-functional-areas.ts` turns them into `{ key, name }` with a digest key. No repository,
  path or area id leaves Core; `components` on a request is optional, and `GET …/components`
  lists the product's.
- `SiteEvents` filters `PlaceEvents` by place and person for polls and held streams. An event
  raised with `permission: 'work.control'` (the work proposal events) reaches only a caller whose
  place answers `canControl()`.
  On replay, the opening heartbeat carries the requested cursor and each event carries its
  own. A gap or a new epoch calls for a reread. Heartbeats recheck access.
- `siteAreaTree` and the area store share `canAddArea` for `canAddRoot` and `canAdd`.
  The store checks the enforced depth, archived ancestors and any supplied
  `parentVersion` under its write lock. Receipt replay precedes the version check.
- `SiteWrites` passes supplied operation ids to the write owner as
  `s:<site>:<person>:<opId>`. Uploads send raw bytes, name and content type. Their owner
  recognises retries by content. The client's download serves request files and conversation images.
- `SiteQuestions` — the open questions for a product person as one versioned batch, and their
  answers as one batch: an intake's waiting batch when every question of it is at product level
  (`IntakeActions`), and questions a Delivery operator forwards (`ForwardedQuestions`,
  work-tracking). A partial batch, an unknown choice and an older version are refused; the first
  answer stays. Matching text, rationale and choices across members share one visible question.
  The saved version, answers and original targets let a retry finish only the outstanding writes.
- `SiteIntakeReview` — the intake review of a request for a product person, read only, at
  `work.view`: `SiteRequests.one` first (a request outside the place is `NOT_FOUND`), then one
  review per member that has an intake, from `IntakeActions` (`latestFor`, the newest proposal
  version, questions, comments, decisions). It carries the stage steps and the current one
  (`review-words` in `api-schemas`, the owner Core's own intake page reads too), the intake's
  state apart from the version's, the verdict, what was understood, each proposed change request
  under its project name, the decisions with their source and the change of each part. A part
  reads `needs` only for a caller with `cr.answer` on a product-level batch, `delivery`
  otherwise. Left out: repository ids, functional area ids (a component is `componentKey` and a
  label by `SiteFunctionalAreas`' one rule), `location`, smells, open questions, notes, pinned
  commits, a `derivedFrom` that names a change request and rework lists. Free text is shown as the
  analyst wrote it. `SignallingIntakeStore` signals every proposal version and every decision
  write, so a draft raises `request.changed`.
- `CustomerReleases` (`change-requests/core/customer-releases/`) — whether a change is released.
- Site creation and edit proposals use the caller’s product scope. Accept and undo
  pass through SiteWrites. Resolve edit access through Organization’s SiteCallers
  port on each action, including undo. Preserve the delivery parts when editing the request.
  The site comparison tool uses the shared wireframe schema. Only the owner can
  read its validated before and after regions through the conversation feed.
- `agent-execution/core/assist/pictures.ts` mounts images, comparisons, mockups, diagrams and
  product activity in that order on the site server. It also supplies Core Ask with diagrams
  and comparisons, stored pictures when a customer is known and activity for a resolved product.
  Work-item and form target chats receive diagrams and comparisons only.
- Mockups: `site_show_mockup` (`agent-execution/core/assist/site-mockup.ts`) is the site's tool
  for a screen or a change to one. Only the person who opened the conversation can call it. It
  checks the page with the shared `mockupErrors`, narrows the title to 80 characters before
  anything is written, uploads the page as that person (`text/html`), links it as an agent file
  of the conversation and emits `site.mockup`, an `answer` with `mockup: { fileId, title }`; the
  link is taken away again when the event cannot be stored. The returned `fileId` is what
  `site_file_attach` keeps with a request. `site_show_comparison` stays for a quick sketch.
- `SiteConversations` uses the `site` entry of the Ask access policy and filters outgoing
  events field by field (`agent-execution/core/assist/site-filter.ts`). `SiteMessageLedger`
  records a digest per conversation and `clientId` over the text, what the person is viewing and
  the file ids. Matching content returns `duplicate`. Different content or a legacy entry
  without a digest returns `INVALID` with `operation_reused`.
- A site message may carry `priority`: `now` steers the turn in progress, `next` waits for it;
  left out, the assist purpose's default (`next`). The digest covers it only when present, so the
  same `clientId` sent at another priority is `operation_reused`. `POST …/conversations/:id/stop`
  (`work.edit`, the owner only, a closed conversation `NOT_FOUND`) stops the running turn through
  the base's interrupt and answers 202; nothing running is a no-op. The site filter shows the stop
  as an `answer` with `notAnswered: true` and the text "Stopped", once.
- One conversation per person and place: `GET …/conversation` opens or reopens the person's
  current one, and creating another closes the rest (`closeOthers`). A closed conversation
  refuses writes with `NOT_FOUND`; closing the current one is `NOT_ALLOWED`. The list pages by
  50, newest activity first: a full page carries `older`, an opaque cursor the next call passes as
  `before` (the store's `listOf` takes the last row's position). `q` filters by the person's name
  for a conversation or its subject's, before the page is cut. The first page carries `pinned`,
  the person's readable pinned conversations, the last pinned first, when there are any; they stay
  in the ordinary pages too. `PATCH …/conversations/:id` (`work.edit`, the owner only, closed ones
  too) sets `name` (1 to 80, or null to clear) and `pinned`; a conversation shows its `name` and
  `pinned` beside the subject's `title`. On reopening, the
  session resumes when the host still holds it; otherwise a primer (`site-primer.ts`) carries the
  conversation's earlier turns and files and the answer is marked `summarised`.
- A message may name up to three subjects the person is viewing (an area or a request). Each is
  checked against the person's reads, labelled by `SiteAskReads.labelOf` (`Area A › B`,
  `Request 12 Title`), echoed on the message event as `contextLabels` and given to the agent as
  a `<viewing>` block.
- Files in: `POST …/conversation/files` takes raw bytes into the person's conversation; a message
  names up to ten files by `fileIds`. `SiteFiles` (`agent-execution/core/assist/site-files.ts`)
  checks each is the person's own upload or a file the person can read in this customer, links it
  to the conversation and writes it into the session's folder, listed to the agent in a
  `<files>` block. Files out: the agent's `site_make_file` writes Markdown or CSV (validated,
  at most 1 MB) as a new version of a key and emits `site.file`, which the site reads as an
  `answer` with `file`. `GET …/conversation/files` lists the agent's documents of the current
  conversation, latest version first with the earlier ones, unchanged for the clients that read
  it. `GET …/conversations/:id/files` lists every file of one conversation the person owns at the
  place, closed ones included, newest first: `threadFilesOf` (`site-files.ts`) folds the agent's
  documents, the person's uploads, images shown from the code and mockups, each with its `kind`
  and `from`; metadata comes in one `getMany`, and a file that is gone is left out.
  `GET …/conversations/:id/files/:fileId` serves a file of that conversation only (a message or
  agent file link, or an image owned by it), however old the conversation; the older
  `GET …/files/:id` still serves files of the person's 50 latest conversations, for links already
  given out.
- File formats (`agent-execution/core/assist/site-file-formats.ts`) are one registry: each format
  names its extension, content type, source (`markdown` or `table`) and renderer. Markdown and CSV
  are stored as written; `html`, `docx` and `pdf` are rendered from Markdown and `xlsx` from CSV
  rows by the `DocumentRenderer` port (`agent-execution/infrastructure/documents/`: pure
  JavaScript, no scripts or event attributes in HTML, PDF fonts bundled, at most 5 MB). The model
  never writes HTML or binary content. A rendered file goes through Attachments'
  `uploadGenerated`, the only path that takes the two Office types and HTML above the 300 KiB
  mockup cap; ordinary uploads keep their rules. A retry is the same source digest and format
  (`sourceSha256` beside the rendered `sha256`), so the same source as Markdown and as PDF makes
  two files. A failed render uploads nothing. A new format is one entry and one renderer.
- Work activity (`product/core/activity/work-activity.ts`) is the one owner of "what changed in
  this product in this window": the place's repositories through `OrgDirectory`, each read with
  `BaseMoves.since(…, until)` (author and per-path line counts), one row per commit on the default
  branch, the window at most 31 days and 500 rows, a repository without a checkout listed as
  unavailable. Size (`size.ts`) is S under 50 changed lines, M under 400, L above, after one
  exclusion list (lockfiles, `dist/`, `vendor/`, minified and snapshot files). A commit Rogo
  landed sits in one `Rogo` lane, named by its visible request with the requester as
  `requestedBy`; other commits carry their git author and subject. `site_work_activity` reads it
  under the person's `work.view`; `site_show_activity` re-reads the window and emits
  `site.activity`, an `answer` with `activity` (rows and per-person totals) that the site draws as
  a timeline. The agent summarises the rows; it never runs git for activity over time.
- Status reads: `site_blocked`, `site_stale` and `site_ready_to_close` fold `WorkStatus`
  (work-tracking port, typed facts for given work items; the operator tools `whats_blocked`,
  `stale_work` and `ready_to_close` read the same port) per request in `site-status.ts`, limited
  to the place's requests. A request is stale only when no part moved; ready when every open part
  is ready. They read only; acting stays with the existing approvals.
- Diagrams: `site_draw_diagram` (`agent-execution/core/assist/site-diagram.ts`) takes Mermaid
  source of a named kind (at most 20,000 characters) and checks it in Core: the first line names
  the kind; no `%%{` directives, `click`, `href` or `javascript:`; no HTML but `<br>` (and a
  class diagram's `<<annotation>>`). It emits
  `site.diagram`, an `answer` with `diagram`; the site draws it with Mermaid in strict mode,
  shows the source when it cannot, and downloads it, like the activity chart, as SVG or PNG.
- A person starts a new conversation with `POST …/conversation/next`: it ends the current one,
  which stays in history, and opens the next current one. Closing the current one directly stays
  `NOT_ALLOWED`.
- Site approval operations (`product/features/agent-interface/site-acts.ts`): attach a
  conversation file to a request or an area, and add a note to a request or an idea. Each is a
  card the person accepts, with its undo (detach, remove the note). `siteActTool` fills the
  customer, product, place label and file name; the model gives only ids.
- The product owner's operations, under `work.control` (`tool-access.ts`): `site_request_start`,
  `_hold`, `_resume`, `_cancel`, `_release`, `_close` through `RequestControls.act`, and
  `site_proposal_accept` / `_decline` through `SiteWorkProposals`. `siteActTool` files the card
  with the request's controls version (`SiteAskReads.controlsVersion`), so a card whose request
  moved since is refused `STALE`. Hold and Resume undo each other; Cancel, Release, Mark done and Decline
  have no undo and their card says so. The site checks `work.control` when the card is accepted
  and when it is undone. The owner-only reads `site_request_controls` and `site_work_proposals`
  (`SiteAskSeen.canControl`) tell the model what is offered.

Product imports other domains only through the ports its fence lists
(`product-imports-only-its-ports`).

## Product owner controls

Decision: one permission, `work.control` (`shared/core/domain/permission.ts`), held by
`product_owner` and engineers, gates every act below, on the site (`declareSite`) and in Core
(pause, resume, cancel, intake approve and `integration_review` resolve accept it). A requester or
a viewer sees no controls, no work policy and no proposals.

- **Offers.** `RequestControls` (`product/core/site/request-controls.ts`) is the one answer to
  which of Start, Hold, Resume, Cancel, Release and Mark done (`close`) a request offers now, and why not; the rules
  are `request-control-rules.ts` (`stageOf`, `offersOf`). The request detail carries `controls`
  for a caller who holds `work.control`. Each act carries the controls version (a digest of the
  facts it was offered on) and an operation id: an older version is `stale_version`, a replay
  answers from `ProductReceipts`.
- **The acts.** Start approves the intake's submitted proposal (`IntakeActions.approve`) or starts
  a waiting draft (`startLinked`). Hold records the owner's hold (`RequestHolds`) and pauses the
  running change requests; Resume resumes only what the hold paused. Cancel withdraws a request
  with no change request (`ProductWorkService.withdraw`), cancels drafts and running work, and is
  refused once a change has its first implementation commit. Release approves the
  `integration_review` ticket (`ChangeControls.release`). Mark done closes the request's work items
  through Core's guarded completion (work-tracking's `WorkItemCompletion` port); it is
  offered once every open part's changes have ended with at least one completed. Each goes through the service that owns
  it; `ComposedRequestWork` (composition root) adapts them.
- **The hold.** `startLinked` refuses a held request (`OWNER_HOLD`), so no start path, Core's
  intake approval included, starts it. The Dispatcher reports a held draft whose turn has come as
  held (`owner_hold`), and the in-flight view and `explain_cr` name it as the product owner's hold.
  A request's site status reads On hold with `held: true`; a startable request not yet started
  carries `start` (`you` under a manual start, `itself` under an automatic one), so a site shows
  who starts it without matching its sentence.
- **Waiting to be marked done.** Finished work stays in flight until a person marks it done. Its
  status carries `close`: `you` with `waitingOn: 'you'` for a caller with `work.control`, `owner`
  for everyone else. A request of several parts asks only when every part has finished.
- **Work policy.** `ProductWorkPolicy` keeps per product whether proposals are accepted, work is
  started and finished work is released `manual` or `auto`, who set each mode and when
  (`acceptSetAt`, `startSetAt`, `releaseSetAt`). `GET`/`PUT …/work-policy` read and set it;
  `paused` names an `auto` mode whose setter no longer holds `work.control`.
- **By policy.** `WorkByPolicy` (`product/core/policy/work-by-policy.ts`) acts for an `auto` mode
  as the person who set it, only while they hold `work.control`, and never on a held request. It
  starts on an intake's signal, releases on `ticket.opened` for a review ticket opened after
  `releaseSetAt`, and accepts on `work.signal.proposal_created` a pending proposal for one of the
  product's projects made after `acceptSetAt`; turning `auto` on acts on nothing that was already
  waiting. `WorkPolicyConsumer` feeds it and the `product_work_by_policy` sweep retries what a
  signal missed. Each act is kept as a receipt `policy:<mode>:<key>` with `byPolicy: true` and
  logged (`product.policy.started`, `.released`, `.accepted`, `.paused`).
- **Proposals on the site.** `SiteWorkProposals` (`product/core/site/site-work-proposals.ts`)
  lists the proposals whose project is one of the product's, pending first, with structured
  fields only: title, kind, the ticket's name, link and module and the summary
  (`TicketProposalFacts`, from the triage record's propose operation), the work item number once
  filed, `byPolicy` and `filingFailed`. Never the description or rationale. Accept (optionally
  into another project of the product), decline and retry an unfiled accept go through
  `WorkItemProposalsService` as the person; a proposal outside the product is `NOT_FOUND`, a
  decided one `not_offered`. Filed work goes through `ProductWorkService.create` and waits for
  Start, or is started by policy, like any request.

## Plan filing and cutover

Native plans declare `Rogo format: 2`: independent Product area definitions, standalone Work item
sections with complete Product areas sets, and a phase/work-item/functional-area/dependency grid.
`PlanContextReader` captures paths/content/open work and mapping depth/scope/identities/revisions.
Pure rules share alignment policy with the coordinator. The fit judge evaluates area reuse and
work cohesion/deliverability; several area links alone never require splitting.

`PlanFiler` consumes a stored clean check, freezes its organization execution scope, resolves new
areas in parent order, calls `ProductWorkService.createAndLink` once per new work item and
`updateAndLink` once per item its section names on an `Existing:` line, and records
dependencies through `WorkItemOrders`. The filing identity includes repository, path and digest;
retries resume the reservation's original check/command, with one final audit event and no intake.
`WorkItemEdits` owns editing a work item for another domain and refuses one whose delivery has
started; the plan check reads the same fact, so an item with a live change request is never replaced.
Format-1 checks/filings remain tagged raw history via `plan_history`, never new commands. An
unfinished format-1 filing blocks native reservation and conversion; finish it with the retained
pre-cutover owner before stopping old writers.

`IProductAreaActivation` is a narrow runtime read authority. Only format 2, `active` status and a
non-null `verifiedAt` admit native reads/writes, filing replay, synchronization/recovery and sweeps.
No missing-row default, startup conversion or seed conversion. The one-time operator script in
`_wip` backs up and atomically converts a declared customer scope, aligns through the shared
publisher, verifies preservation/mappings and explicitly activates. Its narrow offline capability
requires a converted marker and exact source/backup digests. Keep writers stopped until activation;
failed verification remains inactive. Fresh customers require explicit zero-legacy initialization.
Follow [the offline move procedure](../../_docs/move-from-mvp.md); real-data execution
is an operational action, separate from implementation verification.

## Ticket boards

Rogo assists people with triage and never rejects, holds, withdraws, or defers a ticket.
Only leaf tickets without a checked Parent box qualify. Start with blank or Not Started.
Only a confirmed Triaged or Duplicate write by Rogo permits automatic completion.
Recheck the same Status and links before moving to Done when all linked
Development items excluding the catch-all are Done and at least one qualifies. See [ticket triage](../../_docs/features/ticket-triage.md).

- **Configuration.** `TicketBoardConnections` owns the board pair, mapped columns, existing
  labels, catch-all, module map, System and switches. Only enabled, mapped connections run.
  `module-map.ts` owns the choice of parent and owner. A named item must be open and in
  the named module. Only a top-level item can receive children. Without a suitable parent,
  create in the configured Development group. Direct work prefers the mapped parent. Unsorted work links to the catch-all.
- **Monday writes.** Only `TicketBoards` may write. Add no columns, groups or labels. Never delete, archive or move items or updates.
  - Create Development items with mapped Owner, Modules, Product, queued Status,
    Description and optional Type. Link existing work without changing its fields.
  - Change the ticket's Development links by delta. Fill only blank Modules, Product and Severity.
    Replace a blank or overlong Summary only after rechecking it. Preserve the full
    original above the current Detail in the same mutation.
    Re-read Status before writing Triaged or Duplicate and preserve human decisions.
  - Ask without blocking placement. Track an open question independently of outcome.
    Allow one reminder. A reply triggers reassessment when unsorted, otherwise one bounded
    quotation with a ticket link per created item. Remove the catch-all when placed.
- **Write order and recovery.** Store the pure `planTriage` result in `TicketTriageStore`
  under the ticket lock before applying it. Register each kind with dispatch and a done
  reducer. Apply ticket text, links, fields, Status, then proposals.
  - A mutation carries its operation ID as idempotency key. Recover an update by marker
    and author. Reuse a create key within 30 minutes. An uncertain older create needs
    operator review and is never matched by name.
  - `TicketWorkLinks` owns reservations and proposal, work and mirror state. Reserve before
    each create under the connection lock. Count all reservations in the last 24 hours
    against the customer setting for that connection. A retry reuses its reservation.
- **Failures.** `TicketTriageFailures` owns a ticket's failures, apart from its triage record.
  The pass counts a failure of a new ticket, a reply or a resumed plan; `triage-failures.ts`
  says which failures are not the ticket's (a stopped pass, the token, Monday rate limits,
  outages and timeouts, a model not set up, the daily cap, the System). After
  `product-tickets.maxAttempts` the pass gives up and skips the ticket; `needs_operator` gives up
  at once. A used module's repository whose code cannot be read stops the judge
  before the model runs (`code_unreadable:<repositoryIds>`): nothing is written, the failure is
  counted but never given up on, and every pass retries the ticket. The optional `triageLabels.failed` must exist on the Status column and is written only
  over an untriaged Status. An outcome, a successful `ticket_board_run` or a person setting the
  labelled ticket back to untriaged clears the failure. `ticket_board_show` lists failures and the
  non-blocking readiness check `product.ticket_triage` names given-up tickets and the tickets an
  unreadable repository holds.
- **Proposals.** Only new code changes in Rogo-built modules receive proposals, keyed
  `monday:<connectionId>:<devItemId>`. The System proposes through `TicketWork` with
  `fileInProjectId`; the proposal writes `work.signal.proposal_created`. The product owner
  accepts or declines on the site (a Core person on Work item proposals), or `accept: auto`
  accepts it as the person who set it (Product owner controls). A decline is final. The propose
  operation keeps the ticket's name, module and summary for the site, and `comesAfter`: the
  propose operations of the same ticket it waits for. On each decision `TicketWorkOrdering`
  writes that order through `TicketWork.order` (`WorkItemOrders`, as the System) once both
  proposals are accepted.
- **Customer scope.** `connectionScopeProblems` checks the customer, mapped projects,
  repositories and active System's proposals customer at configuration, pass, preview,
  run and mirror boundaries. Check a typed ticket's board before gathering evidence.
- **The token.** A Monday token is stored only sealed.
  - It is sealed with `CONNECTOR_SECRET_KEY` through `SecretBox`; without the key no token is
    stored or opened.
  - No tool returns it, and it never appears in a log line, an audit event or a stored action.
- **Logs.** A `product.tickets.*` line carries ids, an outcome and a failure category, and never
  ticket text, a person's name or an email.
- **Switches.** `product-tickets.enabled` defaults off and gates the sweep and event consumer.
  `ticket_board_run` alone may write with it off. Hold the connection lease and apply only
  the named stored preview or work item. Reject expired previews and changed evidence.
  Preview changes neither Monday nor triage records. Production copies disable connections,
  remove the key and clear the override.
- **The mirror.** `TicketStatusMirror` posts the work link once as an update and writes
  changed labels from `developmentStatusOf` through `statusLabels`. Unmapped states leave
  Status alone. Require an active item on the configured Development board before a link
  post or status write. Keep inactive links pending and exclude inactive items from completion.
  Serialize writes per link. Reconcile open work and page through direct work
  using the durable sweep cursor. Direct mirroring requires `mirrorWorkFrom`, work created
  at or after it and exactly one matching Rogo-built module. A ticket proposal or a filing
  operation awaiting its proposal link never creates a second Development item.
- **Boundaries.** Product reaches work-tracking and change requests only through `TicketWork`.
  - `ComposedTicketWork` in the composition root implements it.
  - The judge asks through the `ticket_triage` Ask purpose.
  - Use the Models `RepositoryQuestions` port for verified findings at pinned revisions.
    Keep placement, ticket attachments and board credentials under Product control.
    Never pass board credentials to an investigation. Group module aliases sharing
    one repository and reuse the findings for a corrected verdict. Refuse placement
    on incomplete evidence and check cited files against current heads before applying
    a preview. A stopped evaluation never consumes a ticket attempt.
  - Persist the link post before the status write. Keep a rejected item open for
    reconciliation with the same operation ID on retry. Stop the pass on lost access,
    throttling, timeout or outage. Keep unrelated work moving after item errors.
