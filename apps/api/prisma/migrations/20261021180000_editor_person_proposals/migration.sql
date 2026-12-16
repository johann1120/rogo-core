-- Historical proposals remain System-authored. New proposals may belong to a person, with
-- exactly one identity on each row. System keys retain their existing uniqueness.
ALTER TABLE work_tracking.work_item_proposals
  ALTER COLUMN proposed_by_system_id DROP NOT NULL,
  ADD COLUMN proposed_by_sub VARCHAR(255),
  ADD CONSTRAINT work_item_proposals_one_proposer
    CHECK ((proposed_by_system_id IS NULL) <> (proposed_by_sub IS NULL));

CREATE UNIQUE INDEX work_item_proposals_proposed_by_sub_customer_id_key_key
  ON work_tracking.work_item_proposals (proposed_by_sub, customer_id, key);

ALTER TABLE run_insights.proposals
  ALTER COLUMN proposed_by_system_id DROP NOT NULL,
  ADD COLUMN proposed_by_sub VARCHAR(255),
  ADD CONSTRAINT retrospective_proposals_one_proposer
    CHECK ((proposed_by_system_id IS NULL) <> (proposed_by_sub IS NULL));
