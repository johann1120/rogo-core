import type { SystemStatusReport } from '@rogo/api-schemas';
import Link from 'next/link';

import { Disclosure } from '@/shared/components/ui/disclosure';

// The banner itself, as a pure function of the report — no fetching, so it can
// be tested for the thing that matters: that a `down` system says so on screen
// and links to where each failure is fixed.
//
// `SystemStatusBanner` is the server component that gets the report; this is
// what it renders. Split because a component that fetches cannot be rendered in
// a test, and an untested banner is a banner nobody proved says anything.
export function SystemStatusBannerView({ report }: { readonly report: SystemStatusReport }) {
  const failed = report.checks.filter((check) => !check.passed);
  if (failed.length === 0) return null;

  // `down` refuses new work; `degraded` does not. The two read differently on
  // purpose — an operator must not treat a Redis blip as a stopped pipeline.
  const blocked = report.status === 'down';
  const tone = blocked
    ? 'border-destructive/30 bg-destructive/10 text-destructive'
    : 'border-warning/30 bg-warning/10 text-warning';
  const failures = (
    <ul className="flex flex-col gap-1 text-sm">
      {failed.map((check) => (
        <li key={check.id} className="flex flex-wrap items-baseline gap-2">
          <span className="font-medium">{check.title}</span>
          {check.detail !== undefined && <span>— {check.detail}</span>}
          {check.fix !== undefined && (
            <Link href={check.fix.href} className="underline underline-offset-2">
              {check.fix.label}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );

  // The compact summary sits in main's existing top whitespace. Expanded
  // diagnostics form a popover, so a warning cannot push a fitted workspace
  // below the viewport. Blocking failures keep their prominent in-flow card.
  if (!blocked) {
    return (
      <div className="relative h-0 w-full group-has-[[data-fullscreen-workspace]]/shell:h-8">
        <section
          aria-label="System status"
          className="absolute left-6 right-6 top-1 z-20 text-warning"
        >
          <Disclosure
            summary="This system is degraded — work still flows."
            summaryClassName="rounded-md border border-warning/30 bg-warning/10 px-2 text-sm font-medium leading-5"
          >
            <div className="mt-1 max-h-[60vh] overflow-auto rounded-md border border-warning/30 bg-background p-4 shadow-lg">
              {failures}
            </div>
          </Disclosure>
        </section>
      </div>
    );
  }

  return (
    <div className="w-full px-6 pt-6">
      <section
        aria-label="System status"
        className={`flex flex-col gap-2 rounded-md border p-4 ${tone}`}
      >
        <p className="text-sm font-medium">This system cannot start new work.</p>
        {failures}
      </section>
    </div>
  );
}
