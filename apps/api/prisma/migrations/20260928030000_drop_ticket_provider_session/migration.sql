-- The ticket's own copy of the resume anchor goes
-- (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4h).
--
-- Since chunk 4b every hosted session keeps what resuming it needs in
-- `hosted_sessions`, keyed by the ticket's id for a CR ticket's session; the
-- migration that made that table copied each ticket's provider session id
-- into it, and every open since has written the row. The ticket kept its own
-- column only for the fallback that seeded a missing row from it, which 4h
-- removes with the column.

ALTER TABLE "interactive_tickets" DROP COLUMN "provider_session_id";
