// Turning a dropped artifact into a request draft (intake detailed design
// Phase 5, "drop anything"): today an attached file
// (_plans/target-chat-and-attachments.md, 2.4).
//
// Honest about its limits: a log or a pasted thread is text we can summarise
// into a request the owner corrects. A screenshot is NOT — reading it needs a
// vision call this path does not make. In that case the draft comes back
// empty with a note saying so, rather than the surface inventing a request
// from a filename.

import { truncate } from '@rogo/api-schemas/primitives';

// What a draft is made from: an attached file, with its text when it is text.
export interface DroppedArtifact {
  filename: string;
  contentType: string;
  // Undefined for binary (an image needs a vision call, which the drafter reports rather than
  // fakes).
  text?: string | undefined;
}

export interface ArtifactDraft {
  request?: string | undefined;
  note?: string | undefined;
}

// Cap what reaches the model: a 5MB log is not a prompt.
const MAX_PROMPT_CHARS = 12_000;

export const DRAFT_SYSTEM_PROMPT = [
  'You turn a dropped artifact — a log, an error dump, or a pasted conversation —',
  'into the FIRST DRAFT of a change request, which its owner will then correct.',
  '',
  'Rules:',
  '- Write what someone appears to WANT or what is BROKEN, not a summary of the file.',
  '- Plain sentences. No headings, no bullet lists, no preamble.',
  '- Never invent specifics the artifact does not contain. If the artifact does not',
  '  say what should change, say that plainly in one sentence.',
  '- 120 words at most.',
].join('\n');

export function buildDraftPrompt(artifact: DroppedArtifact): string {
  return [
    `A change-request owner dropped in "${artifact.filename}" (${artifact.contentType}).`,
    'Draft the change request it implies.',
    '',
    '---',
    truncate(artifact.text ?? '', MAX_PROMPT_CHARS, { noting: true }),
    '---',
  ].join('\n');
}

// Decide what to do with a drop WITHOUT calling a model — so the caller can
// skip the LLM entirely for cases where it would add nothing.
export function planArtifactDraft(artifact: DroppedArtifact): {
  needsModel: boolean;
  draft: ArtifactDraft;
} {
  if (artifact.text === undefined) {
    return {
      needsModel: false,
      draft: {
        note: `"${artifact.filename}" is ${artifact.contentType}, which this drop path cannot read. Describe the request yourself — the analyst will read the file during the interview.`,
      },
    };
  }
  if (artifact.text.trim() === '') {
    return {
      needsModel: false,
      draft: { note: `"${artifact.filename}" is empty — nothing to draft from.` },
    };
  }
  return { needsModel: true, draft: {} };
}

// Tidy the model's answer. A drafting call that returns nothing usable is
// reported as such rather than passed through as an empty request.
export function cleanDraft(raw: string, artifact: DroppedArtifact): ArtifactDraft {
  const text = raw.trim();
  if (text === '') {
    return { note: `Could not draft a request from "${artifact.filename}" — write it yourself.` };
  }
  return { request: text };
}
