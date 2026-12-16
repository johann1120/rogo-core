// The name Claude Code gives a project's folder under `<CLAUDE_CONFIG_DIR>/projects/`
// (`transcript-files.ts`). On its own, with no imports, so the prod copy's transcript step
// (`scripts/prod-copy/transcripts.mjs`) runs it with plain node, no env and no logger.

const MAX_SLUG = 200;

// The SDK's 32-bit string hash (Java's `hashCode`).
function hashOf(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    // The SDK wraps to 32 bits on every step (`| 0`), which `Math.trunc` does not.
    // eslint-disable-next-line unicorn/prefer-code-point, unicorn/prefer-math-trunc -- the SDK's own hash
    hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  }
  return hash;
}

// Not `primitives`' `slug`, on purpose (_plans/one-citation-reader-and-shared-helpers.md, 6.6):
// this mirrors how Claude Code names a project's folder under `~/.claude/projects/` — case kept,
// one `-` per character (no runs collapsed, no edges dropped), past MAX_SLUG cut and suffixed with
// the SDK's hash — and must match the SDK byte for byte, or the transcript is not found.
export function claudeProjectSlug(dir: string): string {
  const slug = dir.replaceAll(/[^a-zA-Z0-9]/g, '-');
  if (slug.length <= MAX_SLUG) return slug;
  return `${slug.slice(0, MAX_SLUG)}-${Math.abs(hashOf(dir)).toString(36)}`;
}
