// The body of one requirement — the same three parts wherever a requirement
// opens: the intake card's row, the confirm screen, the review screen's
// section, and the dialog a chip opens. Drawn once so they cannot drift.
//
//   1. the statement — one obligation per entry, through `Facts`
//   2. Today / After — the grounded behaviour claims as a definition list,
//      the citation riding as a muted mono suffix (the confirm screen's
//      `Current:`/`Proposed:` + parentheses and the review screen's
//      grounded/inferred chip both collapse into this)
//   3. the acceptance criteria under their own heading — visible, never a
//      disclosure: they are what "done" means, and the row that holds this
//      body is already the fold

import type { AssessmentRequirement, BehaviorClaim } from '@rogo/api-schemas';
import { Brief } from '@/shared/components/ui/brief';
import { Pill } from '@/shared/components/ui/pill';

// `functional`, `nonfunctional · usability`, `constraint` — the same chip on
// the row's summary line and in the dialog's meta line.
export function RequirementTypePill({
  requirement,
}: {
  readonly requirement: Pick<AssessmentRequirement, 'type' | 'nfrCategory'>;
}) {
  const label =
    requirement.type === 'nonfunctional' && requirement.nfrCategory !== undefined
      ? `${requirement.type} · ${requirement.nfrCategory}`
      : requirement.type;
  return <Pill className="bg-muted text-muted-foreground">{label}</Pill>;
}

function Claim({ claim }: { readonly claim: BehaviorClaim }) {
  return (
    <>
      {claim.description}{' '}
      <span className="font-mono text-muted-foreground" data-testid="claim-citation">
        {claim.citation}
      </span>
    </>
  );
}

export function RequirementBody({ requirement }: { readonly requirement: AssessmentRequirement }) {
  const { statement, currentBehavior, proposedBehavior, acceptanceCriteria } = requirement;
  return (
    <div className="space-y-2" data-testid="requirement-body">
      <Brief items={statement} className="text-sm text-foreground" />

      {(currentBehavior !== undefined || proposedBehavior !== undefined) && (
        <dl
          className="grid grid-cols-[4rem_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs"
          data-testid="requirement-behavior"
        >
          {currentBehavior !== undefined && (
            <>
              <dt className="text-muted-foreground">Today</dt>
              <dd>
                <Claim claim={currentBehavior} />
              </dd>
            </>
          )}
          {proposedBehavior !== undefined && (
            <>
              <dt className="text-muted-foreground">After</dt>
              <dd>
                <Claim claim={proposedBehavior} />
              </dd>
            </>
          )}
        </dl>
      )}

      {acceptanceCriteria.length > 0 && (
        <section className="space-y-1" data-testid="requirement-criteria">
          <h4 className="text-xs font-medium text-muted-foreground">Acceptance criteria</h4>
          <ul className="space-y-0.5">
            {acceptanceCriteria.map((ac) => (
              <li key={ac.id} className="flex flex-wrap items-baseline gap-x-1.5 text-xs">
                <span className="font-mono text-muted-foreground">{ac.id}</span>
                <span className="text-muted-foreground">{ac.shape}</span>
                <span>{ac.criterion}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
