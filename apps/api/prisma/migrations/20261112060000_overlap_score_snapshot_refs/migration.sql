ALTER TABLE dispatch.dispatch_overlap_scores
  ADD COLUMN left_snapshot_id varchar(64),
  ADD COLUMN right_snapshot_id varchar(64),
  ADD COLUMN policy_version varchar(100);
