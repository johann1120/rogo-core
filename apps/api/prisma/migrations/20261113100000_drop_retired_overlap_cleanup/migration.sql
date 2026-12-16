-- The overlap job tables were retired by 20261113060000. Their cleanup triggers
-- live on the surviving parent tables and otherwise make every parent DELETE
-- fail by referring to the dropped jobs table. Keep this forward-only so already
-- migrated environments receive the correction without changing migration history.
DROP TRIGGER IF EXISTS remove_overlap_jobs_after_cr_delete
  ON change_requests.change_requests;
DROP TRIGGER IF EXISTS remove_overlap_jobs_after_repository_delete
  ON organization.repositories;
DROP FUNCTION IF EXISTS dispatch.remove_overlap_jobs_for_cr();
DROP FUNCTION IF EXISTS dispatch.remove_overlap_jobs_for_repository();
