'use client';
import type {
  FormDescriptor,
  FormValues,
  ProductTree,
  WorkItem,
  WorkItemInput,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { AssistedField } from '@/shared/components/form-assist/AssistedField';
import {
  FormAssistProvider,
  pendingValues,
  useFormAssist,
} from '@/shared/components/form-assist/useFormAssist';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Dialog } from '@/shared/components/ui/dialog';
import { browserFetch, useBrowserApi } from '@/shared/lib/browserApi';
import { ProposalCard } from '@/work-tracking/components/target-chat/ProposalCard';
import { TargetChat } from '@/work-tracking/components/target-chat/TargetChat';
import {
  type TargetChatApi,
  useTargetChat,
} from '@/work-tracking/components/target-chat/useTargetChat';
import { ProductAreaSelect } from './ProductAreaSelect';

interface AreaOption {
  id: string;
  path: string[];
  description: string;
}
interface FileChoice {
  id: string;
  filename: string;
}
const areaOptionsSchema = z.object({
  areas: z.array(z.object({ id: z.uuid(), path: z.array(z.string()), description: z.string() })),
});
const fileChoicesSchema = z.array(z.object({ id: z.uuid(), filename: z.string() }));
function mergedFiles(files: readonly FileChoice[], explicit: readonly string[]): FileChoice[] {
  const available = new Set(files.map((file) => file.id));
  return [
    ...files,
    ...explicit
      .filter((id) => !available.has(id))
      .map((id) => ({ id, filename: 'File explicitly attached in the draft' })),
  ];
}
function retainedFiles(ids: readonly string[], available: readonly FileChoice[]) {
  const valid = new Set(available.map((file) => file.id));
  return ids.filter((id) => valid.has(id));
}
function SuggestedAreaPaths({
  value,
  labels,
}: {
  readonly value: unknown;
  readonly labels: ReadonlyMap<string, string>;
}) {
  if (!Array.isArray(value)) return <p>Invalid suggestion</p>;
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {value.map((id) => (
        <li key={String(id)} className="break-words">
          {labels.get(String(id)) ?? 'Unavailable area'}
        </li>
      ))}
    </ul>
  );
}
const DESCRIPTOR: FormDescriptor = {
  version: 1,
  purpose:
    'Suggest existing product areas for the described work. Read the title, description and areaOptions context. Propose areaIds only, using existing ids, with short reasons in the rationale. Keep one work item even when several areas are relevant. The person confirms every selection.',
  fields: [
    {
      key: 'areaIds',
      label: 'Product areas',
      kind: 'list',
      maxLength: 100,
      hint: 'Existing area ids only; an empty list is Uncategorized.',
    },
  ],
};
export function ProductWorkReview({
  reviewId,
  draft,
  tree,
  selectedIds,
  onSelectionChange,
  onCreate,
  onCreated,
  onBack,
}: {
  readonly reviewId: string;
  readonly draft: WorkItemInput;
  readonly tree: ProductTree;
  readonly selectedIds: string[];
  readonly onSelectionChange: (ids: string[]) => void;
  readonly onCreate: (areaIds: string[], fileIds: string[]) => Promise<WorkItem>;
  readonly onCreated: (item: WorkItem) => void;
  readonly onBack: () => void;
}) {
  const api = useBrowserApi();
  const [options, setOptions] = useState<AreaOption[] | null>(null);
  const [files, setFiles] = useState<FileChoice[]>([]);
  const [keptFiles, setKeptFiles] = useState<string[]>(draft.attachmentIds ?? []);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [filesFor, setFilesFor] = useState('');
  const submitted = useRef<{ areaIds: string[]; fileIds: string[] } | null>(null);
  const [showAsk, setShowAsk] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const available = tree.areas.filter(
    (area) => area.archivedAt === null || selectedIds.includes(area.id),
  );
  const labels = new Map(available.map((area) => [area.id, area.path.join(' / ')]));
  const values: FormValues = {
    productId: tree.product.id,
    title: draft.title,
    description: draft.description,
    areaIds: selectedIds,
    areaOptions: (options ?? []).map((area) => JSON.stringify(area)),
  };
  const apply = (changes: Record<string, unknown>): void => {
    if (!active.current) throw new Error('This draft review is closed.');
    if (submitted.current !== null)
      throw new Error('Creation has started. Retry the original confirmed selection.');
    const pending = pendingValues(chat.proposals, values).get('areaIds');
    if (pending?.changedSince === true)
      throw new Error('The area selection changed. Ask for a new suggestion.');
    const ids = changes['areaIds'];
    if (
      !Array.isArray(ids) ||
      !ids.every((id): id is string => typeof id === 'string' && labels.has(id))
    )
      throw new Error('The suggestion contains an area outside this product.');
    onSelectionChange([...new Set(ids)]);
  };
  const chat: TargetChatApi = useTargetChat({
    type: 'form',
    ref: { customerId: tree.customerId, formId: `product-work:${reviewId}` },
    state: values,
    descriptor: DESCRIPTOR,
    customerId: tree.customerId,
    apply,
  });
  const assist = useFormAssist({ chat, values, apply });
  useEffect(() => {
    let live = true;
    browserFetch<{ data: unknown }>(
      api,
      `/api/product/products/${tree.product.id}/work-area-options?${new URLSearchParams({ customerId: tree.customerId })}`,
    )
      .then((reply) => areaOptionsSchema.parse(reply.data))
      .then(
        (reply) => {
          if (live) setOptions(reply.areas);
        },
        (error: unknown) => {
          if (live)
            setOptionsError(
              errorMessage(error, 'Area suggestions are unavailable. Choose areas manually.'),
            );
        },
      );
    return () => {
      live = false;
    };
  }, [api, tree.customerId, tree.product.id]);
  const selectionKey = JSON.stringify(selectedIds.toSorted((a, b) => a.localeCompare(b)));
  useEffect(() => {
    let live = true;
    const areaIds: unknown = JSON.parse(selectionKey);
    browserFetch<{ data: unknown }>(
      api,
      `/api/product/products/${tree.product.id}/work-item-attachments`,
      { method: 'POST', body: JSON.stringify({ customerId: tree.customerId, areaIds }) },
    )
      .then((reply) => fileChoicesSchema.parse(reply.data))
      .then(
        (reply) => {
          if (!live) return;
          const availableFiles = mergedFiles(reply, draft.attachmentIds ?? []);
          setFilesError(null);
          setFiles(availableFiles);
          setFilesFor(selectionKey);
          setKeptFiles((current) => retainedFiles(current, availableFiles));
        },
        (error: unknown) => {
          if (live) {
            setFiles([]);
            setFilesError(errorMessage(error, 'Attachment choices could not be read.'));
          }
        },
      );
    return () => {
      live = false;
    };
  }, [api, tree.customerId, tree.product.id, selectionKey, draft.attachmentIds]);
  function toggleFile(id: string, checked: boolean) {
    setKeptFiles((current) =>
      checked ? [...new Set([...current, id])] : current.filter((fileId) => fileId !== id),
    );
  }
  async function create() {
    setBusy(true);
    setFailure(null);
    try {
      const confirmed = submitted.current ?? { areaIds: [...selectedIds], fileIds: [...keptFiles] };
      submitted.current = confirmed;
      setLocked(true);
      const item = await onCreate(confirmed.areaIds, confirmed.fileIds);
      if (active.current) onCreated(item);
    } catch (error) {
      if (active.current)
        setFailure(errorMessage(error, 'The work item could not be created. Retry to resume it.'));
    } finally {
      if (active.current) setBusy(false);
    }
  }
  let createLabel = 'Create work item';
  if (locked) createLabel = 'Retry original creation';
  if (busy) createLabel = 'Creating…';
  return (
    <Dialog
      open
      title="Review product areas"
      aria-label="Review product areas"
      size="wide"
      onClose={onBack}
      confirmClose={(close) => {
        if (!busy && !locked) close();
      }}
    >
      <div className="flex h-[75vh] min-h-0 flex-col gap-3" data-product-work-review="">
        <div className="shrink-0">
          <h3 className="font-medium">{draft.title}</h3>
          <p className="text-sm text-muted-foreground">
            Confirm the areas and files before creating work in {tree.product.name}.
          </p>
        </div>
        <div className="grid min-h-0 flex-1 gap-4 md:grid-cols-2">
          <div className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto">
            <FormAssistProvider value={assist}>
              <AssistedField
                name="areaIds"
                label="product areas"
                renderValue={(value) => <SuggestedAreaPaths value={value} labels={labels} />}
              >
                <ProductAreaSelect
                  areas={available}
                  selectedIds={selectedIds}
                  onChange={onSelectionChange}
                  disabled={busy || locked}
                />
              </AssistedField>
            </FormAssistProvider>
            {optionsError === null ? null : <Banner tone="warning">{optionsError}</Banner>}
            <fieldset className="flex flex-col gap-2" disabled={busy || locked}>
              <legend className="text-sm font-medium">Files to include</legend>
              <p className="text-xs text-muted-foreground">
                Only checked files are copied. Area files start unchecked.
              </p>
              {files.map((file) => (
                <Checkbox
                  key={file.id}
                  checked={keptFiles.includes(file.id)}
                  onCheckedChange={(checked) => {
                    toggleFile(file.id, checked);
                  }}
                  label={file.filename}
                />
              ))}
              {files.length === 0 ? (
                <p className="text-sm text-muted-foreground">No files selected.</p>
              ) : null}
            </fieldset>
            {filesError === null ? null : <Banner tone="warning">{filesError}</Banner>}
          </div>
          <div className="flex min-h-0 min-w-0 flex-col gap-2">
            <Button
              variant="outline"
              disabled={options === null || busy || locked || chat.sending || chat.unavailable}
              onClick={() => {
                setShowAsk(true);
                void chat.send(
                  'Suggest existing product areas for this work, with short reasons. Propose areaIds only.',
                );
              }}
            >
              Suggest areas
            </Button>
            {showAsk ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <TargetChat
                  chat={chat}
                  placement="dock"
                  emptyMessage="Ask which existing areas fit this work."
                  labelOf={() => 'Product areas'}
                  renderProposal={(proposal) => (
                    <ProposalCard
                      proposal={proposal}
                      labelOf={() => 'Product areas'}
                      onFocusField={() => {
                        document
                          .querySelector<HTMLElement>('[data-field="areaIds"]')
                          ?.scrollIntoView({ block: 'center' });
                      }}
                    />
                  )}
                />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                Choose areas manually, or ask for suggestions. Suggestions apply only when you
                accept them.
              </p>
            )}
            {chat.unavailable ? (
              <Banner tone="warning">
                {chat.unavailableReason ?? 'Ask is unavailable. Choose areas manually.'}
              </Banner>
            ) : null}
            {chat.error === null ? null : (
              <Banner tone="warning">{chat.error} Choose areas manually.</Banner>
            )}
          </div>
        </div>
        {locked && !busy ? (
          <Banner tone="warning">
            Creation may have started. Retry the original confirmed areas and files to resume
            without creating another work item.
          </Banner>
        ) : null}
        {failure === null ? null : (
          <Banner tone="destructive" role="alert">
            {failure}
          </Banner>
        )}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t pt-3">
          {!locked && assist.pendingFields.length > 0 ? (
            <p className="text-xs text-muted-foreground">Accept or dismiss the area suggestion.</p>
          ) : null}
          <Button variant="outline" disabled={busy || locked} onClick={onBack}>
            Back to draft
          </Button>
          <Button
            disabled={
              busy ||
              (!locked && assist.pendingFields.length > 0) ||
              filesError !== null ||
              filesFor !== selectionKey
            }
            onClick={() => {
              void create();
            }}
          >
            {createLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
