'use client';
import type {
  ChoicesResponse,
  FunctionalAreasResponse,
  ProductTree,
  WorkItem,
  WorkItemInput,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { Tenant } from '@/organization/components/tenant/tenant';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { Label } from '@/shared/components/ui/label';
import { Select } from '@/shared/components/ui/select';
import { confirmLeave } from '@/shared/hooks/useUnsavedGuard';
import { browserFetch, useBrowserApi } from '@/shared/lib/browserApi';
import { WorkItemCreateCanceled } from '@/work-tracking/features/work-items/usePaneSave';
import { WorkItemPane } from '@/work-tracking/features/work-items/WorkItemPane';
import { ProductWorkReview } from './ProductWorkReview';
import { useProductAction } from './useProductAction';

export interface ProductWorkPaneProps {
  readonly tree: ProductTree;
  readonly page: { readonly subject: { readonly productId: string; readonly name: string } };
  readonly tenant: Tenant;
  readonly me: string;
  readonly onClose: () => void;
  readonly onCreated: (item: WorkItem) => void;
}
interface Review {
  id: string;
  draft: WorkItemInput;
  resolve: (item: WorkItem) => void;
  reject: (reason: Error) => void;
}
export function ProductWorkPane({
  page,
  tree,
  tenant,
  me,
  onClose,
  onCreated,
}: ProductWorkPaneProps) {
  const api = useBrowserApi();
  const router = useRouter();
  const [choices, setChoices] = useState<ChoicesResponse | null>(null);
  const [areas, setAreas] = useState<FunctionalAreasResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<'request' | 'bug' | 'epic' | 'tech_debt'>('request');
  const write = useProductAction();
  const [review, setReview] = useState<Review | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const pending = useRef<Review | null>(null);
  const draftKey = useRef('');
  useEffect(
    () => () => {
      pending.current?.reject(new WorkItemCreateCanceled());
    },
    [],
  );
  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const reply = await browserFetch<{ data: ChoicesResponse }>(
          api,
          `/api/work-items/choices?${new URLSearchParams({ customerId: tenant.customerId })}`,
        );
        const productId = page.subject.productId;
        const productChoices = {
          ...reply.data,
          products: reply.data.products.filter((product) => product.id === productId),
        };
        if (productChoices.products.length === 0)
          throw new Error('This product has no available execution target.');
        const ids = repositoryIds(productChoices);
        let areas: FunctionalAreasResponse = { repositories: [], unknownRepositoryIds: [] };
        if (ids.length > 0) {
          const response = await browserFetch<{ data: FunctionalAreasResponse }>(
            api,
            `/api/functional-areas?${new URLSearchParams({ repositoryIds: ids.join(',') })}`,
          );
          areas = response.data;
        }
        if (live) {
          setChoices(productChoices);
          setAreas(areas);
        }
      } catch (error_) {
        if (live) setError(errorMessage(error_, 'The work item form could not be opened.'));
      }
    }
    void load();
    return () => {
      live = false;
    };
  }, [api, tenant.customerId, page.subject.productId]);
  function reviewDraft(draft: WorkItemInput): Promise<WorkItem> {
    if (draft.projectIds.length !== 1)
      return Promise.reject(new Error('Choose one execution project before reviewing areas.'));
    const key = JSON.stringify(draft);
    if (draftKey.current !== key) {
      setSelectedIds([]);
      draftKey.current = key;
    }
    pending.current?.reject(new WorkItemCreateCanceled());
    return new Promise((resolve, reject) => {
      const next = { id: crypto.randomUUID(), draft, resolve, reject };
      pending.current = next;
      setReview(next);
    });
  }
  function back() {
    pending.current?.reject(new WorkItemCreateCanceled());
    pending.current = null;
    setReview(null);
  }
  async function create(areaIds: string[], fileIds: string[]) {
    if (review === null) throw new WorkItemCreateCanceled();
    return write.act<WorkItem>(`/api/product/products/${page.subject.productId}/work-items`, {
      customerId: tenant.customerId,
      projectId: review.draft.projectIds[0],
      draft: {
        ...review.draft,
        attachmentIds: (review.draft.attachmentIds ?? []).filter((id) => fileIds.includes(id)),
      },
      areaIds,
      keepAttachmentIds: fileIds,
    });
  }
  return (
    <>
      <Dialog
        confirmClose={confirmLeave}
        open
        onClose={onClose}
        title={`Create work item in ${page.subject.name}`}
        size="full"
        aria-label="Create product work item"
      >
        {error === null ? null : (
          <Banner tone="destructive" role="alert">
            {error}
          </Banner>
        )}
        {choices === null || areas === null ? (
          <p className="p-6 text-sm text-muted-foreground">Opening the work item form…</p>
        ) : (
          <div data-product-work="" className="-m-4 flex h-[calc(90vh-2.75rem)] min-h-0 flex-col">
            <div className="flex shrink-0 items-center gap-2 px-4 pt-4 pb-3">
              <Label htmlFor="product-work-kind">Work item kind</Label>
              <Select
                id="product-work-kind"
                className="max-w-56"
                value={kind}
                onChange={(event) => {
                  const next = event.target.value as typeof kind;
                  confirmLeave(() => {
                    setKind(next);
                  });
                }}
              >
                <option value="request">Request</option>
                <option value="bug">Bug</option>
                <option value="epic">Epic</option>
                <option value="tech_debt">Tech debt</option>
              </Select>
            </div>
            <div className="min-h-0 flex-1">
              <WorkItemPane
                key={kind}
                open={{ mode: 'new', kind, initiativeId: null }}
                tenant={tenant}
                me={me}
                choices={choices}
                functionalAreas={areas}
                allItems={[]}
                prefill={{
                  projectIds:
                    choices.products[0]?.projects.length === 1
                      ? [choices.products[0].projects[0]?.id ?? '']
                      : [],
                  attachmentIds: [],
                }}
                onCreate={reviewDraft}
                onClose={onClose}
                onOpenItem={(item) => {
                  router.push(`/work-items?item=${encodeURIComponent(item)}`);
                }}
                onNew={(next) => {
                  if (next !== 'initiative') setKind(next);
                }}
                onCreated={(item, another) => {
                  if (another) {
                    draftKey.current = '';
                    setSelectedIds([]);
                  } else onCreated(item);
                }}
                onSaved={onCreated}
                onDeleted={onClose}
              />
            </div>
          </div>
        )}
        {error === null ? null : (
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        )}
      </Dialog>
      {review === null ? null : (
        <ProductWorkReview
          key={review.id}
          reviewId={review.id}
          draft={review.draft}
          tree={tree}
          selectedIds={selectedIds}
          onSelectionChange={setSelectedIds}
          onCreate={create}
          onBack={back}
          onCreated={(item) => {
            review.resolve(item);
            pending.current = null;
            setReview(null);
          }}
        />
      )}
    </>
  );
}

function repositoryIds(choices: ChoicesResponse) {
  return choices.products
    .flatMap((product) =>
      product.projects.flatMap((project) => project.repositories.map((repo) => repo.id)),
    )
    .slice(0, 50);
}
