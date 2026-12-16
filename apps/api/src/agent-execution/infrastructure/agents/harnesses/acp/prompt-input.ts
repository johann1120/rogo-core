// Admission for the exact text handed to ACP. This counts Unicode code points, as the pinned
// Codex app-server does with Rust `str::chars`; bytes and model tokens are different measures.
import type { LaunchProfile } from './launch-profile.js';

export function countInputCharacters(text: string): number {
  let characters = 0;
  for (let index = 0; index < text.length; index += 1) {
    characters += 1;
    if ((text.codePointAt(index) ?? 0) > 65_535) index += 1;
  }
  return characters;
}

export class PromptInputTooLargeError extends Error {
  override readonly name = 'PromptInputTooLargeError';
  readonly errorClass = 'bad_request' as const;
  constructor(
    readonly harness: string,
    readonly actualCharacters: number,
    readonly maxCharacters: number,
  ) {
    super(
      `${harness} input has ${String(actualCharacters)} Unicode characters; its maximum is ${String(maxCharacters)}. Reduce inline context and read accepted source records through the mounted tools. Required instructions must not be truncated.`,
    );
  }
}

/** Profiles without a declared transport cap acquire no application limit. */
export function assertPromptInput(
  profile: Pick<LaunchProfile, 'id' | 'maxInputCharacters'>,
  text: string,
): void {
  if (profile.maxInputCharacters === undefined) return;
  const actual = countInputCharacters(text);
  if (actual > profile.maxInputCharacters)
    throw new PromptInputTooLargeError(profile.id, actual, profile.maxInputCharacters);
}
