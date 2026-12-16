'use client';

// A produced document (design.md, a phase plan, a review write-up) — never
// opened inline on a card (rule 3: no markdown wall), always this dialog. A
// short document is just prose; past three `##` sections it also gets a left
// rail of anchors, because scrolling to find "Tests" in a 400-line document
// is a worse experience than clicking its name.

import { headings as headingsIn } from '@rogo/api-schemas/primitives';
import { useRef } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { Markdown } from '@/shared/components/ui/markdown';

// `##` renders as an `<h3>` — `Markdown`'s heading level maps `#` → h2, so
// `##` → h3 (`components/ui/markdown.tsx`'s `Tag = h${level + 1}`).
const HEADING_SELECTOR = 'h3';

// Read straight off the source rather than the rendered DOM: a pure function
// of `content`, so the rail updates the instant a different document opens —
// no effect, no re-render race between "the new content painted" and "we
// re-scanned for headings". The same `headings()` `Markdown` renders by, so a
// `##` inside a fenced block is no anchor here either.
function headingsOf(content: string): string[] {
  return headingsIn(content, { levels: [2] })
    .map((heading) => heading.text)
    .filter((text) => text !== '');
}

export function DocumentDialog({
  open,
  onClose,
  path,
  content,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly path: string;
  readonly content: string;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const headings = headingsOf(content);

  const scrollToHeading = (text: string) => {
    const container = bodyRef.current;
    if (container === null) return;
    const target = [...container.querySelectorAll(HEADING_SELECTOR)].find(
      (el) => el.textContent === text,
    );
    target?.scrollIntoView({ block: 'start' });
  };

  return (
    <Dialog size="wide" open={open} onClose={onClose} title={path}>
      <div className="flex gap-4">
        {headings.length > 3 && (
          <nav
            className="flex w-40 shrink-0 flex-col gap-0.5 border-r pr-3"
            data-testid="document-dialog-rail"
          >
            {headings.map((heading) => (
              <Button
                key={heading}
                variant="ghost"
                size="sm"
                className="h-auto w-full justify-start p-1 text-left text-xs font-normal text-muted-foreground"
                onClick={() => {
                  scrollToHeading(heading);
                }}
              >
                {heading}
              </Button>
            ))}
          </nav>
        )}
        <div ref={bodyRef} className="min-w-0 flex-1">
          <Markdown source={content} />
        </div>
      </div>
    </Dialog>
  );
}
