// What a revise changed (obligation-list-review-and-scoped-revision 3.2, 3.4), so a reader sees the
// revision changed only its part: each `fixes` row of the revise envelope — the part, the failed
// entries it fixes, the reason — and any part changed outside what the failed list let it change,
// marked so, with its reason and the obligations it owes again. The data is `revisedPartsOf`
// (`lib/reviseStamps.ts`).
//
// Two placements, one line per part: `RevisedSection` on a doer's card (solution design, release
// plan, developer), and `RevisedPartLine` under the gate cycles tab's doer stage
// (`GateCycleView.tsx`). A record that is no revise, or was stored before, shows nothing.

import { countOf } from '@rogo/api-schemas/primitives';
import { Pill } from '@/shared/components/ui/pill';
import { REVISE_OUT_OF_BOUNDS_CHIP } from '@/shared/lib/status';
import { failedEntryLabel, type RevisedPart, revisedPartsOf } from '../../lib/reviseStamps';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import { CarriedFromPill, shortRecordId } from './CarriedFromPill';

function Codes({ ids }: { readonly ids: readonly string[] }) {
  return (
    <>
      {ids.map((id, i) => (
        <span key={id}>
          {i > 0 && ', '}
          <code className="break-all font-mono text-foreground" title={id}>
            {failedEntryLabel(id)}
          </code>
        </span>
      ))}
    </>
  );
}

/** One changed part: what it is, what it fixes, why — and, outside the bound, what it re-owes. */
export function RevisedPartLine({ part }: { readonly part: RevisedPart }) {
  const outside = part.outOfBounds !== null;
  return (
    <li
      className="flex flex-col gap-0.5"
      data-testid="revised-part"
      data-part={part.part}
      data-out-of-bounds={outside ? 'true' : 'false'}
    >
      <span className="inline-flex flex-wrap items-baseline gap-1.5">
        <code className="break-all font-mono text-foreground">{part.part}</code>
        {outside && (
          <Pill
            className={REVISE_OUT_OF_BOUNDS_CHIP}
            data-testid="revised-part-outside"
            title="Changed outside what the failed list let this revise change: shown to the reviewer, and the obligations citing it are owed again"
          >
            outside the failed list
          </Pill>
        )}
        {part.entries.length > 0 && (
          <span className="text-muted-foreground" data-testid="revised-part-fixes">
            fixes <Codes ids={part.entries} />
          </span>
        )}
      </span>
      {part.reason !== '' && (
        <span className="text-muted-foreground" data-testid="revised-part-reason">
          {part.reason}
        </span>
      )}
      {part.outOfBounds !== null && part.outOfBounds.reowes.length > 0 && (
        <span className="text-muted-foreground" data-testid="revised-part-reowes">
          owed again: <Codes ids={part.outOfBounds.reowes} />
        </span>
      )}
    </li>
  );
}

/** A revise's changed parts on its doer's card; nothing for any other record. */
export function RevisedSection({ record }: { readonly record: ActivityRecordRow | null }) {
  const revised = revisedPartsOf(record);
  if (revised === null) return null;
  const outside = revised.parts.filter((p) => p.outOfBounds !== null).length;
  return (
    <section
      className="flex flex-col gap-1.5 rounded-md border p-2 text-xs"
      data-testid="revised-section"
    >
      <h4 className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium text-foreground">Revised</span>
        <span className="text-muted-foreground" data-testid="revised-count">
          {countOf(revised.parts.length, 'part')} changed
          {outside > 0 && ` · ${String(outside)} outside the failed list`}
        </span>
        {revised.base !== null && (
          <CarriedFromPill
            from={revised.base}
            label={`on top of ${shortRecordId(revised.base)}`}
            title={`Revised on top of record ${revised.base}; every other part is that record's`}
            testId="revised-base"
          />
        )}
      </h4>
      <ul className="flex flex-col gap-1.5">
        {revised.parts.map((part, i) => (
          <RevisedPartLine key={`${part.part}-${String(i)}`} part={part} />
        ))}
      </ul>
    </section>
  );
}
