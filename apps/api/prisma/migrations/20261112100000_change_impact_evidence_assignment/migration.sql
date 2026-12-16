-- Preserve the operator's provider choices and attribution as history. This purpose now
-- requires the tool-capable assigned Ask agent; model entries themselves remain unchanged.
ALTER TABLE models.model_uses ADD COLUMN inactive_reason varchar(100);
UPDATE models.model_uses
SET inactive_reason = 'evidence_tools_required'
WHERE use_id = 'ask.change_impact'
  AND (entry_id IS NOT NULL OR cardinality(fallback_entry_ids) > 0);
