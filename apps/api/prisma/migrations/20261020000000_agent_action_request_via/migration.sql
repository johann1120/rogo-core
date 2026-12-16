-- Ordered after 13's move (20261019235000_schemas_by_domain): the table lives in "platform" by then.
-- How a person through a model filed an approval request (_plans/mvp-rework/11-rogo-toolsets.md, A2):
-- `{ "conversationId": …, "model": … }` for a conversation (or `{ "editor": … }`), null for a
-- System's request. The executor reads it back so the approved act's audit line names the
-- conversation and the session's model, after a restart too. Outside the dedupe key and the
-- fingerprint: nothing about deciding a request changes.

-- AlterTable
ALTER TABLE "platform"."agent_action_requests" ADD COLUMN "via" JSONB;
