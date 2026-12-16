// One sentence at "verdict weight": the verdict word/phrase bold and toned,
// the rest of the sentence regular weight, same size, same line. The caller
// composes the full sentence into these two parts — this component does no
// sentence-splitting of its own. The qualifier may be a node (e.g. a link,
// as Preview Deploy's "Deployed at <url>").

import type { ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

export type VerdictTone = 'success' | 'warning' | 'destructive' | 'info' | 'muted';

const TONE_CLASS = new Map<VerdictTone, string>([
  ['success', 'text-success'],
  ['warning', 'text-warning'],
  ['destructive', 'text-destructive'],
  ['info', 'text-info'],
  ['muted', 'text-muted-foreground'],
]);

export function Verdict({
  tone,
  verdict,
  qualifier,
}: {
  readonly tone: VerdictTone;
  readonly verdict: string;
  readonly qualifier?: ReactNode;
}) {
  return (
    <p data-testid="verdict" className="text-[15px]">
      <span className={cn('font-semibold', TONE_CLASS.get(tone))}>{verdict}</span>
      {qualifier !== undefined && <span className="font-normal">{qualifier}</span>}
    </p>
  );
}
