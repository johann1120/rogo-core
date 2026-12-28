# Repository Questions

A Core operator can ask how a feature works across repositories. For example, ask
“When a customer goes back one funnel step, which component removes the old answer?”
Select repositories belonging to one Rogo product through the Product tools in Ask. A Nexus question can span multiple Nexus projects. Other products of the same customer are excluded.

1. Call `repository_ask` with `customerId`, `productId`, `repositoryIds`, `question` and optional
   `context`. Supply IDs from the customer directory. If `productId` is omitted, Core resolves the product from the first selected repository and verifies all selections against it. Core selects the current
   default-branch revisions. Save the returned `questionId`.
2. Call `repository_answer` with that customer and question ID. While the state is
   `running`, the investigation is still in progress. A complete answer includes
   attributed claims, per-repository findings, uncertainty and citations at fixed revisions.
   Check the cited ranges before acting on a hypothesis. A failed investigation prevents
   synthesis. Its result can still show which repositories answered.
3. To stop a question, use `repository_cancel` with the same two IDs. The state can
   remain `stopping` until the sessions release their slots and checkouts.

All three tools require a signed-in Core person with `work.view` for the customer
and access to each selected repository. Only the asker or a person with
`work.manage` for the customer can cancel. Core checks current grants again on
lookup. The customer site never offers these tools. Answer lookup is local to the
API process that accepted the request and expires an hour after completion or
when that process restarts. Operational history follows log retention separately.

## How the answer is built

Models groups aliases by repository, fetches each repository and pins its revision.
Each investigator and the final placement decision receive the repository's description
and the functional areas of its code map at that revision. The map is a guide. A map
naming files that are gone is still used. When a map is missing or broken, the
investigator reads the source directly. A repository that cannot be fetched or listed
stops the investigation.
Each distinct repository gets a separate
`repository_question` assignment and a read-only checkout. Claude Code uses
Read, Grep and Glob. Codex uses the working-tree tools on its own disposable copy.
A citation needs both a successful read of those lines and a match against the
pinned file. A search hit alone cannot support a claim.

Configure the assignment and subscription login before use. In Subscriptions,
**Max questions** defaults to four investigation slots per subscription. These
slots are independent of headless and analysis capacity. A question has 20 minutes
for investigation including queue time and five minutes for synthesis. A fallback
needs 12 minutes remaining. Check the lease outcome before raising capacity.

General questions use one `repository_answer` synthesis. [Ticket triage](ticket-triage.md)
uses the same findings in its own placement decision. A general question has no
Monday or work-item effects.

## Diagnose a run

Run `pnpm logs question <questionId>` from Core. For a ticket use
`pnpm logs ticket <ticketId>`. The first line shows the current outcome and next
action. Check the first failing call, its session, the revision and any later retry.
A missing terminal event can mean interruption or a gap in retained logs. Check the
time window before drawing conclusions. Use `--expand` for authorized trace fields
and `--json` for structured output. See [history lookup](../observability-framework.md#repository-questions-and-ticket-history).
