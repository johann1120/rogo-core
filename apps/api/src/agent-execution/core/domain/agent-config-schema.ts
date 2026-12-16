// Zod schema for the JSONB `Agent.configuration` column. Validated at read
// time so a typo in a seeded row throws immediately instead of producing a
// silent "always-default" config (P4-D13).
//
// admin-ui-execution-and-defaults Phase 10 — harness/model/mode/effort/caps
// used to live here as a `profile` id looked up in the code-owned catalog;
// they are the agent row's own columns now, so this JSON blob holds only
// per-agent extras (the Null agent's `nullScenario`, a system handler's
// knob) that are not execution config at all.
//
// `strictObject` on purpose: a row still carrying a `profile` key (or any of
// the profile fields) must FAIL here, loudly, rather than have it silently
// ignored while an operator believes it still does something.

import { z } from 'zod';

export const agentConfigurationSchema = z.strictObject({
  parameters: z.record(z.string(), z.unknown()).default({}),
});

export type AgentConfigurationJson = z.infer<typeof agentConfigurationSchema>;
