'use client';

// `phase_planner` — the step-by-step plan the developer follows for THIS
// phase. Its contract is a document, not JSON: `phase-plan.md`, produced the
// same way every structured step's document is (`DeliverablePreview`'s own
// `deliverablePreview(record)`). This panel is that document, read — split at
// its `##` headings into rows (rule: no markdown wall), "Open the plan" for
// the whole thing, and a backticked `###` sub-heading becomes a `FileRow`.

import {
  type Heading,
  headings,
  lineWindow,
  sectionRange,
  splitLines,
} from '@rogo/api-schemas/primitives';
import { useEffect, useState } from 'react';

import { useCr } from '@/change-requests/components/CrContext';
import { fetchCrFile } from '@/change-requests/features/changes/api';
import { Brief } from '@/shared/components/ui/brief';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Markdown } from '@/shared/components/ui/markdown';
import { AGENT_VOICE } from '@/shared/lib/status';
import type { PreviewDoc } from '../DeliverablePreview';
import { DocumentDialog } from '../kit/DocumentDialog';
import { FileRow } from '../kit/FileRow';
import { useFileDialog } from '../kit/useFileDialog';
import { Verdict } from '../kit/Verdict';
import type { PanelFileProps } from '../panelFileProps';

interface Section {
  readonly heading: string;
  readonly body: string;
}

interface SubSection {
  readonly heading: string | null;
  readonly filePath: string | null;
  readonly body: string;
}

const FILE_PATH = /^`([^`]+)`$/;
const ORDER_OF_WORK = /order of work|steps/i;

// The text under a heading of `md`: its section (`sectionRange`) less the heading's own line.
function bodyUnder(md: string, heading: Heading): string {
  const range = sectionRange(md, heading);
  return range === null
    ? ''
    : lineWindow(md, range.start + 1, range.end)
        .join('\n')
        .trim();
}

// The plan's `##` sections, each to the next `#` or `##`; the text before the first is not one,
// and neither is an empty `##` (a row with no name).
function splitSections(content: string): Section[] {
  return headings(content, { levels: [2] })
    .filter((heading) => heading.text !== '')
    .map((heading) => ({ heading: heading.text, body: bodyUnder(content, heading) }));
}

// A section's body at its `###` sub-headings; the text before the first (all of it, when there is
// none) is a sub-section with no heading.
function splitSubsections(body: string): SubSection[] {
  const subs = headings(body, { levels: [3] });
  const first = subs[0];
  if (first === undefined) return [{ heading: null, filePath: null, body: body.trim() }];
  const before = splitLines(body).slice(0, first.line - 1);
  return [
    ...(before.length > 0
      ? [{ heading: null, filePath: null, body: before.join('\n').trim() }]
      : []),
    ...subs.map((sub) => ({
      heading: sub.text,
      filePath: FILE_PATH.exec(sub.text)?.[1] ?? null,
      body: bodyUnder(body, sub),
    })),
  ];
}

function SectionBody({
  body,
  onOpenFile,
}: {
  readonly body: string;
  readonly onOpenFile: (path: string) => void;
}) {
  const subs = splitSubsections(body);
  // No `###` sub-headings at all — the whole body is one piece of prose.
  if (subs.length === 1 && subs[0]?.heading === null) {
    return <Markdown source={subs[0].body} />;
  }
  return (
    <div className="flex flex-col gap-2">
      {subs.map((sub, i) => {
        if (sub.filePath !== null) {
          return (
            <FileRow
              // biome-ignore lint/suspicious/noArrayIndexKey: sub-sections are immutable source order, position is their identity
              key={i}
              path={sub.filePath}
              onOpen={() => {
                onOpenFile(sub.filePath ?? '');
              }}
            />
          );
        }
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: sub-sections are immutable source order, position is their identity
          <div key={i}>
            {sub.heading !== null && <h4 className="text-sm font-medium">{sub.heading}</h4>}
            {sub.body !== '' && <Markdown source={sub.body} />}
          </div>
        );
      })}
    </div>
  );
}

export function PhasePlannerPanel({
  phaseNumber,
  total,
  title,
  delivers,
  doc,
  documentPath,
  changes,
  loadDiff,
}: {
  readonly phaseNumber: number;
  readonly total: number;
  readonly title: string;
  readonly delivers: readonly string[] | null;
  readonly doc: PreviewDoc | null;
  // Set when the record names a produced document but `deliverablePreview`
  // (an in-memory projection, populated only on a live submission) did not
  // carry its content — a record from before that projection existed, or one
  // whose contract never populated it. Fetched lazily below so the card still
  // reads the plan instead of rendering nothing (rule 8: what a card shows
  // today, it shows after close).
  readonly documentPath: string | null;
} & Pick<PanelFileProps, 'changes' | 'loadDiff'>) {
  const [planOpen, setPlanOpen] = useState(false);
  const { open, dialog } = useFileDialog(changes, loadDiff);
  const { crId, apiUrl, accessToken } = useCr();
  const [fetchedDoc, setFetchedDoc] = useState<PreviewDoc | null>(null);

  useEffect(() => {
    if (doc !== null || documentPath === null) return;
    let cancelled = false;
    fetchCrFile(apiUrl, accessToken, crId, documentPath)
      .then((content) => {
        if (!cancelled && content !== null) setFetchedDoc({ path: documentPath, content });
      })
      .catch(() => {
        // Best-effort: the card falls back to the verdict line + agent's
        // note, same as when no document exists at all.
      });
    return () => {
      cancelled = true;
    };
  }, [doc, documentPath, apiUrl, accessToken, crId]);

  const effectiveDoc = doc ?? fetchedDoc;
  const sections = effectiveDoc === null ? [] : splitSections(effectiveDoc.content);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // Defaults the order-of-work section open the moment the document is
  // known — whether it arrived with the first render (`deliverablePreview`)
  // or a render later, off the lazy `documentPath` fetch above. Adjusted
  // during render (React's documented pattern for state derived from a prop
  // change) rather than in an effect: a `setState` there would fire one
  // render late and after paint, and cascading a setState synchronously out
  // of an effect body is the exact footgun the lint rule catches.
  const [expandedForPath, setExpandedForPath] = useState<string | null>(null);
  const docPath = effectiveDoc?.path ?? null;
  if (docPath !== null && docPath !== expandedForPath) {
    setExpandedForPath(docPath);
    setExpanded(
      new Set(sections.filter((s) => ORDER_OF_WORK.test(s.heading)).map((s) => s.heading)),
    );
  }

  return (
    <div className="space-y-4 text-sm" data-testid="phase-planner-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Verdict
          tone="muted"
          verdict={`Phase ${String(phaseNumber)} of ${String(total)}`}
          qualifier={`: ${title}`}
        />
        {effectiveDoc !== null && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setPlanOpen(true);
            }}
          >
            Open the plan
          </Button>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        {sections.map((section) => (
          <Disclosure
            key={section.heading}
            summary={section.heading}
            summaryClassName="text-sm font-medium"
            open={expanded.has(section.heading)}
            onToggle={(next) => {
              setExpanded((prev) => {
                const set = new Set(prev);
                if (next) set.add(section.heading);
                else set.delete(section.heading);
                return set;
              });
            }}
          >
            <div className="mt-1 pl-2">
              <SectionBody body={section.body} onOpenFile={open} />
            </div>
          </Disclosure>
        ))}
      </div>

      {delivers !== null && (
        <div className={AGENT_VOICE}>
          <div className="text-xs text-muted-foreground">Delivers</div>
          <Brief items={delivers} />
        </div>
      )}
      {effectiveDoc !== null && planOpen && (
        <DocumentDialog
          open
          onClose={() => {
            setPlanOpen(false);
          }}
          path={effectiveDoc.path}
          content={effectiveDoc.content}
        />
      )}
      {dialog}
    </div>
  );
}
