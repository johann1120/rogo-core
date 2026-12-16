// The wire reader owns explicit pointer selection for runtime and presentation alike.
import type { CompletionAssessment, CompletionSource } from '@rogo/api-schemas';
import { readCompletionSourceReceipt } from '@rogo/api-schemas';

export { type CompletionSourceRead, readCompletionSourceReceipt } from '@rogo/api-schemas';

/** Transition callers map either unknown outcome to the existing revalidation path. */
export function completionSourceReceipt(
  output: unknown,
  source: CompletionSource,
): CompletionAssessment | null {
  const read = readCompletionSourceReceipt(output, source);
  return read.outcome === 'saved' ? read.assessment : null;
}
