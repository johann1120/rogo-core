-- Run by `db:reset` before `prisma migrate reset` (_plans/mvp-rework/13-schemas-by-domain.md).
--
-- `migrate reset` drops and recreates only the schemas `schema.prisma` lists. The 14 feature
-- schemas that `20261019235000_schemas_by_domain` retired are no longer listed, so on a database
-- still in the layout before that migration (an e2e or local stack reset before its api restarted
-- and migrated) they would survive the reset with their tables, and the replay would stop at the
-- first migration that creates or drops one of them. A reset destroys everything anyway; this
-- drops what it would otherwise miss. A database past the migration has none of them: a no-op.
DROP SCHEMA IF EXISTS
  "work_items", "cr_intake", "identity", "capabilities", "run_records", "run_analysis",
  "run_retrospectives", "run_audit", "bot_hooks", "attachments", "target_chat", "decisions",
  "agent_approvals", "agent_interface"
CASCADE;
