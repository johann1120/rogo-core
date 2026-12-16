-- Product acts share the existing approval store and retain its pending-call uniqueness.
ALTER TABLE platform.agent_action_requests DROP CONSTRAINT agent_action_requests_subject_kind_check;
ALTER TABLE platform.agent_action_requests ADD CONSTRAINT agent_action_requests_subject_kind_check
  CHECK (subject_kind IN ('change_request', 'work_item', 'product', 'project', 'feature', 'idea'));
