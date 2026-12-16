import { z } from 'zod';

// The wire a provider speaks, or one of its models where it serves several
// (llm-provider-design D6, R40): Chat Completions, Responses or Anthropic
// Messages — and System One (_plans/jev/jev-pilots-implementation.md 2.1), the
// typed-decision API of a decision model (`POST <url>/systemone`), which no
// harness drives and no text consumer sends. A wire is a shape, never a vendor;
// Chat Completions stays the default. Its own module because both the agent and
// the provider schemas use it, and those two must not import each other both ways.
export const wireSchema = z.enum([
  'chat_completions',
  'responses',
  'anthropic_messages',
  'system_one',
]);
export type Wire = z.infer<typeof wireSchema>;
