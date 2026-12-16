-- An agent's subscription chain (_plans/subscription-fallback/design.md, D4): at most two
-- `{profile, effort}` links its headless runs move to. Every existing agent has none.

-- AlterTable
ALTER TABLE "agents" ADD COLUMN "subscription_fallbacks" JSONB NOT NULL DEFAULT '[]';
