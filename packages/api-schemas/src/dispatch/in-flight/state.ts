import { z } from 'zod';

// Decision 3: amber is only ever yours.
//   yours   — a stop the pipeline planned: it asked a person
//   stuck   — a stop nobody planned, with a reason from a closed list
//   moving  — a step is running and making progress
//   queued  — a draft waiting for what it comes after
//   held    — running work stopped by an outage; it goes on by itself
//   paused  — a person paused it
//   done    — merged, or completed with its PR open
export const inFlightStateSchema = z.enum([
  'yours',
  'stuck',
  'moving',
  'queued',
  'held',
  'paused',
  'done',
]);
export type InFlightState = z.infer<typeof inFlightStateSchema>;
