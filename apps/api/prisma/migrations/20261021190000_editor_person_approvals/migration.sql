ALTER TABLE platform.agent_action_requests ADD COLUMN requested_by_sub VARCHAR(255);

-- Equivalent to approvalRequesterSub / parseViaActorId: the prefixes have fixed lengths;
-- preserve the entire subject suffix, including colons, pipes, Unicode and newlines.
UPDATE platform.agent_action_requests
SET requested_by_sub = CASE
  WHEN left(requested_by, 23) = 'via:editor:claude_code:' AND length(requested_by) > 23
    THEN substring(requested_by FROM 24)
  WHEN left(requested_by, 17) = 'via:editor:codex:' AND length(requested_by) > 17
    THEN substring(requested_by FROM 18)
  WHEN left(requested_by, 4) = 'via:'
    AND substring(requested_by FROM 5 FOR 36) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND substring(requested_by FROM 41 FOR 1) = ':' AND length(requested_by) > 41
    THEN substring(requested_by FROM 42)
  WHEN requested_by NOT LIKE 'system:%' AND requested_by NOT LIKE 'via:%'
    THEN NULLIF(requested_by, '')
  ELSE NULL
END;

CREATE INDEX agent_action_requests_requested_by_sub_status_idx
  ON platform.agent_action_requests (requested_by_sub, status);
