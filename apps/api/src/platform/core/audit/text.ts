// Free text on its way into a fact (_plans/cr-retro/detailed-design.md §4): secrets
// scrubbed first, then capped — a person's words at 2000 characters, a model's or the
// system's at 500. A long value is shortened, never quarantined.

import { capText, MODEL_TEXT_MAX, PERSON_TEXT_MAX } from '@rogo/audit-events';

import { scrubSecretsInString } from '../../../agent-execution/core/domain/agent-trace-redaction.js';

/** What a person typed: redo instructions, ticket comments, override reasons. */
export function personText(text: string): string {
  return capText(scrubSecretsInString(text), PERSON_TEXT_MAX);
}

/** What a model or the system wrote: error messages, rejection reasons. */
export function systemText(text: string): string {
  return capText(scrubSecretsInString(text), MODEL_TEXT_MAX);
}
