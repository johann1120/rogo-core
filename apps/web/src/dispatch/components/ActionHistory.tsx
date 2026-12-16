'use client';

// A change request's history of `next_to_run` and `unblock_cr` (_plans/dispatcher-keeps-work-moving.md
// 2.7, 3.9, 4.4): what was read or tried, by whom, what came of it, and what happened next — newest
// first, folded under "History (n)". The same list beside a stuck change request's banner and on the
// in-flight page's next-to-run panel, so a person sees what was already tried before acting again.

import { Disclosure } from '@/shared/components/ui/disclosure';
import { Pill } from '@/shared/components/ui/pill';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { actionHistoryOutcomeChip } from '@/shared/lib/status';

export interface ActionHistoryItem {
  readonly at: string;
  readonly by: string;
  readonly mode: 'read' | 'act';
  readonly action: string;
  readonly outcome: string;
  readonly reason: string | null;
  readonly next: 'moved' | 'same' | null;
}

// Who called, as a person reads it.
export function byWords(by: string): string {
  if (by === 'system:dispatcher') return 'the Dispatcher';
  if (by.startsWith('system:')) return 'a System';
  if (by.startsWith('via:')) return 'a person through a model';
  return by;
}

const NEXT_WORDS = { moved: 'then it moved', same: 'the same block came back' } as const;

export function ActionHistory({
  items,
  testId,
}: {
  readonly items: readonly ActionHistoryItem[];
  readonly testId: string;
}) {
  if (items.length === 0) {
    return (
      <p className="text-xs text-muted-foreground" data-testid={testId}>
        Nothing tried yet.
      </p>
    );
  }
  return (
    <Disclosure
      summary={`History (${String(items.length)})`}
      summaryClassName="text-xs text-muted-foreground"
      data-testid={testId}
    >
      <ol className="mt-1 flex flex-col gap-1.5 text-xs">
        {items.map((item, index) => (
          <li
            // Entries carry no id on the CR page's wire; their order is stable newest first.
            key={`${item.at}:${String(index)}`}
            className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
            data-testid={`${testId}-entry`}
          >
            <RelativeTime iso={item.at} className="text-muted-foreground" />
            <span>
              {byWords(item.by)} {item.mode === 'read' ? 'read' : 'sent'}{' '}
              <span className="font-medium">{item.action}</span>
            </span>
            <Pill className={actionHistoryOutcomeChip(item.outcome)}>{item.outcome}</Pill>
            {item.next === null ? null : (
              <span className="text-muted-foreground">{NEXT_WORDS[item.next]}</span>
            )}
            {item.reason === null ? null : (
              <span className="basis-full text-muted-foreground">{item.reason}</span>
            )}
          </li>
        ))}
      </ol>
    </Disclosure>
  );
}
