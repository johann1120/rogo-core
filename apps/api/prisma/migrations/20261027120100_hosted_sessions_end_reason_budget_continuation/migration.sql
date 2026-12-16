-- Hand-written: the session anchor's end-reason CHECK lists every `SessionEndReason`
-- (`src/agent-execution/core/domain/session-anchor.ts`, `SESSION_END_REASONS`)
-- (_plans/cr-diagnosis-finds-the-cause.md 1b.1).
--
-- `budget_continuation` joined the end reasons in e05ad1d0 without this CHECK, which
-- 20261019060000_person_asks last widened: every budget-continuation save was refused by the
-- database, and the step failed as a lost lease (CR-12, prod, 2026-10-27). The table moved to
-- `agent_execution` in 20261019235000_schemas_by_domain, its constraint with it.
-- `test/e2e/agent-execution/hosted-sessions-end-reason-check.prisma.e2e.spec.ts` fails when this
-- list and `SESSION_END_REASONS` differ.
ALTER TABLE "agent_execution"."hosted_sessions" DROP CONSTRAINT "hosted_sessions_end_reason_known";
ALTER TABLE "agent_execution"."hosted_sessions" ADD CONSTRAINT "hosted_sessions_end_reason_known"
  CHECK (end_reason IS NULL OR end_reason IN
    ('idle', 'interrupted', 'interrupted_submitted', 'failed', 'delivered', 'cancelled', 'stepped_in', 'asked', 'budget_continuation'));
