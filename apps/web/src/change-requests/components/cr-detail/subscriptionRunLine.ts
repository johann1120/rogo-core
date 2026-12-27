import { countOf, listOf } from '@rogo/api-schemas/primitives';

import type { SessionSubscriptionLine } from '../../lib/snapshotTypes';

// A run that did not start on its agent's own subscription (subscription-fallback D11):
// "ran on Codex — Claude Code: exhausted"; and a look-only run that changed files in its
// copy of the worktree, on any link (codex-look-only-steps.md): "Codex changed 2 files on a
// look-only step; thrown away". Nothing for a run on the main link that wrote nothing.
export function subscriptionRunLine(line?: SessionSubscriptionLine): string | null {
  if (line === undefined) return null;
  const write = line.lookOnlyWrite === undefined ? null : lookOnlyWriteLine(line);
  if (line.link === 0 && line.passedOver.length === 0) return write;
  const why = line.passedOver.map((p) => `${p.harness}: ${p.why}`).join('; ');
  const ran = why === '' ? `ran on ${line.ranOn}` : `ran on ${line.ranOn} — ${why}`;
  return write === null ? ran : `${ran}; ${write}`;
}

function lookOnlyWriteLine(line: SessionSubscriptionLine): string {
  const write = line.lookOnlyWrite ?? { paths: [], indexMoved: false, headMoved: false };
  const n = write.paths.length;
  const what = [
    ...(n > 0 ? [`changed ${countOf(n, 'file')}`] : []),
    ...(write.indexMoved ? ['staged'] : []),
    ...(write.headMoved ? ['committed or moved a branch'] : []),
  ];
  return `${line.ranOn} ${listOf(what)} on a look-only step; thrown away`;
}
