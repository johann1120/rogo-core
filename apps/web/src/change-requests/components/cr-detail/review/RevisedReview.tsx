'use client';

import type { ReactNode } from 'react';

import { Pill } from '@/shared/components/ui/pill';
import { levelChip } from '@/shared/lib/status';

import type { ActivityRecordRow } from '../../../lib/snapshotTypes';
import { Verdict } from '../kit/Verdict';
import { ValidationTimeline } from '../ValidationTimeline';
import { levelWords } from './reviewFlowModel';
import { levelOf } from './reviewLevel';

export function RevisedReview({
  record,
  flow,
  fixed,
  testId,
}: {
  readonly record: ActivityRecordRow;
  readonly flow: ReactNode;
  readonly fixed?: ReactNode;
  readonly testId: string;
}) {
  const level = levelOf(record);
  return (
    <div className="space-y-4 text-sm" data-testid={testId}>
      <Verdict
        tone="info"
        verdict={`Corrected the ${levelWords(record.reviewTurn).work}`}
        qualifier=": this review approved nothing. A different reviewer checks its revision next."
      />
      {level !== null && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Pill className={levelChip(level)}>{level}</Pill>
        </p>
      )}
      {fixed}
      {flow}
      <ValidationTimeline record={record} />
    </div>
  );
}
