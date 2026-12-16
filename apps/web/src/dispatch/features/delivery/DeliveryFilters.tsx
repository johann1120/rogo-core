'use client';
import type { InFlightLiveView, RepositoryFunctionalAreas, WorkItemKind } from '@rogo/api-schemas';
import { useRef, useState } from 'react';
import {
  FILTER_STATES,
  type FilterState,
  type FlightFilters,
  OPEN_STATES,
} from '@/dispatch/lib/flightFilters';
import { areaOptions, kindOptions, projectOptions } from '@/dispatch/lib/inFlightModel';
import { FilterBar } from '@/shared/components/data/FilterBar';
import { FilterMenu } from '@/shared/components/data/FilterMenu';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { SlidersIcon } from '@/shared/components/ui/icons';
import { Popover } from '@/shared/components/ui/popover';
import { IN_FLIGHT_STATE } from '@/shared/lib/status';

export function DeliveryFilters({
  filters,
  view,
  trees,
  withoutChangeRequests,
  onChange,
  onWithout,
  onSubmit,
  onReset,
  count,
}: {
  readonly filters: FlightFilters;
  readonly view: InFlightLiveView;
  readonly trees: readonly RepositoryFunctionalAreas[];
  readonly withoutChangeRequests: boolean;
  readonly onChange: (next: FlightFilters) => void;
  readonly onWithout: (value: boolean) => void;
  readonly onSubmit: () => void;
  readonly onReset: () => void;
  readonly count: number;
}) {
  const [open, setOpen] = useState(false),
    anchor = useRef<HTMLButtonElement>(null);
  const toggle = (state: FilterState, checked: boolean): void => {
    onChange({
      ...filters,
      states: checked ? [...filters.states, state] : filters.states.filter((s) => s !== state),
    });
  };
  return (
    <FilterBar
      query={filters.q}
      onQueryChange={(q) => {
        onChange({ ...filters, q });
      }}
      onSubmitSearch={onSubmit}
      searchLabel="Search Delivery"
      canReset={
        filters.q !== '' ||
        filters.areas.length > 0 ||
        filters.projects.length > 0 ||
        filters.kinds.length > 0 ||
        withoutChangeRequests ||
        filters.states.join(',') !== OPEN_STATES.join(',')
      }
      onReset={onReset}
      count={`${String(count)} items`}
    >
      <Button
        ref={anchor}
        variant="outline"
        size="sm"
        aria-label="Delivery filters"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <SlidersIcon className="size-4" />
        Filters
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchor} width={360}>
        <div className="flex flex-col gap-3 p-3">
          <span className="text-sm font-medium">Show in Delivery</span>
          <div className="grid grid-cols-2 gap-2">
            {/* In Pipeline the list's Done section is the one switch for finished work. */}
            {FILTER_STATES.filter((state) => state !== 'done' || filters.mode !== 'pipeline').map(
              (state) => (
                <Checkbox
                  key={state}
                  checked={filters.states.includes(state)}
                  onCheckedChange={(checked) => {
                    toggle(state, checked);
                  }}
                  label={
                    state === 'yours'
                      ? 'Needs you'
                      : (Object.entries(IN_FLIGHT_STATE).find(([key]) => key === state)?.[1]
                          .label ?? state)
                  }
                />
              ),
            )}
          </div>
          <Checkbox
            checked={withoutChangeRequests}
            onCheckedChange={onWithout}
            label="Work items without change requests"
          />
          <div className="flex flex-wrap gap-2">
            <FilterMenu
              label="Functional area"
              values={filters.areas}
              onChange={(areas) => {
                onChange({ ...filters, areas });
              }}
              options={areaOptions(view, filters, trees).map((option) => ({
                ...option,
                aside: option.count,
              }))}
            />
            <FilterMenu
              label="Project"
              values={filters.projects}
              onChange={(projects) => {
                onChange({ ...filters, projects });
              }}
              options={projectOptions(view, filters).map((option) => ({
                ...option,
                aside: option.count,
              }))}
            />
            <FilterMenu
              label="Type"
              values={filters.kinds}
              onChange={(kinds) => {
                onChange({
                  ...filters,
                  kinds: kinds.filter((kind): kind is WorkItemKind =>
                    kindOptions(view, filters).some((option) => option.value === kind),
                  ),
                });
              }}
              options={kindOptions(view, filters).map((option) => ({
                ...option,
                aside: option.count,
              }))}
            />
          </div>
        </div>
      </Popover>
    </FilterBar>
  );
}
