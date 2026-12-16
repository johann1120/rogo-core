// A mermaid block from the redline (req §19), drawn.
//
// It draws through the high-level design's `MermaidView`
// (_plans/high-level-design/plan.md, 7.5): themed from the app's tokens,
// Mermaid loaded only once a diagram renders, the source shown instead when
// Mermaid cannot draw it, and under a "Source" disclosure when it can.
//
// Diagram changes are never word-diffed — spans through a graph declaration
// are noise — so a changed diagram shows whole, behind the same banner the
// code blocks use, with the previous source under a disclosure.

import { MermaidView } from '@/change-requests/components/high-level-design/MermaidView';

import { ChangedBanner, PreviousText } from './RedlineChrome';
import type { MermaidRedlineBlock } from './reviewTypes';

export function MermaidBlock({ block }: { readonly block: MermaidRedlineBlock }) {
  return (
    <figure className="flex flex-col gap-2">
      {block.changed && <ChangedBanner label="Diagram changed" />}
      <figcaption className="text-xs text-muted-foreground">Diagram (mermaid)</figcaption>
      <MermaidView source={block.text} />
      {block.changed && block.prevText !== null && (
        <PreviousText label="Previous diagram" text={block.prevText} />
      )}
    </figure>
  );
}
