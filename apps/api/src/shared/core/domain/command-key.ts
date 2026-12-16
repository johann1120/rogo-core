// The key two shell commands are told the same by (_plans/one-citation-reader-and-shared-helpers.md,
// 5.2): their words, one space between, the ends trimmed — `pnpm  run\tlint` and ` pnpm run lint`
// are one command. Whitespace only: quoting, `run` and the package manager are not read here
// (`required-verification-facts.ts` reads those on top of it). The one copy the check fingerprint,
// the required-verification facts, the completion workspace and the verification runner share.

import { collapseWhitespace } from '@rogo/api-schemas/primitives';

export function commandKey(command: string): string {
  return collapseWhitespace(command);
}
