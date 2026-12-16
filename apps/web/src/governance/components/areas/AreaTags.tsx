'use client';

// A change request's functional areas — the one component that shows them,
// used on the intake surface and on the CR detail.
//
// What it shows is the ANALYST'S classification (`metadata.areas`), never the
// owner's create-time guess (`metadata.requestedAreas`) — see
// `apps/api/src/change-requests/core/domain/cr-areas.ts` for why those two are not
// interchangeable. It shows them with `FunctionalAreaChips`, names from the
// repository's code map (`GET /api/functional-areas`), primary first; a
// functional area at any depth shows its name, and its full path
// (`Agents › Harnesses › ACP`) on hover.
//
// Give it `onSave` and it becomes editable, with `FunctionalAreaPicker`: the
// first area is the primary, the rest are touched, and an area the analyst
// chose keeps the analyst's reason. The edit is not cosmetic: the API writes
// it back through the intake activity's output, which is where read scope,
// document selection and the scope verdict read a CR's areas from. It is also
// not retroactive, and the editor says so.
//
// `rollUp` (the CR header, _plans/cr-focus-view-declutter.md 6.3) draws one
// chip per level-1 area instead, its hover listing the chosen areas beneath it
// as paths. Only the row rolls up: the editor still edits the chosen areas.

import {
  type FunctionalArea,
  type RepositoryFunctionalAreas,
  UNMAPPED_AREA,
  type WorkItemFunctionalArea,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useId, useState } from 'react';
import {
  currentIdsOf,
  levelOneOf,
  pathOf,
} from '@/governance/components/functional-areas/areaTree';
import { FunctionalAreaChips } from '@/governance/components/functional-areas/FunctionalAreaChips';
import { FunctionalAreaPicker } from '@/governance/components/functional-areas/FunctionalAreaPicker';
import { Button } from '@/shared/components/ui/button';
import { Label } from '@/shared/components/ui/label';

export interface AreaAssignment {
  readonly area: string;
  readonly role: 'primary' | 'touched';
  readonly reason: string;
  /** On a CR's functional area list (15-functional-domain-gates): new and amend are marked. */
  readonly status?: 'existing' | 'new' | 'amend';
}

// A reason is required by the wire schema (the analyst always writes one).
// An area the operator adds by hand has no analyst reasoning behind it, and
// saying so is more useful than an empty string or an invented rationale.
const OPERATOR_REASON = 'Added by the operator on the change request.';

// `unmapped` is a CR's own value, not a code map's: the analyst files a change
// that lies outside every declared area under it, and the areas route accepts
// it. Against the code map alone it would read as an area that has gone, so
// while the classification carries it, it is an area of the repository here.
const UNMAPPED: FunctionalArea = {
  id: UNMAPPED_AREA,
  name: 'Unmapped',
  purpose: 'Outside every functional area the code map declares',
  features: [],
  // No folder of its own, and never known by another id.
  dirs: [],
  parent: null,
  depth: 0,
  crossCutting: false,
  formerly: [],
};

function withUnmapped(
  repositories: readonly RepositoryFunctionalAreas[],
  repositoryId: string,
): readonly RepositoryFunctionalAreas[] {
  return repositories.map((repository) =>
    repository.repositoryId !== repositoryId ||
    repository.areas.some((area) => area.id === UNMAPPED_AREA)
      ? repository
      : { ...repository, areas: [...repository.areas, UNMAPPED] },
  );
}

interface AreaTagsProps {
  readonly areas: readonly AreaAssignment[];
  /** The CR's repository: its areas are ids in this repository's code map. */
  readonly repositoryId: string;
  /** That repository's code map, from `GET /api/functional-areas` — the names, and the editor's choices. */
  readonly repositories?: readonly RepositoryFunctionalAreas[];
  /** Present when an operator has corrected the analyst's classification. */
  readonly editedBy?: string | null;
  /** Omit to render read-only. */
  readonly onSave?: (next: AreaAssignment[]) => Promise<void>;
  /** What to say when the CR has no classification yet. */
  readonly emptyLabel?: string;
  /** What the editor's picker says while the code map is not there (loading, or it failed). */
  readonly unavailableText?: string;
  /** One chip per level-1 area, the chosen areas beneath it on hover. */
  readonly rollUp?: boolean;
}

const NO_REPOSITORIES: readonly RepositoryFunctionalAreas[] = [];

export function AreaTags({
  areas,
  repositoryId,
  repositories = NO_REPOSITORIES,
  editedBy = null,
  onSave,
  emptyLabel = 'Functional areas: not classified yet',
  unavailableText = 'The code map is not available',
  rollUp = false,
}: AreaTagsProps) {
  const pickerId = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<readonly WorkItemFunctionalArea[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const primary = areas.filter((a) => a.role === 'primary');
  const touched = areas.filter((a) => a.role === 'touched');
  // Primary first, each area once: the chips and the picker key on the id.
  const ordered = [...primary, ...touched].filter(
    (a, index, all) => all.findIndex((other) => other.area === a.area) === index,
  );
  const values: WorkItemFunctionalArea[] = ordered.map((a) => ({
    repositoryId,
    functionalAreaId: a.area,
  }));
  const catalog = areas.some((a) => a.area === UNMAPPED_AREA)
    ? withUnmapped(repositories, repositoryId)
    : repositories;
  const assignmentOf = (id: string) => ordered.find((a) => a.area === id);
  const roleOf = (id: string) => (assignmentOf(id)?.role === 'primary' ? 'Primary' : 'Touched');

  const mapAreas = catalog.find((r) => r.repositoryId === repositoryId)?.areas ?? [];
  const pathText = (id: string) => {
    const path = pathOf(mapAreas, currentIdsOf(mapAreas, id)[0] ?? id);
    return path.length === 0 ? id : path.map((a) => a.name).join(' › ');
  };
  const levels = rollUp
    ? levelOneOf(
        mapAreas,
        values.map((v) => v.functionalAreaId),
      )
    : [];
  const primaryIds = new Set(primary.map((a) => a.area));
  // Primaries are chosen first, so the level-1 areas holding them lead.
  const shown = rollUp
    ? {
        values: levels.map((l) => ({ repositoryId, functionalAreaId: l.id })),
        primaryCount: levels.filter((l) => l.beneath.some((id) => primaryIds.has(id))).length,
        describe: (value: WorkItemFunctionalArea) =>
          levels
            .find((l) => l.id === value.functionalAreaId)
            ?.beneath.map((id) => `${roleOf(id)}: ${pathText(id)}`)
            .join('\n'),
      }
    : {
        values,
        primaryCount: primary.length,
        describe: (value: WorkItemFunctionalArea) => {
          const assignment = assignmentOf(value.functionalAreaId);
          if (assignment === undefined) return;
          const role = roleOf(assignment.area);
          return assignment.reason === '' ? role : `${role} — ${assignment.reason}`;
        },
      };

  const open = () => {
    setDraft(values);
    setError(null);
    setEditing(true);
  };

  // No `finally`: the React Compiler cannot lower one, and a component it
  // skips optimizing is a real cost for a keyword that saves one line here.
  const save = async () => {
    if (onSave === undefined) return;
    setSaving(true);
    setError(null);
    try {
      // A reason the analyst wrote survives a change of role — it still
      // explains why the area is in the list, which is what the reason is
      // for. Only an area the analyst never named gets the operator's.
      await onSave(
        draft.map((value, index) => ({
          area: value.functionalAreaId,
          role: index === 0 ? 'primary' : 'touched',
          reason: assignmentOf(value.functionalAreaId)?.reason ?? OPERATOR_REASON,
        })),
      );
      setSaving(false);
      setEditing(false);
    } catch (error_) {
      setError(errorMessage(error_));
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-1" data-testid="area-tags">
      <div className="flex flex-wrap items-center gap-1.5">
        {areas.length === 0 ? (
          <span className="text-xs text-muted-foreground" data-testid="area-tags-empty">
            {emptyLabel}
          </span>
        ) : (
          <>
            <span className="text-xs text-muted-foreground">Functional areas</span>
            <FunctionalAreaChips
              repositories={catalog}
              areas={shown.values}
              primaryCount={shown.primaryCount}
              describe={shown.describe}
            />
          </>
        )}
        {editedBy !== null && editedBy !== '' && (
          <span className="text-xs text-muted-foreground" data-testid="area-tags-edited">
            edited by {editedBy}
          </span>
        )}
        {onSave !== undefined && !editing && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto p-0 text-xs text-muted-foreground underline"
            onClick={open}
            data-testid="area-tags-edit"
          >
            {areas.length === 0 ? 'Set functional areas' : 'Edit'}
          </Button>
        )}
      </div>

      {editing && (
        <div
          className="mt-1 flex flex-col gap-2 rounded-md border border-border bg-card p-3"
          data-testid="area-tags-editor"
        >
          <p className="text-xs text-muted-foreground">
            The first functional area is the primary — what the change is about; the rest are
            touched. This reaches the steps that have not run yet — it does not re-run the ones that
            have.
          </p>
          {primary.length > 1 && (
            <p className="text-xs text-muted-foreground">
              The analyst marked {primary.length} functional areas primary; saving keeps the first
              one primary and makes the others touched.
            </p>
          )}
          <div className="flex flex-col gap-1">
            <Label htmlFor={pickerId}>Functional areas</Label>
            <FunctionalAreaPicker
              id={pickerId}
              repositories={catalog}
              value={draft}
              onChange={setDraft}
              disabled={saving}
              disabledText={unavailableText}
            />
          </div>
          {draft.length === 0 && (
            <p className="text-xs text-warning" data-testid="area-tags-no-primary">
              Pick at least one functional area — the first is the one the change is really about.
            </p>
          )}
          {error !== null && (
            <p className="text-xs text-destructive" data-testid="area-tags-error">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={saving || draft.length === 0}
              onClick={() => void save()}
              data-testid="area-tags-save"
            >
              {saving ? 'Saving…' : 'Save'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => {
                setEditing(false);
              }}
              data-testid="area-tags-cancel"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
