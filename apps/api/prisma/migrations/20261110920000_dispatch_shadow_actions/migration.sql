ALTER TABLE dispatch.actions DROP CONSTRAINT actions_kind_known;
ALTER TABLE dispatch.actions ADD CONSTRAINT actions_kind_known CHECK (kind IN (
  'start', 'switched_on', 'switched_off', 'pause', 'resume', 'resume_interrupted', 'release', 'redo',
  'next_to_run', 'unblock_cr', 'shadow_release', 'shadow_comparison'
));
