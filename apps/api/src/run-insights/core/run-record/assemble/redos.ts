// Part `redos`: the `redo_requests`, and a bundle of every redo head kept under
// `refs/rogo/redo/cr-<n>/*` — the branch as it was before each redo reset it.

import type { Gap } from '../domain/manifest.js';
import { blobPart, jsonPart } from '../domain/part.js';
import type { RunCodeArchive } from '../ports/RunCodeArchive.port.js';
import type { ChangeRequestSource } from '../ports/RunSources.port.js';
import {
  type Assembled,
  type AssembledPart,
  type CrAssembler,
  type CrInput,
  NOTHING,
  thrownGap,
} from './assembler.js';

export const REDOS_KIND = 'redos';
export const REDO_BUNDLE_KIND = 'redo_bundle';

export function redosAssembler(
  source: Pick<ChangeRequestSource, 'redoRequests'>,
  archive: RunCodeArchive,
): CrAssembler {
  return {
    kind: REDOS_KIND,
    async assemble({ changeRequestId, cr }: CrInput): Promise<Assembled> {
      if (cr === null) return NOTHING;
      const requests = await source.redoRequests(changeRequestId);
      const parts: AssembledPart[] = [];
      const gaps: Gap[] = [];
      let heads: { ref: string; sha: string }[] = [];
      try {
        heads = await archive.redoHeads(cr.repositoryId, cr.crNumber);
      } catch (error) {
        gaps.push(thrownGap(REDOS_KIND, REDO_BUNDLE_KIND, 'heads_unread', error));
      }
      for (const head of heads) {
        const role = `redo-bundles/${head.ref.split('/').at(-1) ?? head.sha}`;
        try {
          const bundle = await archive.bundle(cr.repositoryId, {
            from: cr.baseSha,
            to: head.sha,
            exclude: [cr.targetBranch],
          });
          if (bundle !== 'empty') parts.push({ role, part: blobPart(REDO_BUNDLE_KIND, bundle) });
        } catch (error) {
          gaps.push(thrownGap(role, REDO_BUNDLE_KIND, 'unbundled', error));
        }
      }
      parts.push({ role: REDOS_KIND, part: jsonPart(REDOS_KIND, { requests, heads }) });
      return { parts, gaps, redoHeads: heads };
    },
  };
}
