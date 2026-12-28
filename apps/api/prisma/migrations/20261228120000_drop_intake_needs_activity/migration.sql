DELETE FROM agent_execution.activity_agents
WHERE activity_type = 'intake_needs';

DELETE FROM change_requests.activities AS activity
WHERE activity.activity_type = 'intake_needs'
  AND NOT EXISTS (
    SELECT 1 FROM change_requests.activity_records AS record
    WHERE record.activity_type = activity.activity_type
  );
