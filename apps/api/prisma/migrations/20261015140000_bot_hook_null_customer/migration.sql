-- The operations System may hold a hook (_plans/change-request-agent-interface.md, 5.5): its
-- subscription has no customer and receives every customer's events of its types. A customer
-- System's subscription still carries its customer; the service keeps the two apart (a null
-- customer only for a System of no customer), since a CHECK cannot read the System.
-- Widens rule.bot-hooks-signed-and-scoped.
ALTER TABLE "bot_hooks"."subscriptions" ALTER COLUMN "customer_id" DROP NOT NULL;
