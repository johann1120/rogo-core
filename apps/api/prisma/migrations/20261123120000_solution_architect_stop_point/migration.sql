-- Admit the solution_architect stop point that dispatcher.stopAfter now defaults to.
ALTER TABLE change_requests.change_requests
  DROP CONSTRAINT change_requests_stop_after_known;
ALTER TABLE change_requests.change_requests
  ADD CONSTRAINT change_requests_stop_after_known
  CHECK (stop_after IS NULL OR stop_after IN ('solution_architect', 'detailed_design', 'release_planner'));
