'use client';

// The pane's properties (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2, "Properties"), label beside value, per kind:
//
//   Status             every kind          StatusPicker (Canceled asks why)
//   Initiative         Epic                WorkItemPicker, "No initiative"
//   Severity           Bug                 SeverityPicker
//   Type               Request             SegmentedControl, "Let intake decide"
//   Category           Tech debt           Select
//   Project(s)         all but Initiative  ProjectPicker, several for an Epic
//   Functional areas   all but Initiative  FunctionalAreaPicker + the model's suggestions
//   Comes after        all but Initiative  ComesAfterChips: the work items it comes after
//                                          (stage 4, 7a), each edited in the order dialog
//   Environment        Bug                 EnvironmentField
//   Found in           Tech debt           Input
//   Reporter           every kind          PersonInput
//
// An Initiative has no projects or areas of its own: it shows its Epics'
// roll-up instead, read only. Each control's message sits under it.

import type {
  AidDraft,
  ChoicesResponse,
  InFlightWorkItemAreas,
  RepositoryFunctionalAreas,
  RequestType,
  SuggestedFunctionalArea,
  TechDebtCategory,
  WorkItemFunctionalArea,
  WorkItemListRow,
} from '@rogo/api-schemas';
import { listOf } from '@rogo/api-schemas/primitives';
import type { ReactNode } from 'react';

import { ComesAfterChips, type ComesAfterItem } from '@/change-requests/components/ComesAfter';
import { ChangedAreas } from '@/governance/components/functional-areas/ChangedAreas';
import { FunctionalAreaChips } from '@/governance/components/functional-areas/FunctionalAreaChips';
import { FunctionalAreaPicker } from '@/governance/components/functional-areas/FunctionalAreaPicker';
import { SuggestedFunctionalAreas } from '@/governance/components/functional-areas/SuggestedFunctionalAreas';
import type { Aid } from '@/models/components/model-aid/useAid';
import { OrgPaths } from '@/organization/components/org/OrgPath';
import { ProjectPicker } from '@/organization/components/org/ProjectPicker';
import { PersonInput } from '@/organization/components/people/PersonInput';
import { AssistedField } from '@/shared/components/form-assist/AssistedField';
import { FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { PropertyList, PropertyRow } from '@/shared/components/ui/property-list';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import { Select } from '@/shared/components/ui/select';
import { EnvironmentField } from '@/work-tracking/components/environments/EnvironmentField';
import { SeverityPicker } from '@/work-tracking/components/work-items/SeverityPicker';
import { StatusPicker } from '@/work-tracking/components/work-items/StatusPicker';
import { StatusStrip } from '@/work-tracking/components/work-items/StatusStrip';
import { WorkItemPicker } from '@/work-tracking/components/work-items/WorkItemPicker';

import type { WorkItemDraft } from './draft';
import { REQUEST_TYPE_OPTIONS, TECH_DEBT_CATEGORIES } from './kindForm';
import { type PaneField, type Rollup, sameArea } from './paneModel';

const MUTED = 'text-[13px] text-muted-foreground';

function toCategory(value: string): TechDebtCategory | '' {
  return TECH_DEBT_CATEGORIES.find((category) => category === value) ?? '';
}

function capitalised(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** A control's message, under it; its id is what the control's `aria-describedby` names. */
export function FieldError({
  id,
  message,
}: {
  readonly id: string;
  readonly message: string | undefined;
}) {
  if (message === undefined) return null;
  return (
    <FieldHint id={id} tone="error" className="mb-1">
      {message}
    </FieldHint>
  );
}

export interface PanePropertiesProps {
  readonly draft: WorkItemDraft;
  readonly patch: (patch: Partial<WorkItemDraft>) => void;
  readonly ids: Readonly<Record<PaneField, string>>;
  readonly errors: ReadonlyMap<string, string>;
  readonly choices: ChoicesResponse;
  // What the functional area picker offers: the chosen projects' repositories.
  readonly catalog: readonly RepositoryFunctionalAreas[];
  // Every repository of the customer, to name the areas an Initiative rolls up.
  readonly repositories: readonly RepositoryFunctionalAreas[];
  // The customer's work items: the duplicate's choices.
  readonly allItems: readonly WorkItemListRow[];
  // The work item's own id, never its own duplicate; null for a new one.
  readonly selfId: string | null;
  readonly me: string;
  readonly onProjects: (projectIds: string[]) => void;
  readonly onOpenItem: (id: string) => void;
  // An Initiative's roll-up from its Epics; null for a new one.
  readonly rollup: Rollup | null;
  readonly suggested: Aid<AidDraft, SuggestedFunctionalArea>;
  readonly areaName: (repositoryId: string, functionalAreaId: string) => string;
  /** Its change requests not closed, by number, which canceling leaves running. */
  readonly stillRunning?: readonly string[] | undefined;
  /** What its change requests changed, per area (stage 3, 5c); null while unread or new. */
  readonly changedAreas?: InFlightWorkItemAreas['changed'] | null | undefined;
  /** What it comes after (stage 4, 7a); absent for a new one and an Initiative. */
  readonly comesAfter?: PaneComesAfter | null | undefined;
}

/** The work items a stored work item comes after, and the order dialog's two ways in. */
export interface PaneComesAfter {
  /** Null when its order could not be read; the row says so. */
  readonly items: readonly ComesAfterItem[] | null;
  /** Its number: "TD-2". */
  readonly subject: string;
  readonly onEdit: (afterWorkItemId: string) => void;
  readonly onAdd: () => void;
  readonly busy: boolean;
}

type ErrorOf = (field: PaneField) => { id: string; message: string | undefined };

// A text control's invalid mark and the message it is described by.
function invalidProps(error: { id: string; message: string | undefined }) {
  return error.message === undefined
    ? {}
    : { 'aria-invalid': true as const, 'aria-describedby': error.id };
}

export function PaneProperties(props: PanePropertiesProps) {
  const { draft, patch, ids, errors } = props;
  const error: ErrorOf = (field) => ({
    // eslint-disable-next-line security/detect-object-injection -- a PaneField, the record's own keys
    id: `${ids[field]}-error`,
    message: errors.get(field),
  });

  return (
    <PropertyList>
      <PropertyRow label="Status" htmlFor={ids.status}>
        <StatusPicker
          id={ids.status}
          kind={draft.kind}
          value={{
            status: draft.status,
            cancelReason: draft.cancelReason,
            duplicateOfId: draft.duplicateOfId,
          }}
          items={props.allItems}
          selfId={props.selfId ?? undefined}
          invalid={errors.has('status')}
          onOpenItem={props.onOpenItem}
          stillRunning={props.stillRunning}
          onChange={(value) => {
            patch(value);
          }}
        />
        <FieldError {...error('status')} />
      </PropertyRow>
      <KindRows {...props} error={error} />
      {draft.kind === 'initiative' ? (
        <InitiativeRollup
          rollup={props.rollup}
          choices={props.choices}
          repositories={props.repositories}
          changedAreas={props.changedAreas}
        />
      ) : (
        <ProjectRows {...props} error={error} />
      )}
      {draft.kind === 'initiative' ? null : <ComesAfterRow comesAfter={props.comesAfter} />}
      <DetailRows {...props} error={error} />
      <PropertyRow label="Reporter" htmlFor={ids.reporter}>
        <PersonInput
          id={ids.reporter}
          value={draft.reporter}
          suggestions={props.me === '' ? [] : [props.me]}
          {...invalidProps(error('reporter'))}
          onChange={(reporter) => {
            patch({ reporter });
          }}
        />
        <FieldError {...error('reporter')} />
      </PropertyRow>
    </PropertyList>
  );
}

// What only one kind has, above the projects: an Epic's Initiative, a Bug's
// severity, a Request's type, Tech debt's category. The last three are Assist's
// to propose into (`paneDescriptor`), so each is an AssistedField: a suggestion
// waits in its place with Accept and Dismiss (CR-13).
function KindRows({
  draft,
  patch,
  ids,
  errors,
  choices,
  error,
}: PanePropertiesProps & { readonly error: ErrorOf }) {
  switch (draft.kind) {
    case 'epic': {
      return (
        <PropertyRow label="Initiative" htmlFor={ids.initiativeId}>
          <WorkItemPicker
            id={ids.initiativeId}
            items={choices.initiatives}
            value={draft.initiativeId}
            noneLabel="No initiative"
            invalid={errors.has('initiativeId')}
            onChange={(initiativeId) => {
              patch({ initiativeId });
            }}
          />
          <FieldError {...error('initiativeId')} />
        </PropertyRow>
      );
    }
    case 'bug': {
      return (
        <PropertyRow label="Severity" htmlFor={ids.severity}>
          <AssistedField name="severity" label="severity">
            <SeverityPicker
              id={ids.severity}
              value={draft.severity}
              onChange={(severity) => {
                patch({ severity });
              }}
            />
          </AssistedField>
        </PropertyRow>
      );
    }
    case 'request': {
      return (
        <PropertyRow label="Type" labelId={`${ids.requestType}-label`}>
          <AssistedField name="requestType" label="type">
            <span className="flex min-h-7.5 items-center">
              <SegmentedControl
                size="sm"
                aria-labelledby={`${ids.requestType}-label`}
                options={REQUEST_TYPE_OPTIONS}
                value={draft.requestType}
                onValueChange={(value: RequestType | '') => {
                  patch({ requestType: value });
                }}
              />
            </span>
          </AssistedField>
        </PropertyRow>
      );
    }
    case 'tech_debt': {
      return (
        <PropertyRow label="Category" htmlFor={ids.category}>
          <AssistedField name="category" label="category">
            <Select
              id={ids.category}
              value={draft.category}
              className="-ml-2 h-7.5 w-auto py-0 text-[13px]"
              onChange={(event) => {
                patch({ category: toCategory(event.target.value) });
              }}
            >
              <option value="">Not set</option>
              {TECH_DEBT_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {capitalised(category)}
                </option>
              ))}
            </Select>
          </AssistedField>
        </PropertyRow>
      );
    }
    case 'initiative': {
      return null;
    }
  }
}

// Below the projects: a Bug's environment, where Tech debt was found.
function DetailRows({
  draft,
  patch,
  ids,
  error,
}: PanePropertiesProps & { readonly error: ErrorOf }) {
  if (draft.kind === 'bug') {
    return (
      <PropertyRow label="Environment" htmlFor={ids.environment}>
        <EnvironmentField
          id={ids.environment}
          value={draft.environment}
          {...invalidProps(error('environment'))}
          onChange={(environment) => {
            patch({ environment });
          }}
        />
        <FieldError {...error('environment')} />
      </PropertyRow>
    );
  }
  if (draft.kind !== 'tech_debt') return null;
  return (
    <PropertyRow label="Found in" htmlFor={ids.foundIn}>
      <Input
        id={ids.foundIn}
        variant="ghost"
        value={draft.foundIn}
        placeholder="A change request, a postmortem, a review"
        {...invalidProps(error('foundIn'))}
        onChange={(event) => {
          patch({ foundIn: event.target.value });
        }}
      />
      <FieldError {...error('foundIn')} />
    </PropertyRow>
  );
}

// Project(s) and Functional areas, with the model's suggestions under the picker.
function ProjectRows({
  draft,
  patch,
  ids,
  errors,
  choices,
  catalog,
  onProjects,
  suggested,
  areaName,
  repositories,
  changedAreas,
  error,
}: PanePropertiesProps & { readonly error: ErrorOf }) {
  const multiple = draft.kind === 'epic';
  const take = (areas: readonly WorkItemFunctionalArea[]) => {
    const fresh = areas.filter(
      (area) => !draft.functionalAreas.some((known) => sameArea(known, area)),
    );
    patch({ functionalAreas: [...draft.functionalAreas, ...fresh] });
  };
  return (
    <>
      <PropertyRow label={multiple ? 'Projects' : 'Project'} htmlFor={ids.projectIds}>
        <ProjectPicker
          id={ids.projectIds}
          products={choices.products}
          value={draft.projectIds}
          multiple={multiple}
          invalid={errors.has('projectIds')}
          onChange={onProjects}
        />
        <FieldError {...error('projectIds')} />
      </PropertyRow>
      <PropertyRow label="Functional areas" htmlFor={ids.functionalAreas}>
        <FunctionalAreaPicker
          id={ids.functionalAreas}
          repositories={catalog}
          value={draft.functionalAreas}
          onChange={(functionalAreas) => {
            patch({ functionalAreas });
          }}
        />
        <SuggestedFunctionalAreas
          state={suggested.state}
          suggestions={suggested.suggestions}
          taken={draft.functionalAreas}
          names={areaName}
          onTake={take}
          onDismiss={suggested.dismiss}
        />
        <FieldError {...error('functionalAreas')} />
      </PropertyRow>
      <ChangedSoFar repositories={repositories} changed={changedAreas} />
    </>
  );
}

// What the work item comes after: chips of work items, each with its note's first words, a
// click edits one, Add adds one; and what that means for its first change requests.
function ComesAfterRow({ comesAfter }: { readonly comesAfter: PaneComesAfter | null | undefined }) {
  if (comesAfter === null || comesAfter === undefined) return null;
  const { items, subject } = comesAfter;
  return (
    <PropertyRow label="Comes after">
      {items === null ? (
        <span className="text-xs text-destructive">
          What it comes after could not be read. Reload to try again.
        </span>
      ) : (
        <>
          <ComesAfterChips
            className="min-h-7.5"
            items={items}
            subject={subject}
            editable
            words={7}
            busy={comesAfter.busy}
            onEdit={comesAfter.onEdit}
            onAdd={comesAfter.onAdd}
          />
          {items.length === 0 ? null : (
            <FieldHint className="mb-1">
              {`Its first change requests wait until all of ${listOf(items.map((item) => item.displayNumber))}’s are done.`}
            </FieldHint>
          )}
        </>
      )}
    </PropertyRow>
  );
}

// Under the areas the person picked, what the change requests changed so far
// (stage 3, 5c). Left out while unread, and for a new work item.
function ChangedSoFar({
  repositories,
  changed,
}: {
  readonly repositories: readonly RepositoryFunctionalAreas[];
  readonly changed: InFlightWorkItemAreas['changed'] | null | undefined;
}) {
  if (changed === null || changed === undefined) return null;
  return (
    <PropertyRow label="Changed so far">
      <ChangedAreas repositories={repositories} changed={changed} className="min-h-7.5" />
    </PropertyRow>
  );
}

// An Initiative's Epics, projects and areas, rolled up from its Epics.
function InitiativeRollup({
  rollup,
  choices,
  repositories,
  changedAreas,
}: {
  readonly rollup: Rollup | null;
  readonly choices: ChoicesResponse;
  readonly repositories: readonly RepositoryFunctionalAreas[];
  readonly changedAreas: InFlightWorkItemAreas['changed'] | null | undefined;
}) {
  let epics: ReactNode = <span className={MUTED}>None yet</span>;
  if (rollup !== null && rollup.total > 0) {
    epics = (
      <>
        <StatusStrip counts={rollup.counts} />
        <span>
          {`${String(rollup.counts.done)} of ${String(rollup.total)} done, ${String(rollup.counts.in_progress)} in progress`}
        </span>
      </>
    );
  }
  const projectIds = rollup?.projectIds ?? [];
  return (
    <>
      <PropertyRow label="Epics">
        <span className="flex min-h-7.5 flex-wrap items-center gap-2 text-[13px]">{epics}</span>
      </PropertyRow>
      <PropertyRow label="Projects">
        {projectIds.length > 0 ? (
          <OrgPaths products={choices.products} projectIds={projectIds} className="text-[13px]" />
        ) : (
          <span className={MUTED}>From its epics</span>
        )}
      </PropertyRow>
      <PropertyRow label="Functional areas">
        <FunctionalAreaChips
          repositories={repositories}
          areas={rollup?.functionalAreas ?? []}
          emptyText="From its epics"
          className="text-[13px]"
        />
      </PropertyRow>
      <ChangedSoFar repositories={repositories} changed={changedAreas} />
    </>
  );
}
