import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { requirementsBrief } from './requirements-brief.js';

// Content and attribution both belong to the immutable identity. The same bytes produced by
// another record remain attributable to that record, while a retry creates no new revision.
// An explicit mutation intent distinguishes a new return to earlier bytes from an old retry;
// omitting it preserves the original identity used by legacy writes and backfills.
export function documentRevisionIdentity(
  crId: string,
  recordId: string | null,
  path: string,
  content: string,
  writeIntentId?: string | null,
): { id: string; contentHash: string } {
  const contentHash = sha256(content);
  return {
    contentHash,
    id: sha256(
      [crId, path, contentHash, recordId ?? '', ...(writeIntentId == null ? [] : [writeIntentId])]
        .map((part) => `${String(Buffer.byteLength(part, 'utf8'))}:${part}`)
        .join(''),
    ),
  };
}

// Only this rendered document carries generated context. Its semantic hash keeps derived
// parallel/carried sections from changing the authoritative brief's identity.
export function documentSourceHash(path: string, content: string): string {
  return sha256(path.endsWith('/requirements.md') ? requirementsBrief(content) : content);
}
