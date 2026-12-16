'use client';

// The work item pane (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2, "The work item pane", and chunk 3b, "In the pane"): the form beside
// the list where a work item is added, edited, canceled and deleted.
//
// The page keys the pane by the work item it holds, so opening another
// remounts it with a fresh draft. Inside, the editor is keyed once more by
// each new draft: "Create another" starts the next one by remounting it, so
// the model's aids start afresh too, while "Create another" itself stays
// ticked.
//
// - **Save is explicit** (⌘S, or ⌘↵ to create). Leaving with changes — close,
//   Esc, another work item from inside the pane — asks first (Discard
//   changes, or Save). The page's own exits ask through `confirmLeave`, the
//   guard this pane registers, so the page calls `onClose`, `onOpenItem` and
//   `onNew` straight through: the pane has already asked.
// - A newer version of the open work item (a row's status change) comes in
//   as a new `open.item` and goes into the draft (`usePaneDraft`).
// - Saving, its messages and a refused save are `usePaneSave`'s.
// - The model aids and never drives: similar work under the title, suggested
//   functional areas under the picker, each only a suggestion to take.
// - Its change requests (stage 2, chunk 4d) are below the text: linked by
//   hand from "Link a change request", unlinked from a row's ⋯, and Mark done
//   is offered above the properties once every one is closed
//   (`usePaneChangeRequests`). A draft starts from its row (chunk 4f).
// - Its intakes (stage 2, chunk 4f) are rows above them, with Start intake —
//   in the section and under ⋯ —, or Continue intake while one is open, and
//   what is left of a verdict half done (`usePaneIntakes`).
// - What its change requests and the work item come after (stage 4, 7a): on
//   the rows and in the properties, edited in the order dialog, which the
//   Dispatcher's "Order them" link (`act=order`) opens (`usePaneOrder`); the
//   Dispatcher's marks on the rows (`usePaneFindings`).
// - A new work item waits on Assist (CR-13): while a suggestion in its fields
//   is neither accepted nor dismissed, every way to create it — Create, ⌘↵, ⌘S,
//   the leave dialog's Create — refuses, the footer says how many wait, and its
//   note jumps to the topmost one's Accept (`paneWaiting`).

import type {
  AidDraft,
  ChoiceProduct,
  ChoicesResponse,
  FunctionalAreasResponse,
  SimilarWorkSuggestion,
  SuggestedFunctionalArea,
  WorkItem,
  WorkItemInput,
  WorkItemKind,
  WorkItemListRow,
} from '@rogo/api-schemas';
import { mockupProposalSchema } from '@rogo/api-schemas';
import { type ReactNode, type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChangeRequestPicker } from '@/change-requests/components/ChangeRequestPicker';
import type { ChangeRequestsSectionProps } from '@/change-requests/components/ChangeRequestsSection';
import {
  ReworkPlanButton,
  ReworkPlanDialog,
} from '@/change-requests/features/cr-intake/ReworkPlanDialog';
import { useReworkPlan } from '@/change-requests/features/cr-intake/useReworkPlan';
import { resolveArea } from '@/governance/components/functional-areas/areaTree';
import { useAid } from '@/models/components/model-aid/useAid';
import type { Tenant } from '@/organization/components/tenant/tenant';
import { AssistedField } from '@/shared/components/form-assist/AssistedField';
import { type FormAssist, FormAssistProvider } from '@/shared/components/form-assist/useFormAssist';
import { Button } from '@/shared/components/ui/button';
import { ConfirmDialog } from '@/shared/components/ui/confirm-dialog';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { XIcon } from '@/shared/components/ui/icons';
import { useOffers } from '@/shared/hooks/useOffers';
import { isEditableTarget, useShortcuts } from '@/shared/hooks/useShortcuts';
import { type UnsavedGuard, useUnsavedGuard } from '@/shared/hooks/useUnsavedGuard';
import type { BrowserApi } from '@/shared/lib/browserApi';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { WORK_ITEM_KIND } from '@/shared/lib/status';
import { MockupFrame } from '@/work-tracking/components/attachments/MockupFrame';
import {
  fetchSimilarWork,
  fetchSuggestedFunctionalAreas,
} from '@/work-tracking/lib/workItemsClient';
import { DeleteWorkItemDialog } from './DeleteWorkItemDialog';
import { emptyDraft, takesProjects, type WorkItemDraft } from './draft';
import { KIND_FORM } from './kindForm';

import {
  PaneAssist,
  PaneAssistSplit,
  type PaneAssistState,
  useAssistModal,
  usePaneAssist,
} from './PaneAssistPanel';
import { PaneAttachments, usePaneFiles } from './PaneAttachments';
import { NewFooter, StoredFooter } from './PaneFooter';
import { PaneHeader } from './PaneHeader';
import { AreasRemoved, FailureNotice, MarkDoneNotice, StaleNotice } from './PaneNotices';
import { PaneOrderDialog } from './PaneOrderDialog';
import { PaneProperties } from './PaneProperties';
import { PaneRelated } from './PaneRelated';
import { PaneText } from './PaneText';
import { PaneTitle } from './PaneTitle';
import type { OpenPane } from './pageData';
import { repositoryNames } from './paneIntakes';
import {
  aidDraftOf,
  areaCatalog,
  defaultProjectIds,
  epicsOf,
  FORM,
  type ProjectChange,
  paneIds,
  projectChange,
  repositoriesOfProjects,
  rollupOf,
} from './paneModel';
import { jumpToFirstWaiting, waitingFields } from './paneWaiting';
import { usePaneChangedAreas } from './usePaneChangedAreas';
import {
  linkOrderOf,
  type PaneChangeRequests,
  usePaneChangeRequests,
} from './usePaneChangeRequests';
import { usePaneDraft } from './usePaneDraft';
import { usePaneFindings } from './usePaneFindings';
import { type PaneIntakes, usePaneIntakes } from './usePaneIntakes';
import { usePaneOrder } from './usePaneOrder';
import { type PaneSave, type SubmitOptions, usePaneSave } from './usePaneSave';

export interface WorkItemPaneProps {
  readonly onCreate?: (input: WorkItemInput) => Promise<WorkItem>;
  readonly prefill?: Partial<Omit<WorkItemDraft, 'kind'>>;
  readonly open: OpenPane;
  readonly tenant: Tenant;
  // The signed-in user: a new work item's reporter.
  readonly me: string;
  // The customer's products → projects → repositories, and its Initiatives.
  readonly choices: ChoicesResponse;
  // Every repository of the customer, with its functional areas.
  readonly functionalAreas: FunctionalAreasResponse;
  // Every work item of the customer, newest first.
  readonly allItems: readonly WorkItemListRow[];
  // The three ways out. Each is called once the pane has asked about unsaved
  // changes, so the page must not ask again.
  readonly onClose: () => void;
  readonly onOpenItem: (displayNumber: string) => void;
  // "Add epic" on an Initiative.
  readonly onNew: (kind: WorkItemKind, initiativeDisplayNumber?: string) => void;
  // With `createAnother` the pane has already moved on to a fresh draft: keep
  // it mounted. Without, open the created work item.
  readonly onCreated: (item: WorkItem, createAnother: boolean) => void;
  readonly onSaved: (item: WorkItem) => void;
  readonly onDeleted: () => void;
}

// What a "Create another" carries into the next draft.
interface Carry {
  readonly kind: WorkItemKind;
  readonly projectIds: readonly string[];
  readonly initiativeId: string | null;
}

// Projects changed and took these functional areas; Undo restores `prev`.
interface AreaNotice {
  readonly removed: ProjectChange['removed'];
  readonly prev: Pick<WorkItemDraft, 'projectIds' | 'functionalAreas'>;
}

const FLASH_MS = 2600;
// The pane stops suggesting functional areas once the draft names this many.
const SUGGEST_UNTIL = 3;

export function WorkItemPane(props: WorkItemPaneProps) {
  const [round, setRound] = useState<{ readonly n: number; readonly carry: Carry | null }>({
    n: 0,
    carry: null,
  });
  const [createAnother, setCreateAnother] = useState(false);
  const [flash, setFlash] = useState<{ readonly text: string } | null>(null);

  // What just happened ("Saved", "Created B-31") shows for a moment.
  useEffect(() => {
    if (flash === null) return;
    const timer = setTimeout(() => {
      setFlash(null);
    }, FLASH_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [flash]);

  const { open } = props;
  if (open.mode === 'missing') {
    return <MissingPane reference={open.ref} onClose={props.onClose} />;
  }
  return (
    <PaneEditor
      key={round.n}
      {...props}
      open={open}
      carry={round.carry}
      createAnother={createAnother}
      onCreateAnother={setCreateAnother}
      flash={flash?.text ?? null}
      onFlash={(text) => {
        setFlash({ text });
      }}
      onAnother={(carry) => {
        setRound((was) => ({ n: was.n + 1, carry }));
      }}
    />
  );
}

type EditorProps = Omit<WorkItemPaneProps, 'open'> & {
  readonly open: Exclude<OpenPane, { mode: 'missing' }>;
  readonly carry: Carry | null;
  readonly createAnother: boolean;
  readonly onCreateAnother: (checked: boolean) => void;
  readonly flash: string | null;
  readonly onFlash: (text: string) => void;
  readonly onAnother: (carry: Carry) => void;
};

// A new work item's draft: its kind (or the last one's, after "Create
// another"), To Do, the signed-in user as reporter, the latest work item's
// project, and the Initiative "Add epic" named.
function freshDraft(props: EditorProps): WorkItemDraft {
  const { open, carry, tenant, me, choices, allItems } = props;
  const kind = carry?.kind ?? (open.mode === 'new' ? open.kind : open.item.kind);
  const named = open.mode === 'new' ? open.initiativeId : null;
  const initiativeId =
    carry === null
      ? (choices.initiatives.find((initiative) => initiative.displayNumber === named)?.id ?? null)
      : carry.initiativeId;
  const fresh = emptyDraft(kind, {
    clientId: tenant.clientId,
    customerId: tenant.customerId,
    reporter: me,
    projectIds: carry?.projectIds ?? defaultProjectIds(allItems, choices.products),
    initiativeId,
  });
  return carry === null ? { ...fresh, ...props.prefill, kind } : fresh;
}

// The form and Assist: a new work item's full-screen pane splits them behind a divider; an open
// one's pane keeps Assist at a fixed width beside the form.
function PaneBody({
  isNew,
  form,
  ...assist
}: {
  readonly isNew: boolean;
  readonly form: ReactNode;
  readonly state: PaneAssistState;
  readonly draft: WorkItemDraft;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  if (isNew) return <PaneAssistSplit form={form} {...assist} />;
  return (
    <>
      {form}
      <PaneAssist {...assist} />
    </>
  );
}

// Assist's panel (6.3): ⌘J toggles it, Esc closes it before the pane's own Esc, and focus goes back
// to the toggle.
function refocusAssistToggle(): void {
  queueMicrotask(() => {
    document.querySelector<HTMLElement>('button[aria-keyshortcuts="Meta+J Control+J"]')?.focus();
  });
}

function useAssistPanel() {
  const [open, setOpen] = useState(false);
  const refocus = refocusAssistToggle;
  // A step queued behind the close, dropped if the pane goes first.
  const frame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );
  return {
    open,
    // On the pane while Assist is open: the page leaves Esc to the pane then.
    marker: open ? { 'data-assist-open': '' } : {},
    toggle: () => {
      setOpen((was) => !was);
    },
    close: () => {
      setOpen(false);
      refocus();
    },
    // True when it closed Assist, so the pane's Esc does nothing more.
    closeFirst: (): boolean => {
      if (!open) return false;
      setOpen(false);
      refocus();
      return true;
    },
    // Close, let the toggle take its focus back, then run `next` on the next frame: what `next`
    // focuses keeps it.
    closeThen: (next: () => void): void => {
      setOpen(false);
      refocus();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        next();
      });
    },
  };
}

type AssistPanel = ReturnType<typeof useAssistPanel>;

function jumpIn(formRef: RefObject<HTMLDivElement | null>, waiting: readonly string[]): void {
  const root = formRef.current;
  if (root !== null) jumpToFirstWaiting(root, waiting);
}

// The suggestions a new work item waits on — a stored one's saves never wait — and the submit
// every way to create goes through (Create, ⌘↵, ⌘S, the leave dialog's Create), which refuses while
// one waits. A stored item's list is always empty, so its save goes through as it is.
function gateOf(save: PaneSave, assist: FormAssist, kind: WorkItemKind, isNew: boolean) {
  const waiting = isNew ? waitingFields(assist.pendingFields, kind) : [];
  const submitNew = (options?: SubmitOptions): Promise<boolean> =>
    waiting.length > 0 ? Promise.resolve(false) : save.submit(options);
  return { waiting, submitNew };
}

// The footer note's jump to the first waiting suggestion, inside the form's own region. With
// Assist open as the narrow dialog, it closes the dialog first and looks once its focus is back, at
// the suggestions still waiting then.
function useWaitingJump(
  formRef: RefObject<HTMLDivElement | null>,
  waiting: readonly string[],
  panel: AssistPanel,
): () => void {
  const latest = useRef(waiting);
  useEffect(() => {
    latest.current = waiting;
  });
  const modal = useAssistModal(panel.open);
  return () => {
    if (!modal) {
      jumpIn(formRef, latest.current);
      return;
    }
    panel.closeThen(() => {
      jumpIn(formRef, latest.current);
    });
  };
}

// Esc: a picker's open panel is the browser's to close; in a field it steps
// out of the field; anywhere else it closes the pane (asking first).
function onEscape(event: KeyboardEvent, close: () => void): unknown {
  const target = event.target;
  if (target instanceof Element && target.closest('[popover]') !== null) return false;
  if (target instanceof HTMLElement && isEditableTarget(target)) {
    target.blur();
    return undefined;
  }
  close();
  return undefined;
}

// The model's two aids over the draft: only on a new work item, or once its
// title or description changed; both ask again when the description pauses.
function usePaneAids(api: BrowserApi, draft: WorkItemDraft, base: WorkItemDraft, id?: string) {
  const aidDraft = aidDraftOf(draft, id);
  const aidsOn =
    id === undefined || draft.title !== base.title || draft.description !== base.description;
  const similar = useAid<AidDraft, SimilarWorkSuggestion>(
    (asked, signal) => fetchSimilarWork(api, asked, signal),
    aidDraft,
    { enabled: aidsOn, trigger: draft.description },
  );
  const suggested = useAid<AidDraft, SuggestedFunctionalArea>(
    (asked, signal) => fetchSuggestedFunctionalAreas(api, asked, signal),
    aidDraft,
    {
      enabled:
        aidsOn &&
        takesProjects(draft.kind) !== 'none' &&
        draft.projectIds.length > 0 &&
        draft.functionalAreas.length < SUGGEST_UNTIL,
      trigger: draft.description,
    },
  );
  return { aidDraft, similar, suggested };
}

function PaneEditor(props: EditorProps) {
  const { open, choices, functionalAreas, allItems, onClose, onOpenItem, onNew } = props;
  const api = useBrowserApi();
  const ids = paneIds(useId());
  const titleRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState<AreaNotice | null>(null);
  const [deleting, setDeleting] = useState(false);

  const pane = usePaneDraft(open.mode === 'item' ? open.item : null, () => freshDraft(props));
  const { draft, current, dirty } = pane;
  const kind = draft.kind;
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const noun = WORK_ITEM_KIND[kind].label;

  const isNew = current === null;
  const save = usePaneSave({
    ...creationOverride(props.onCreate),
    api,
    pane,
    ids,
    createAnother: props.createAnother,
    onCreated: (created, another) => {
      if (another) {
        props.onFlash(`Created ${created.displayNumber}`);
        props.onAnother({ kind, projectIds: draft.projectIds, initiativeId: draft.initiativeId });
      }
      props.onCreated(created, another);
    },
    onSaved: (saved) => {
      props.onFlash('Saved');
      props.onSaved(saved);
    },
  });
  const assistState = usePaneAssist({ draft, workItemId: current?.id ?? null, patch: pane.patch });
  const { waiting, submitNew } = gateOf(save, assistState.assist, kind, isNew);
  const guard = useUnsavedGuard({
    dirty,
    onSave: () => submitNew({ leaving: true }),
    onDiscard: pane.discard,
  });
  const { aidDraft, similar, suggested } = usePaneAids(api, draft, pane.base, current?.id);
  const files = usePaneFiles(api, draft.customerId, current?.id ?? null, draft, pane.update);
  const assistPanel = useAssistPanel();
  const jump = useWaitingJump(formRef, waiting, assistPanel);
  const fromPage = open.mode === 'item' ? open.changeRequests : undefined;
  const crs = usePaneChangeRequests({
    api,
    current,
    fromPage,
    onChanged: (item, said) => {
      props.onFlash(said);
      props.onSaved(item);
    },
  });
  const intakes = usePaneIntakes({
    api,
    current,
    view: crs.view,
    fromPage,
    confirm: guard.confirm,
    onFlash: props.onFlash,
    waitsOn: waitsOnOf(allItems, current),
  });
  const changedAreas = usePaneChangedAreas({ api, current, view: crs.view });
  // Rework plan, on an Epic with a plan (stage 4, 9b): ⋯, the plan's line, and `act=rework`.
  const rework = useReworkPlan({ api, current, view: crs.view, confirm: guard.confirm });
  // What its change requests and the work item come after (stage 4, 7a), the order dialog and
  // `act=order`; the Dispatcher's marks on its rows (7c).
  const order = usePaneOrder({
    api,
    current,
    view: crs.view,
    fromPage,
    allItems,
    onChanged: (said) => {
      props.onFlash(said);
      crs.reread();
    },
  });
  const marks = usePaneFindings({ api, current, view: crs.view, functionalAreas });

  // A new work item starts at its title.
  useEffect(() => {
    if (isNew) titleRef.current?.focus();
  }, [isNew]);

  const submit = (): void => {
    void submitNew();
  };
  useShortcuts({
    // Swallowed when clean, so the browser's own "Save page" never opens.
    'mod+s': () => {
      if (isNew || dirty) submit();
    },
    'mod+enter': isNew ? submit : undefined,
    'mod+j': assistPanel.toggle,
    // Assist closes first; the pane's own Esc only once it is shut.
    escape: (event) =>
      assistPanel.closeFirst() ||
      onEscape(event, () => {
        guard.confirm(onClose);
      }),
  });

  const repositoriesOf = (projectIds: readonly string[]) =>
    repositoriesOfProjects(choices.products, projectIds);
  const areaName = (repositoryId: string, functionalAreaId: string): string =>
    resolveArea(functionalAreas.repositories, { repositoryId, functionalAreaId }).label;

  const setProjects = (projectIds: string[]): void => {
    const change = projectChange(draft, projectIds, repositoriesOf);
    const prev = { projectIds: draft.projectIds, functionalAreas: draft.functionalAreas };
    setNotice(change.removed.length > 0 ? { removed: change.removed, prev } : null);
    pane.patch(change.patch);
  };

  // Another work item, by id: from the customer's rows, or an aid's suggestion.
  const openById = (id: string): void => {
    const displayNumber =
      allItems.find((row) => row.id === id)?.displayNumber ??
      similar.suggestions.find((s) => s.workItem.id === id)?.workItem.displayNumber;
    if (displayNumber === undefined) return;
    guard.confirm(() => {
      onOpenItem(displayNumber);
    });
  };

  const epics = current?.kind === 'initiative' ? epicsOf(allItems, current.id) : [];
  const { errors } = save;
  const primary = (
    <PanePrimary
      current={current}
      crs={crs}
      intakes={intakes}
      onAddEpic={(initiative) => {
        guard.confirm(() => {
          onNew('epic', initiative);
        });
      }}
    />
  );

  // A new work item's pane fills the screen, and Assist sits beside its form behind a divider.
  const form = (
    <FormAssistProvider value={assistState.assist}>
      <div
        ref={formRef}
        data-slot="pane-form"
        className="flex min-h-0 flex-1 flex-col gap-5.5 overflow-auto px-6 pt-5 pb-10"
      >
        {save.stale === null ? null : (
          <StaleNotice current={save.stale} onReload={save.reload} onKeepMine={save.keepMine} />
        )}
        <FailureNotice message={errors.get(FORM) ?? save.failure} />
        <AssistedField name="title" label="title">
          <PaneTitle
            inputRef={titleRef}
            id={ids.title}
            descriptionId={ids.description}
            value={draft.title}
            // eslint-disable-next-line security/detect-object-injection -- closed literal map
            placeholder={KIND_FORM[kind].example}
            error={errors.get('title')}
            onChange={(title) => {
              pane.patch({ title });
            }}
            similar={similar}
            aidDraft={aidDraft}
            onOpen={openById}
          />
        </AssistedField>
        <PaneMarkDone current={current} crs={crs} />
        <PaneProperties
          draft={draft}
          patch={pane.patch}
          ids={ids}
          errors={errors}
          choices={choices}
          catalog={areaCatalog(
            functionalAreas,
            repositoriesOf(draft.projectIds),
            draft.functionalAreas,
          )}
          repositories={functionalAreas.repositories}
          allItems={allItems}
          selfId={current?.id ?? null}
          me={props.me}
          onProjects={setProjects}
          onOpenItem={openById}
          rollup={current?.kind === 'initiative' ? rollupOf(epics) : null}
          suggested={suggested}
          areaName={areaName}
          stillRunning={crs.stillRunning}
          changedAreas={changedAreas}
          comesAfter={order.properties}
        />
        {notice === null ? null : (
          <AreasRemoved
            removed={notice.removed}
            areaName={(area) => areaName(area.repositoryId, area.functionalAreaId)}
            repositoryName={(area) =>
              resolveArea(functionalAreas.repositories, area).repositoryName ?? area.repositoryId
            }
            onUndo={() => {
              pane.patch(notice.prev);
              setNotice(null);
            }}
          />
        )}
        <PaneText
          draft={draft}
          patch={pane.patch}
          ids={ids}
          errors={errors}
          onAttached={files.attach}
        />
        <AssistedField
          name="mockup"
          label="Mockup"
          renderValue={(value) => {
            const parsed = mockupProposalSchema.safeParse(value);
            return parsed.success ? (
              <MockupFrame html={parsed.data.html} title={parsed.data.title} />
            ) : (
              <p>Invalid mockup proposal.</p>
            );
          }}
        >
          {null}
        </AssistedField>
        <PaneAttachments
          id={ids.attachmentIds}
          customerId={draft.customerId}
          files={files}
          error={errors.get('attachmentIds')}
        />
        <FailureNotice message={crs.failure ?? intakes.failure} />
        {current === null ? null : (
          <PaneRelated
            kind={kind}
            epics={epics}
            changeRequests={{
              ...sectionProps(current, crs, intakes, choices.products),
              ...order.section,
              marks,
              areaName,
              planAction: rework.offered ? (
                <ReworkPlanButton onClick={rework.openDialog} disabled={crs.busy || intakes.busy} />
              ) : undefined,
            }}
            onOpenEpic={(displayNumber) => {
              guard.confirm(() => {
                onOpenItem(displayNumber);
              });
            }}
          />
        )}
      </div>
    </FormAssistProvider>
  );

  return (
    <section
      aria-label={current === null ? `New ${noun}` : `${current.displayNumber} ${current.title}`}
      className="flex h-full min-h-0 flex-col bg-card"
      {...assistPanel.marker}
    >
      <PaneHeader
        kind={kind}
        displayNumber={current?.displayNumber ?? null}
        onKind={(next) => {
          pane.switchKind(next, repositoriesOf);
          setNotice(null);
        }}
        onClose={() => {
          guard.confirm(onClose);
        }}
        onDelete={() => {
          setDeleting(true);
        }}
        intake={intakeInHeader(current, crs, intakes) ? null : intakes.menu}
        rework={rework.menu}
        primary={primary}
        assist={{ open: assistPanel.open, onToggle: assistPanel.toggle }}
        // A new one opens in a dialog, whose × closes it.
        closable={current !== null}
      />

      <div className="flex min-h-0 flex-1">
        <PaneBody
          isNew={current === null}
          form={form}
          state={assistState}
          draft={draft}
          open={assistPanel.open}
          onClose={assistPanel.close}
        />
      </div>

      {current === null ? (
        <NewFooter
          kind={kind}
          createAnother={props.createAnother}
          onCreateAnother={props.onCreateAnother}
          saving={save.saving}
          waiting={waiting.length}
          flash={props.flash}
          onCreate={submit}
          onJump={jump}
          // Discard is the explicit way out of a new one: nothing to ask.
          onDiscard={onClose}
        />
      ) : (
        <StoredFooter
          item={current}
          dirty={dirty}
          saving={save.saving}
          flash={props.flash}
          onSave={submit}
          onDiscard={() => {
            pane.discard();
            save.clear();
            setNotice(null);
          }}
        />
      )}

      <LeaveDialog
        guard={guard}
        noun={noun}
        displayNumber={current?.displayNumber ?? null}
        waiting={waiting.length}
      />

      <PaneLinkPicker current={current} crs={crs} epic={kind === 'epic'} />

      <PaneOrderDialog order={order} current={current} view={crs.view} allItems={allItems} />

      <ReworkPlanDialog {...rework.dialog} />

      {deleting && current !== null ? (
        <DeleteWorkItemDialog
          open
          item={current}
          epics={epics}
          changeRequests={crs.summaries}
          onClose={() => {
            setDeleting(false);
          }}
          onDeleted={() => {
            setDeleting(false);
            props.onDeleted();
          }}
          // Kept instead, for the operator to save.
          onCancelInstead={() => {
            pane.patch({ status: 'canceled', cancelReason: 'wont_do', duplicateOfId: null });
          }}
        />
      ) : null}
    </section>
  );
}

// The Change requests section: the pane's change requests and its intakes.
// With neither yet, and intake free to start, it says what intake does and
// offers Start intake there instead of on a row of its own.
function sectionProps(
  current: WorkItem,
  crs: PaneChangeRequests,
  intakes: PaneIntakes,
  products: readonly ChoiceProduct[],
): ChangeRequestsSectionProps {
  const busy = crs.busy || intakes.busy;
  const base: ChangeRequestsSectionProps = {
    view: crs.view,
    intakes: intakes.rows,
    intakesUnread: intakes.unread,
    onLink: crs.openLink,
    onUnlink: crs.unlink,
    onStart: crs.start,
    // A Start refused for overlapping started work (Phase 5): Start anyway, Allow together.
    onStartAnyway: crs.startAnyway,
    onAllow: crs.allow,
    refused: crs.refused,
    onCancel: crs.cancel,
    busy,
  };
  // Unread change requests may hide one: then Start intake is a row, and the
  // api refuses a start it should not take.
  const none =
    crs.view !== null && crs.view.changeRequests.length === 0 && intakes.rows.length === 0;
  // Start and Continue intake are the pane's main action, in its header: no
  // second copy at the bottom of the section.
  if (!none || intakes.entry?.kind !== 'start') return base;
  const wanted = new Set(current.projectIds);
  const names = new Map(
    products
      .flatMap((product) => product.projects)
      .filter((project) => wanted.has(project.id))
      .flatMap((project) => project.repositories)
      .map((repository) => [repository.id, repository.name]),
  );
  return {
    ...base,
    intakeEntry: null,
    empty: (
      <EmptyState
        className="max-w-none gap-3 px-0 py-1"
        title="No change requests yet."
        description={`Intake reads ${current.displayNumber} and the code of ${repositoryNames([...names.values()])}, asks what it needs, and proposes the change requests. Nothing is created until you approve. Start it with Start intake, top right.`}
      />
    ),
  };
}

// Mark done, offered above the properties once every CR is closed and one
// completed.
function PaneMarkDone({
  current,
  crs,
}: {
  readonly current: WorkItem | null;
  readonly crs: PaneChangeRequests;
}) {
  if (current === null || crs.view?.readyToClose !== true) return null;
  return <MarkDoneNotice displayNumber={current.displayNumber} changeRequests={crs.summaries} />;
}

// "Link a change request": the picker, with what the CR may come after on an Epic.
function PaneLinkPicker({
  current,
  crs,
  epic,
}: {
  readonly current: WorkItem | null;
  readonly crs: PaneChangeRequests;
  readonly epic: boolean;
}) {
  if (!crs.linking || current === null || crs.view === null) return null;
  return (
    <ChangeRequestPicker
      workItem={current}
      doneWhen={crs.view.doneWhen}
      order={epic ? linkOrderOf(crs.view) : null}
      onClose={crs.closeLink}
      onLinked={crs.linked}
    />
  );
}

// Leaving with changes: Discard changes, or Save — for a new one, Discard or
// Create, and Create disabled while Assist suggestions wait. The dialog's own
// close stays.
function LeaveDialog({
  guard,
  noun,
  displayNumber,
  waiting,
}: {
  readonly guard: UnsavedGuard;
  readonly noun: string;
  // Null for a new work item.
  readonly displayNumber: string | null;
  // The Assist suggestions a new work item waits on.
  readonly waiting: number;
}) {
  const lower = noun.toLowerCase();
  const fresh = displayNumber === null;
  const held = fresh && waiting > 0;
  return (
    <ConfirmDialog
      open={guard.pending}
      onClose={guard.cancel}
      title={fresh ? `Create this ${lower} first?` : `Save ${displayNumber} first?`}
      actions={[
        {
          label: fresh ? 'Discard' : 'Discard changes',
          onClick: guard.discard,
          variant: 'outline',
        },
        {
          label: fresh ? `Create ${lower}` : 'Save',
          onClick: guard.save,
          disabled: guard.saving || held,
          autoFocus: !held,
        },
      ]}
    >
      <p>{leaveText(lower, displayNumber, held)}</p>
    </ConfirmDialog>
  );
}

function leaveText(lower: string, displayNumber: string | null, held: boolean): string {
  if (displayNumber !== null) {
    return `${displayNumber} has changes you have not saved. Discard them, or save them before you go.`;
  }
  return held
    ? `This ${lower} has not been created yet, and Assist suggestions are waiting. Accept or dismiss them before you create it, or discard it.`
    : `This ${lower} has not been created yet. Discard it, or create it before you go.`;
}

// `?item=` named nothing this customer has.
function MissingPane({
  reference,
  onClose,
}: {
  readonly reference: string;
  readonly onClose: () => void;
}) {
  useShortcuts({ escape: onClose });
  return (
    <section aria-label="Work item not found" className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex min-h-11.5 flex-none items-center gap-2 border-b py-1.5 pr-2 pl-5">
        <span className="flex-1" />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close"
          title="Close (Esc)"
          className="size-8 text-muted-foreground hover:text-foreground"
          onClick={onClose}
        >
          <XIcon className="size-3.75" />
        </Button>
      </div>
      <EmptyState
        title={`No work item ${reference}`}
        description="It may have been deleted, or it belongs to another customer."
      />
    </section>
  );
}

// The pane's main action, in its header (_plans/ui-consistency-pass.md):
// Mark done once every change request is closed, else Start or Continue
// intake, else Add epic on an Initiative.
function PanePrimary({
  current,
  crs,
  intakes,
  onAddEpic,
}: {
  readonly current: WorkItem | null;
  readonly crs: PaneChangeRequests;
  readonly intakes: PaneIntakes;
  readonly onAddEpic: (initiative: string) => void;
}) {
  const busy = crs.busy || intakes.busy;
  // Mark done shows when the work item offers it (_plans/next-actions.md 7.4) — before its offers
  // are read, when the pane reads it ready to close. It sends the pane's own fenced status change,
  // which hands the page the item as it now stands.
  const api = useBrowserApi();
  const itemRef = useMemo(
    () =>
      current === null ? null : { type: 'work_item', id: `${current.customerId}:${current.id}` },
    [current],
  );
  const itemOffers = useOffers(
    api,
    itemRef,
    `${current?.id ?? ''}:${String(crs.view?.readyToClose ?? '')}:${current?.status ?? ''}`,
  );
  const offersDone =
    itemOffers.offers === null
      ? readyToClose(current, crs)
      : itemOffers.offers.some((offer) => offer.kind === 'mark_done');
  if (offersDone) {
    return (
      <Button type="button" size="sm" disabled={busy} onClick={crs.markDone}>
        Mark done
      </Button>
    );
  }
  const { menu, entry } = intakes;
  if (menu !== null) {
    const starts = entry?.kind === 'start';
    const button = (
      <Button
        type="button"
        size="sm"
        disabled={busy || menu.held !== undefined}
        title={starts ? entry.note : undefined}
        onClick={menu.onSelect}
      >
        {starts ? entry.label : menu.label}
      </Button>
    );
    // A held button says what it waits for, beside it.
    if (menu.held === undefined) return button;
    return (
      <span className="flex items-center gap-2" title={menu.held}>
        <span className="text-xs text-muted-foreground">{menu.held}</span>
        {button}
      </span>
    );
  }
  if (current?.kind !== 'initiative') return null;
  return (
    <Button
      type="button"
      size="sm"
      onClick={() => {
        onAddEpic(current.displayNumber);
      }}
    >
      Add epic
    </Button>
  );
}

// The work items it comes after that are not intaken yet, by number, as the list read them.
function waitsOnOf(rows: readonly WorkItemListRow[], current: WorkItem | null): string[] {
  const row = current === null ? undefined : rows.find((item) => item.id === current.id);
  return (row?.comesAfter ?? [])
    .filter((earlier) => !earlier.intaken)
    .map((earlier) => earlier.displayNumber);
}

function readyToClose(current: WorkItem | null, crs: PaneChangeRequests): boolean {
  return current !== null && crs.view?.readyToClose === true;
}

// Whether the intake action is the pane's main one; when Mark done is, it
// stays under ⋯.
function intakeInHeader(
  current: WorkItem | null,
  crs: PaneChangeRequests,
  intakes: PaneIntakes,
): boolean {
  return !readyToClose(current, crs) && intakes.menu !== null;
}

function creationOverride(onCreate: WorkItemPaneProps['onCreate']) {
  return onCreate === undefined ? {} : { onCreate };
}
