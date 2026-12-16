CREATE TABLE agent_execution.site_conversation_messages (
  conversation_id UUID NOT NULL,
  client_id VARCHAR(100) NOT NULL,
  person_sub VARCHAR(255) NOT NULL,
  customer_id UUID NOT NULL,
  day DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, client_id)
);

CREATE INDEX site_conversation_messages_person_sub_day_idx
  ON agent_execution.site_conversation_messages (person_sub, day);

CREATE INDEX site_conversation_messages_customer_id_day_idx
  ON agent_execution.site_conversation_messages (customer_id, day);
