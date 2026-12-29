# Monday ticket triage

Rogo helps people sort tickets and propose work. A question never holds up placement.
Only people withdraw or defer tickets. Rogo never moves or deletes items and adds no
columns or labels. A ticket can sit at any level. Rogo skips tickets with children or
a checked Parent box (when that optional column is mapped), including during follow-up and when applying a preview.

## Connecting a board pair

Use the operator tools with `rogo.admin`. Configure `CONNECTOR_SECRET_KEY`, an active
operations System whose proposals go to the customer, and `ask.ticket_triage` under
Settings → Model uses. Leave `product-tickets.enabled` off while setting up the boards.

1. Read `ticket_board_discover` with a connection ID or with a Monday token and both board
   IDs. Check the groups, users, column types, labels, linked boards and Modules descriptions.
   Before connection, check Development statuses yourself. With a connection, discovery
   filters out the configured closed labels.
2. Use `ticket_board_connect` with the customer, System, token, board IDs and mappings below.
   The token is sealed. Omit it on reconnect to keep it. The first connection sets
   `triageFrom`, including when disabled. Connections marked `reconnectNeeded` cannot run.
   Reconnect and map again to retain the token and original cutoff. Use a multi-level Development board whose subitems
   share the parent's columns. Verify the effects of [Monday rollups](https://developer.monday.com/api-reference/reference/subitems)
   with the board owner before adding a parent's first child. Monday can clear parent inputs.
3. Use `ticket_board_map` with `connectionId`, the full `modules` list, `catchAllItemId` and the
   optional `catchAllOwnerId`, a Development board user tagged on every unsorted ticket.
   Supply each module's Modules board `itemId`, `used`, Monday `ownerId`, `productItemId` and optional
   top-level `parentItemId` for direct work. An unused module only needs its ID and `used: false`. A module
   marked `builtByRogo` needs a distinct project and a repository of that customer.
   To change an owner, send the updated map. No token is required.
4. Check `ticket_board_show` with `customerId`. Only an enabled, mapped pair can run.

| Mapping | Use |
|---|---|
| Tickets columns | `ticketStatus`, `ticketDevelopment`, `ticketModules`, `ticketProduct`, `ticketDetail`, `ticketSeverity` and optional `ticketParent`, `ticketType` |
| Development columns | `devOwner`, `devStatus`, `devModules`, `devType`, `devTickets`, `devParent`, `devDescription`, `devProduct` |
| `newWorkGroupId` | Existing group for top-level Development work. For New Digital Banker use `group_mma787pt`. |
| `triageLabels` | Use `["Not Started"]` for `untriaged`. Map `triaged`, `duplicate` and `done` to distinct labels. `failed` is optional: a label a person added to the Status column, written when triage gives up on a ticket. |
| `closedLabels` | Exclude these Development statuses from open work. |
| `statusLabels` | Map Queued and Done to distinct existing labels. Other mappings are optional. |

Both Modules columns must target the same board. Both Product columns must target the same Product board. Choose the reciprocal Development
and Tickets link columns by ID. Similar names can belong to obsolete links. If Monday
omits partner metadata, discovery checks for matching links in both directions.
Connect refuses an unverified pair or missing labels. Discovery supplies the available Severity and Development Type labels and includes Monday roll-up columns.
The Development Status may be a roll-up: an item without subitems has its own label, a parent has the
label its subitems share, and a parent whose subitems differ reads as open. Replacing a mapped column
changes its ID, so connect again with the new one.

## What happens during a pass

A pass resumes unfinished operations and follows open questions before reading new
leaf tickets created after `triageFrom` with blank or Not Started Status, oldest first. A new
ticket waits until it has gone unchanged for `product-tickets.waitAfterEditMinutes` (default 10,
zero takes it at the next pass), so a person still writing it is not triaged mid-edit. A stored ticket never starts over.
Tickets waiting for an answer or for Done are read together, and so are their updates and the
statuses of their linked items, so a quiet pass makes the same few Monday calls for one ticket as
for a hundred (updates are read 25 tickets at a time). Rogo reads a ticket on its own before it
writes to it, and falls back to single reads when a batch reply cannot be read.
The judge reads the conversation, ticket fields, modules, open items and registered
repositories' functional areas. [Repository Questions](repository-questions.md)
investigates each distinct repository once, including when two modules share it.
The mapped repositories and projects belong to one Rogo product. Nexus spans
its full Monday setup. A ticket's Monday Product field does not split Nexus into
separate repository searches. A different Rogo product under the same customer
is outside the search.
The final judge gets verified findings, the original report and the open Development
items. A corrected verdict uses the same findings. The sweep reserves 30 minutes
for a new evaluation and leaves later tickets for the next pass.

- Link existing work, including subitems. Mark Duplicate only when no new work is needed
  and a linked item other than the catch-all carries another ticket.
- Create a child only when the judge names an open top-level item of that module.
  An omitted parent or a child named as parent means new top-level work in the configured
  group. Refuse foreign or unknown IDs. Supply Owner, Modules, Product, Description,
  the Queued label and a known Type when available.
- Link an unsorted ticket to the catch-all and explain why on the ticket, tagging the catch-all
  owner when one is mapped.
- Ask questions in one update, mentioning the reporter when they have a Monday user ID.
  A reply on an unsorted ticket triggers another assessment. Successful placement removes
  the catch-all link. For other outcomes, quote the reply once on each created item.
- For a blank Summary or one longer than `product-tickets.summaryMaxLength` (default 80
  characters), save a short name and prepend the original to the current Detail in one write.
  An intervening Summary edit requires a fresh plan. Then change links by delta, fill blank
  Modules, Product and Severity where known, and set Triaged or Duplicate only while eligible. Preserve human edits. After Status, propose only new code changes in a module
  Rogo builds. The product owner accepts or declines on the site, under Proposed (a Core person
  can still use Work item proposals). A decline is final.
- When one part of a ticket must be built before another, the verdict says so with `comesAfter`
  on the later placement (positions in `placements`). Rogo refuses an order that names itself, a
  missing or existing item, or a cycle, and keeps it on the later proposal. Once both proposals
  are accepted, Rogo writes "the later work item comes after the earlier one" as the connection's
  System. A failed write is logged (`product.tickets.order_failed`) and never stops the mirror.

## Accepting proposals

The site lists the product's proposals for its product owner with the ticket's name, link and
module and a short summary, never the proposal's description. Accept files the work in the
proposed project or another project of the product; the request's intake then runs and waits for
Start, or starts by itself under `start: auto`. A filing that failed is offered again as "Try
filing again".

With the product's `accept` set to Automatic, a new proposal for one of the product's projects is
accepted as the person who turned it on, while they still control the product's work. Proposals
already waiting when it was turned on stay with a person. A failed accept stays pending and the
policy sweep tries again. An automatic accept is an ordinary accept on Monday: the mirror posts
the Rogo link on the Development item once the work is filed and moves its Status with the work.
Only the site marks it as accepted by policy.

The version 1 Done rule requires at least one linked Development item besides the
catch-all. Every such item must have the mapped Done label. Missing and Canceled items
prevent completion. Recheck the leaf, links and Triaged or Duplicate Status before writing.
Only tickets Rogo itself moved to Triaged or Duplicate qualify. A skipped or unconfirmed
Status write, including an older record without proof, gives no permission to close a
ticket. A reply or reminder preserves eligibility. A different Status ends it.
The rule is independent of direct work mirroring.

The global switch controls the sweep and event consumer. The default interval is five
minutes (`product-tickets.intervalMs`). Each question round gets one reminder after
`product-tickets.reminderDays` (default 3, zero disables reminders). The connection reserves
each new Development item against `product-tickets.maxNewItemsPerDay` (default 10 in 24 hours).
Ticket and direct work share this allowance. A capped ticket waits for another pass.

## Rogo work on Monday

The mirror posts the Rogo link once on the Development item and changes Status when a mapped
label changes. Suggested mappings are Queued → Not Started, Designing → Requirements,
Building → In progress, In review → Review, Waiting on someone → On Hold and Done → Done.
Leave Canceled unmapped to preserve the board value.

Before posting a work link or writing a changed status, the mirror reads the linked
Development item on its configured board. Deleted, archived and unavailable items
stay pending. Their old labels cannot complete a ticket. For `check_development_item`,
check the item ID and board in the history. If a board owner restores the original
item, the next sweep can finish the missing update. Rogo never restores, replaces or
relinks the item automatically.

Direct work is off by default. Set `mirrorWork` on connect to include work created from
that time in exactly one matching Rogo-built module. Direct work goes under the mapped module item when present and into the configured group otherwise. Proposal filings wait for their
own links. Events trigger a fresh status read. The pass reconciles open links and
checks one page of 25 direct work items per pass, saving the cursor between passes.

## A run one step at a time

1. Keep the global switch off. Confirm the connection and review the target with the operator.
2. Call `ticket_board_preview` with `connectionId` and a named `ticketId`. This can include
   an older ticket, a retry or a reply. It stores the verdict and planned operations in
   Core without changing Monday or the ticket's triage record.
3. Review the lines and get approval for this ticket. Call `ticket_board_run` with
   `connectionId` and `previewId`. It holds the sweep lease and applies only that plan
   without asking the judge again. On `PASS_BUSY` wait for the pass. On `PREVIEW_STALE`
   review a fresh preview. Inputs must still match and previews expire after 15 minutes.
4. For a separate work-item check, show the connection and `workItemId` first. On approval
   call `ticket_board_run` with those two IDs. Check the Development item, update and Status together.
   Keep a list of changes for the operator to review and clean up.

A lost update response is reconciled by its operation marker. Monday can replay a create
for [30 minutes](https://developer.monday.com/api-reference/docs/idempotency). After that,
an uncertain create requires operator review (`needs_operator`). Inspect the parent's children or recent top-level items in the reserved group before acting. Rogo never adopts one by matching its name.
A rejected value or an unexpected failure on one link leaves that link pending.
The pass continues with later links and ticket completions. If clearing an old
failure fails, that ticket keeps its retry record while other tickets proceed.
Lost access, throttling after retries,
timeouts and outages stop the pass. The mirror saves a successful link post before
writing Status. A retry reads the current work state and reuses the operation ID
for the same pending transition. Open links remain eligible after the cursor advances.

## When a ticket keeps failing

A ticket's failure is logged and the ticket is tried again on the next pass. Rogo counts the
failures that are the ticket's own: a model error or timeout, a rejected verdict, a value Monday
refuses, an item that is gone. It does not count a stopped pass, the token, Monday rate limits,
outages and timeouts, a model that is not set up, the daily cap or the System.

Triage never places a ticket on partial evidence. It reads each required repository
before placement. A missing, outdated or broken code map never holds a ticket. If a repository
cannot be read (an unknown repository, a clone that cannot be fetched, a target branch missing from it),
the ticket fails with `code_unreadable:<repositoryIds>` and nothing is written to Monday or Rogo.
That failure is counted but never given up on: the ticket keeps its untriaged Status, every pass
tries it again from the start, and the first pass that reads the code triages it and forgets the
failure. The `product.ticket_triage` check names the tickets it holds.

After `product-tickets.maxAttempts` (default 3) Rogo gives up: it stops judging the ticket, logs
`gave_up`, and, when the connection maps `triageLabels.failed`, sets the ticket to that label if
its Status is still untriaged. An uncertain create older than the replay window gives up at once.
`ticket_board_show` lists each connection's failed tickets, and the system status check
`product.ticket_triage` names the given-up ones.

To try again, set the ticket back to Not Started (when the label was written) or preview and run
it by hand. A ticket that succeeds forgets its failures.

See [Product rules](../../_rogo/architecture/product.md#ticket-boards) and
[storage](../storage-layer.md) for ownership and recovery.

## Recovering a specific ticket

Review each ticket independently. For #6 (Back), start with
`pnpm logs ticket 13875738020`. For #18 (QR), start with
`pnpm logs ticket 13875759165`. The historic investigation failures do not
establish either ticket's current state. A separate mirror rejection can concern
older work. Check `ticket_board_show`, the current Status, edits, linked Development
items, module, proposals, work items and prior attempts before deciding what to do.

- If still Not Started with exhausted attempts and no placement, follow the
  preview procedure above for that ID. Check the module, reciprocal links and
  proposed work. The first write requires unchanged ticket inputs and cited files
  at the latest heads. If either changed, preview again and review the new plan.
- If already placed, keep the existing links and proposals. For a missed status
  update, compare the Development item or subitem's board, Status column, type,
  active labels and configured translation with the current work state. Check
  attempted columns separately from any column the provider identified. Obtain
  approval for any mapping correction and for the explicit work-item run.
- Verify the resulting Status and links on both sides, one proposal per qualifying
  new item and one link post. Check the next pass for repeated effects. Leave
  unrelated failure records intact. Never reset a ticket solely because it appeared
  in the historical report.
