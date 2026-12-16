'use client';

// The Work Items toolbar (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3, "Toolbar"): the search (/; Enter on a number opens it), Status
// with its Open / Closed / All presets, Type, Functional area (each
// repository's tree as far as it is in use; a parent covers its children),
// Project (under its product), Created by (people, then each system that
// filed work items; stage 4, 11), Reset, and "n of m work items". Every menu
// shows its counts, over every work item of the customer.
//
// It owns no state: the view is the page's (its URL), and each change is
// handed back whole through `onViewChange`.

import type {
  ChoiceProduct,
  RepositoryFunctionalAreas,
  WorkItemKind,
  WorkItemListResponse,
  WorkItemListRow,
  WorkItemStatus,
} from '@rogo/api-schemas';

import { FilterBar } from '@/shared/components/data/FilterBar';
import { FilterMenu } from '@/shared/components/data/FilterMenu';
import type { ComboboxOption } from '@/shared/components/ui/combobox';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import { WORK_ITEM_STATUS_ORDER } from '@/shared/lib/status';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';
import { StatusIcon } from '@/work-tracking/components/work-items/StatusIcon';
import { SystemIcon } from '@/work-tracking/components/work-items/SystemMark';

import {
  areaOptions,
  canReset,
  createdByOptions,
  createdBySummary,
  type FilterOption,
  kindOptions,
  kindSummary,
  LIST_KIND_ORDER,
  type ListView,
  optionSummary,
  projectOptions,
  STATUS_PRESETS,
  type StatusPreset,
  statusChipValues,
  statusOptions,
  statusPreset,
  statusSummary,
} from './listModel';

// A preset, or none of them ('custom'): then no segment is checked.
type PresetChoice = StatusPreset | 'custom';

const PRESET_OPTIONS: readonly { value: PresetChoice; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' },
];

function withCount(option: FilterOption, icon?: ComboboxOption['icon']): ComboboxOption {
  return {
    value: option.value,
    label: option.label,
    aside: option.count,
    ...(option.group === undefined ? {} : { group: option.group }),
    ...(option.depth === undefined ? {} : { depth: option.depth }),
    ...(option.description === undefined ? {} : { description: option.description }),
    ...(option.keywords === undefined ? {} : { keywords: option.keywords }),
    ...(icon === undefined ? {} : { icon }),
  };
}

function isStatus(value: string): value is WorkItemStatus {
  return (WORK_ITEM_STATUS_ORDER as readonly string[]).includes(value);
}

function isKind(value: string): value is WorkItemKind {
  return LIST_KIND_ORDER.includes(value as WorkItemKind);
}

export interface WorkItemsToolbarProps {
  readonly view: ListView;
  readonly list: WorkItemListResponse;
  readonly repositories: readonly RepositoryFunctionalAreas[];
  readonly products: readonly ChoiceProduct[];
  /** Every work item of the customer: a parent area's count is taken over them. */
  readonly allItems: readonly WorkItemListRow[];
  readonly onViewChange: (view: ListView) => void;
  readonly onReset: () => void;
  /** Enter in the search, with its text. */
  readonly onSubmitSearch: (query: string) => void;
}

export function WorkItemsToolbar({
  view,
  list,
  repositories,
  products,
  allItems,
  onViewChange,
  onReset,
  onSubmitSearch,
}: WorkItemsToolbarProps) {
  const areas = areaOptions(repositories, list.counts, allItems, view.functionalAreas);
  const projects = projectOptions(products, list.counts);
  const creators = createdByOptions(list, view.createdBy);
  const preset = statusPreset(view.statuses);

  return (
    <FilterBar
      query={view.q}
      onQueryChange={(q) => {
        onViewChange({ ...view, q });
      }}
      onSubmitSearch={onSubmitSearch}
      canReset={canReset(view)}
      onReset={onReset}
      searchLabel="Search work items"
      count={`${String(list.total)} of ${String(list.customerTotal)} work items`}
    >
      <FilterMenu
        label="Status"
        values={statusChipValues(view.statuses)}
        onChange={(values) => {
          onViewChange({ ...view, statuses: values.filter((value) => isStatus(value)) });
        }}
        summary={(values) => statusSummary(values.filter((value) => isStatus(value)))}
        width={250}
        top={
          <SegmentedControl<PresetChoice>
            size="sm"
            aria-label="Status presets"
            options={PRESET_OPTIONS}
            value={preset ?? 'custom'}
            onValueChange={(choice) => {
              if (choice === 'custom') return;
              // eslint-disable-next-line security/detect-object-injection -- closed literal map
              onViewChange({ ...view, statuses: [...STATUS_PRESETS[choice]] });
            }}
          />
        }
        options={statusOptions(list.counts).map((option) =>
          withCount(
            option,
            isStatus(option.value) ? <StatusIcon status={option.value} /> : undefined,
          ),
        )}
      />
      <FilterMenu
        label="Type"
        values={view.kinds}
        onChange={(values) => {
          onViewChange({ ...view, kinds: values.filter((value) => isKind(value)) });
        }}
        summary={kindSummary}
        options={kindOptions(list.counts).map((option) =>
          withCount(
            option,
            isKind(option.value) ? <KindIcon kind={option.value} size={14} /> : undefined,
          ),
        )}
      />
      <FilterMenu
        label="Functional area"
        values={view.functionalAreas}
        onChange={(functionalAreas) => {
          onViewChange({ ...view, functionalAreas });
        }}
        summary={(values) => optionSummary(areas, values, 'functional areas')}
        width={320}
        options={areas.map((option) => withCount(option))}
      />
      <FilterMenu
        label="Project"
        values={view.projectIds}
        onChange={(projectIds) => {
          onViewChange({ ...view, projectIds });
        }}
        summary={(values) => optionSummary(projects, values, 'projects')}
        options={projects.map((option) => withCount(option))}
      />
      <FilterMenu
        label="Created by"
        values={view.createdBy}
        onChange={(createdBy) => {
          onViewChange({ ...view, createdBy });
        }}
        summary={(values) => createdBySummary(creators, values)}
        footer="Systems file work items with their own Auth0 client."
        options={creators.map((option) =>
          withCount(
            option,
            option.group === undefined ? undefined : (
              <SystemIcon className="size-3.25 text-muted-foreground" />
            ),
          ),
        )}
      />
    </FilterBar>
  );
}
