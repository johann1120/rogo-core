// The question rules every judge of a question to a person shares
// (_plans/mvp-rework/05-asking-the-person.md, "The judges"): rules only, no model. Extracted from
// intake's question judge (`cr-intake/question-judge.ts`) and the assessment's
// (`intake/assessment/tools.ts`), which call them with no change in behaviour, and used by the ask
// rules (`rules.ts`).

// Case, spacing and punctuation do not make a question a new one.
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function blank(text: string | undefined): boolean {
  return (text?.trim() ?? '') === '';
}

// A question's options carry exactly one recommendation, with its reason: what is wrong, or null.
export function recommendationProblem(
  options: readonly { recommended?: boolean | undefined; reason?: string | undefined }[],
): string | null {
  const recommended = options.filter((option) => option.recommended === true);
  if (recommended.length !== 1) {
    return `mark exactly one option recommended (it has ${String(recommended.length)})`;
  }
  if (blank(recommended[0]?.reason)) return 'give the recommended option its reason';
  return null;
}

// A question is grounded when it says where it comes from: a location or a context.
export function isGrounded(question: {
  location?: string | undefined;
  context?: string | undefined;
}): boolean {
  return question.location !== undefined || question.context !== undefined;
}
