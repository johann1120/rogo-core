'use client';

import type { LinkedWorkItem, ProposalVersionView } from '@rogo/api-schemas';
import Link from 'next/link';

import { WorkItemRef } from '@/work-tracking/components/work-items/WorkItemRef';

import { type IntakeOriginRead, intakeWorkItemRef } from '../IntakeOrigin';

interface Requirement {
  readonly id: string;
  readonly title: string;
  readonly statement: readonly string[];
}

export interface CrBrief {
  readonly understood: readonly string[];
  readonly requirements: readonly Requirement[];
  readonly scopeIn: readonly string[];
  readonly scopeOut: readonly string[];
}

export function briefOf(proposal: ProposalVersionView | null, key: string | null): CrBrief {
  const p = proposal?.proposal;
  const entry = key === null ? undefined : p?.changeRequests?.find((c) => c.key === key);
  return {
    understood: p?.understood ?? [],
    requirements: (entry?.requirements ?? []).map((r) => ({
      id: r.id,
      title: r.title,
      statement: r.statement,
    })),
    scopeIn: entry?.scope?.in ?? [],
    scopeOut: entry?.scope?.out ?? [],
  };
}

function List({ items, testId }: { readonly items: readonly string[]; readonly testId: string }) {
  return (
    <ul className="flex list-disc flex-col gap-1 pl-5 text-sm" data-testid={testId}>
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

function Heading({ children }: { readonly children: string }) {
  return <h4 className="text-xs font-medium text-muted-foreground">{children}</h4>;
}

export function CrAbout({
  origin,
  originKey,
  workItem,
}: {
  readonly origin: IntakeOriginRead | null;
  readonly originKey: string | null;
  readonly workItem: LinkedWorkItem | null;
}) {
  const intake = origin?.intake;
  const brief = briefOf(origin?.proposal ?? null, originKey);
  const said =
    brief.understood.length > 0 ||
    brief.requirements.length > 0 ||
    brief.scopeIn.length > 0 ||
    brief.scopeOut.length > 0;
  return (
    <section
      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
      data-testid="overview-about"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">What this change is</h3>
        {workItem === null && intake === undefined ? null : (
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            from
            {workItem === null ? (
              <span className="font-mono">{intake?.workItemRef}</span>
            ) : (
              <WorkItemRef item={workItem} className="text-foreground" />
            )}
            {intake === undefined ? null : (
              <Link
                href={`/work-items/${encodeURIComponent(intakeWorkItemRef(intake, workItem))}/intake/${String(intake.number)}`}
                className="shrink-0 text-info hover:underline"
              >
                intake {intake.number}
              </Link>
            )}
          </span>
        )}
      </header>
      {said ? (
        <>
          {brief.understood.length > 0 && (
            <div className="flex flex-col gap-1">
              <Heading>What was asked</Heading>
              <List items={brief.understood} testId="overview-about-understood" />
            </div>
          )}
          {brief.requirements.length > 0 && (
            <div className="flex flex-col gap-1">
              <Heading>What this change request delivers</Heading>
              <ul className="flex flex-col gap-2 text-sm" data-testid="overview-about-requirements">
                {brief.requirements.map((r) => (
                  <li key={r.id}>
                    <span className="font-medium">{r.title}</span>
                    {r.statement.length > 0 && (
                      <span className="text-muted-foreground"> — {r.statement.join(' ')}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(brief.scopeIn.length > 0 || brief.scopeOut.length > 0) && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {brief.scopeIn.length > 0 && (
                <div className="flex flex-col gap-1">
                  <Heading>In scope</Heading>
                  <List items={brief.scopeIn} testId="overview-about-in" />
                </div>
              )}
              {brief.scopeOut.length > 0 && (
                <div className="flex flex-col gap-1">
                  <Heading>Out of scope</Heading>
                  <List items={brief.scopeOut} testId="overview-about-out" />
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="overview-about-none">
          {intake === undefined
            ? 'No intake made this change request, so there is no description of it here.'
            : 'The intake has no description of this change request.'}
        </p>
      )}
    </section>
  );
}
