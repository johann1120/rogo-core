---
id: arch.attachments
title: Attachments — one store for pasted files, referenced by what they belong to
description: How a file a person pastes, drops or picks is checked, stored under its customer, linked to the work item or conversation it belongs to, read back behind auth, and swept when nothing links to it.
kind: architecture
status: active
concerns: [architecture, boundaries, security, persistence]
activities:
  designer: >
    Design against the Constraints below and cite the ones your design touches. A design that
    serves a file without auth, lets a browser link a file to an owner it does not write, keeps a
    file nothing links to past the retention window, or puts bytes under a filename the person
    chose is a breach; change this document first if the design needs it.
  planner: >
    A new owner is one step: its kind in `attachmentOwnerKindSchema`, a link through
    `Attachments.link` in its own write path, and an unlink when it goes. A new file type is one
    step: its entry in `ATTACHMENT_CONTENT_TYPES` and, if it has one, its magic bytes.
  coder: >
    Follow the Constraints. Reach files only through `work-tracking/core/ports/Attachments.port.ts`; never
    import from an attachments/ folder outside it. Link in the owner's own write path, never from
    the browser; unlink when the owner goes.
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. A route
    that serves a file to a System or without auth, an upload accepted without its type and
    magic bytes checked, a link route, an owner that never unlinks, or a path built from a
    filename are each a rejection on their own.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [attachments]
paths:
  - apps/api/src/work-tracking/core
  - apps/api/src/work-tracking/features/attachments
  - apps/api/src/work-tracking/infrastructure/data/prisma/attachments
  - packages/api-schemas/src/work-tracking/attachments.ts
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/work-tracking/core/attachments/attachments.ts
    - apps/api/src/work-tracking/features/attachments/attachments.routes.ts
owner: platform
---

## Summary

An **attachment** is a file a person pasted, dropped or picked where text is written — a
screenshot in a work item's description, a log in a chat. It is stored once, under its customer
(`work_tracking.files`, bytes through `IBlobStore` in scope `work-tracking`), and **referenced** by what it
belongs to (`work_tracking.links`: file, owner kind, owner id). One screenshot can belong to a
conversation and to the work item drafted from it. In Markdown a file is
`![name](attachment:<id>)`.

A screen mockup is a `text/html` attachment, including one uploaded directly by a person. The
work-item assistant proposes `{ title, html }`; the page uploads it only when the person accepts,
then inserts `![Mockup: title](attachment:<id>)` into the description through the shared Markdown
encoder. Dismiss creates no file. Intake carries HTML beside the code as readable text.

A site conversation is a second mockup source. Its `site_show_mockup` tool runs the same
`mockupErrors` checks and the same upload cap, uploads the page as the person who opened the
conversation and links it as an agent file of that conversation. The site's file route serves a
`text/html` file with `Content-Security-Policy: sandbox`, to that person only.

The area (`attachments`) sits in the work-tracking domain (`apps/api/src/work-tracking/`): `work-tracking/core/attachments` (the checks, the links, the sweep), the published
port `work-tracking/core/ports/Attachments.port.ts`, its store (schema `work_tracking`) and the routes under
`/api/attachments` (upload, read, an owner's list, remove). The design:
`_plans/target-chat-and-attachments.md`.

## Constraints

1. [judgement] **A file is checked before it is stored.** An upload must be an allowed type, within
   the size limit, and its content must match its type. Anything else is refused, never stored.
   - The allowed types are `ATTACHMENT_CONTENT_TYPES`; the limit is `ATTACHMENT_MAX_BYTES`.
   - An image or a PDF starts with its type's magic bytes.
   - Text is UTF-8 with no NUL.
   - A person's HTML file takes the same limit as any file. `ATTACHMENT_MOCKUP_MAX_BYTES`
     (300 KiB) caps the mockups an assistant makes (`mockupErrors`) and what the web shows inline;
     a larger page is offered as a download. A generated document keeps
     `ATTACHMENT_GENERATED_MAX_BYTES`.
   - A zip (`application/zip`) is opened before it is stored, by `ArchiveReader` and nothing else.
     Refused: a path that leaves its root, a link, an encrypted entry, two entries with one name,
     a zip inside it, a `.git` folder, over `ATTACHMENT_ARCHIVE_MAX_FILES` files or over
     `ATTACHMENT_ARCHIVE_MAX_BYTES` unpacked. Sizes are counted as the entries are read, never
     taken from what the zip declares.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
2. [judgement] **The server owns where a file is stored.** The filename a person gave is only
   metadata.
   - A server-minted UUID owns the file row and its scoped content reference.
   - Blob identity is the server-computed digest.
   - Legacy disk lookup accepts that UUID only.
   - A working-folder copy is `<id8>-<safe name>`; a zip's is a folder of that name, its files
     inside at the paths the upload checked.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
3. [judgement] **Files sit behind auth and are never sniffed.** Every route is behind auth and the
   default deny for Systems, and nothing is read before auth.
   - The upload's raw parser is its route's own, so nothing is read before auth.
   - A read serves an allowed image inline and everything else as a download, with
     `X-Content-Type-Options: nosniff`.
   - HTML is always a download with `Content-Security-Policy: sandbox`; opening its API URL
     cannot execute scripts on the API's origin.
   - The web fetches HTML behind auth and renders it as iframe `srcdoc`, with
     `sandbox="allow-scripts"` and no `allow-same-origin`. A trusted head precedes the supplied
     HTML: CSP denies resource loads except inline styles/scripts and data images, then app tokens
     supply light/dark colors. The authoring check is feedback, not the isolation boundary.
   - Frame height messages must come from that iframe's `contentWindow`, match one finite-height
     shape, and are clamped; listeners are removed on unmount. Full-size uses the same sandbox
     in the shared dialog. Theme changes re-inject tokens.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
4. [judgement] **The owner links its files through its own service.** There is no generic link route: what a file
   belongs to links it in its own write path. An owner that goes unlinks its files.
   - A work item's save links the files it names in its own transaction.
   - A conversation links a message's files when it records the message.
   - Core Ask links mockups, images and each file a message names under `ask_conversation` with
     the conversation ID. A message's files go through the site Ask's own check and copy
     (`SiteFiles.accept`): the sender's own upload or a file they may read, copied into the
     Ask's folder and named in the turn's `<files>` block.
     `agent-execution/core/assist/pictures.ts` checks the sender's write access and uploads as
     that person. Reads and lists require the conversation's customer, `work.view` at its
     subject and read access to the Ask. A failed event append removes the new link. Closing
     the Ask unlinks all of its pictures for the normal unreferenced-file sweep.
   - The site conversation links each file a message names under a `site_message` owner, and each
     version the agent makes under a `site_agent_file` owner; the owner id is derived from the
     conversation and the file (`messageFileOwner`, `agentFileOwner`), so "is this file in this
     conversation" is one owner check and every version of an agent file stays its own file.
     These owners are private to the conversation: a subject's customer is never read from them.
   - A link checks the file is of the owner's customer, and is idempotent.
   - Product subject add/remove/move routes call `SubjectAttachmentService`, validate both owners,
     enforce the destination limit and persist an idempotent outbox operation. Supported subject
     owners are product, project, area and idea; legacy feature links remain retained conversion
     sources. Area conversion and pending operations preserve file identities; runtime processing
     requires verified customer activation. Immutable description revisions retain every
     referenced file under the `description_revision` owner.
   - Who may read a file is one check, `AttachmentAccess`, over the registered owners; the HTTP
     routes and the tools both call it.
   - Reads by id and owner require `customerId`, checked against the registered `AttachmentOwners`.
     Missing or inconsistent owner/file customers return 404. `ofOwner` exposes link time as
     `linkedAt`; Product's New indicator uses that time, not file creation time.
   - A change request links its request's files under `change_request` when it starts, so the
     build keeps them after the request drops them; its deletion unlinks them. Which files it
     has is the CR store's fact; the link only keeps the bytes.
   - A work item proposal links its files under `work_item_proposal` until it is filed or
     declined, and again when it is reconsidered. A plan check links its files under `plan_check`
     until it is filed or expires.
   - One file on or off a work item, outside the form's own save, goes through
     `work-items/work-item-files.ts`, for the site and the tools alike.
   - An owner holds at most `ATTACHMENT_MAX_PER_OWNER` files.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
5. [judgement] **A file nothing links to is swept.** A file nothing has linked to for a day is
   deleted. A file that belongs to something is never removed by hand.
   - `unreferenced_since` is set at upload and when the last link goes, and cleared by a link.
   - A file unreferenced for `ATTACHMENT_UNREFERENCED_RETENTION_HOURS` (24) is deleted: row, then
     content reference, then unreferenced bytes.
   - The attachment row and its content reference are created in one transaction.
   - The sweep also recovers dangling references and orphan blobs older than one hour.
   - One pass runs at a time, under a lease row.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.

## Rationale

- Referencing rather than owning lets the same screenshot travel from a chat into the work item
  it drafted without a copy, and lets intake read it from the work item.
- Linking in the owner's write path keeps "what a work item shows" and "what a work item keeps"
  the same set: a browser cannot pin a file to something it is not saving.
- Customer data in a file nobody keeps is a retention obligation; the sweep is how it is met.

## Details

- The design, with the tables, routes and limits: `_plans/target-chat-and-attachments.md`.
- Who may call: `rule.systems-default-deny`.

The leased sweep moves legacy `$DATA_DIR/attachments` bytes into blobs idempotently, removing a
disk copy only after its content reference commits. Reads fall back to disk until migration is
complete. Attachment blobs are included in database dumps and their retained drive copies.
