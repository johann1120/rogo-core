ALTER TABLE models.subscriptions ADD COLUMN max_questions INTEGER NOT NULL DEFAULT 4 CHECK (max_questions >= 0);
ALTER TABLE models.subscription_leases DROP CONSTRAINT subscription_leases_kind_known;
ALTER TABLE models.subscription_leases ADD CONSTRAINT subscription_leases_kind_known CHECK (kind IN ('headless','text','usage_probe','analysis','judge','question'));
