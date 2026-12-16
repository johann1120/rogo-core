// Shared prompt rendering for execution and its input estimate.
import type { AskQuestion } from './types.js';

export function systemMessage<T>(
  question: AskQuestion<T>,
  jsonSchema: Record<string, unknown>,
): string {
  const parts = [
    'Answer with one JSON value and nothing else: no prose, no code fence.',
    `What the answer is: ${question.output.description}`,
    `Its JSON Schema:\n${JSON.stringify(jsonSchema)}`,
  ];
  if (question.output.example !== undefined) {
    parts.push(
      `An example of the shape (not of the content):\n${JSON.stringify(question.output.example)}`,
    );
  }
  return parts.join('\n\n');
}
