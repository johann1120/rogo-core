ALTER TABLE change_requests.questions ADD COLUMN level VARCHAR(20) NOT NULL DEFAULT 'technical';
ALTER TABLE change_requests.questions ADD COLUMN level_set_by VARCHAR(255);
ALTER TABLE change_requests.questions ADD CONSTRAINT questions_level_known CHECK (level IN ('product', 'technical'));

CREATE TABLE work_tracking.item_forwarded_questions (
  id UUID PRIMARY KEY,
  work_item_id UUID NOT NULL REFERENCES work_tracking.items(id) ON DELETE CASCADE ON UPDATE CASCADE,
  customer_id UUID NOT NULL,
  text TEXT NOT NULL CHECK (btrim(text) <> ''),
  why TEXT,
  choices JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(choices) = 'array'),
  forwarded_by VARCHAR(255) NOT NULL,
  forwarded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  answer JSONB,
  answered_by VARCHAR(255),
  answered_at TIMESTAMPTZ,
  CONSTRAINT item_forwarded_questions_answered_whole CHECK ((answer IS NULL) = (answered_at IS NULL))
);

CREATE INDEX item_forwarded_questions_work_item_id_forwarded_at_id_idx ON work_tracking.item_forwarded_questions(work_item_id, forwarded_at, id);
CREATE INDEX item_forwarded_questions_customer_id_answered_at_idx ON work_tracking.item_forwarded_questions(customer_id, answered_at);
