'use client';

// The requirement detail dialog — what a `RequirementChip` opens. An
// original requirement is its title as the headline, then the same
// `RequirementBody` the intake card's row shows (statement, Today / After,
// acceptance criteria); a design-derived one is its statement, then the
// decision and rationale that created it. Both end with where the plan (if
// any) assigned it. Nothing here reads a snapshot; the caller
// (`RequirementChip`) already resolved the requirement and its assignment
// via the selectors in `@/lib/requirements`.

import type { RequirementAssignment, RequirementDetail } from '@/change-requests/lib/requirements';
import { Brief } from '@/shared/components/ui/brief';
import { Dialog } from '@/shared/components/ui/dialog';
import { RequirementBody, RequirementTypePill } from './RequirementBody';

function assignmentSentence(assignment: RequirementAssignment): string {
  switch (assignment.kind) {
    case 'satisfied': {
      return `Satisfied by phase ${String(assignment.phaseNumber)}, ${assignment.title}`;
    }
    case 'unassigned': {
      return 'Not assigned to a phase yet';
    }
    case 'no-plan': {
      return 'No plan yet';
    }
  }
}

export function RequirementDialog({
  open,
  onClose,
  detail,
  assignment,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly detail: RequirementDetail;
  readonly assignment: RequirementAssignment;
}) {
  const title = detail.kind === 'assessment' ? detail.requirement.title : detail.requirement.id;
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      <div className="space-y-3">
        {detail.kind === 'assessment' && (
          <>
            <div className="flex flex-wrap items-baseline gap-x-2" data-testid="requirement-meta">
              <span className="font-mono text-xs text-muted-foreground">
                {detail.requirement.id}
              </span>
              <RequirementTypePill requirement={detail.requirement} />
            </div>
            <RequirementBody requirement={detail.requirement} />
          </>
        )}

        {detail.kind === 'derived' && (
          <>
            <Brief items={detail.requirement.statement} lineClassName="text-[15px] font-semibold" />
            <p className="text-xs text-muted-foreground">
              Derived from decision {detail.requirement.fromDecisionId} —{' '}
              {detail.requirement.rationale}
            </p>
          </>
        )}

        <p className="text-xs text-muted-foreground">{assignmentSentence(assignment)}</p>
      </div>
    </Dialog>
  );
}
