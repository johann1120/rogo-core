-- The stop-point domain and dispatcher setting support both design and plan review.
-- Keep existing design stops valid while admitting the current release-planner default.
ALTER TABLE change_requests.change_requests
  DROP CONSTRAINT change_requests_stop_after_known;
ALTER TABLE change_requests.change_requests
  ADD CONSTRAINT change_requests_stop_after_known
  CHECK (stop_after IS NULL OR stop_after IN ('detailed_design', 'release_planner'));
