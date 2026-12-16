-- harness-session-modes Phase 2 — a ticket's `kind` says who resolves it AND
-- how: `human | auto_session | user_session`. `interactive` covered both
-- session modes and the web had to guess (it hosted a session for every one).
--
-- Every `interactive` ticket this platform has produced came from an
-- auto-session assignment (the hosted path was the only one the web could
-- drive), so they all become `auto_session`. A pending ticket that had been
-- assigned to a developer's own editor becomes auto-session too; cancel and
-- redo the step if that is not what was wanted.
UPDATE "interactive_tickets" SET "kind" = 'auto_session' WHERE "kind" = 'interactive';
