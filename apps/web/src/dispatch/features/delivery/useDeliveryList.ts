'use client';
// Delivery's list layout, remembered per person (`delivery.list`, _plans/delivery-list-and-cr-monitor.md
// 2.1–2.3): how the list is grouped, and which sections are folded in each grouping.
import type { DeliveryGroupBy, PreferenceValue } from '@rogo/api-schemas';
import { usePreference } from '@/shared/hooks/usePreference';

type ListLayout = PreferenceValue<'delivery.list'>;

function foldedIn(layout: ListLayout, groupBy: DeliveryGroupBy): readonly string[] {
  switch (groupBy) {
    case 'status': {
      return layout.folded.status;
    }
    case 'area': {
      return layout.folded.area;
    }
    case 'work_item': {
      return layout.folded.work_item;
    }
    case 'project': {
      return layout.folded.project;
    }
  }
}

function withFolded(layout: ListLayout, groupBy: DeliveryGroupBy, keys: string[]): ListLayout {
  switch (groupBy) {
    case 'status': {
      return { ...layout, folded: { ...layout.folded, status: keys } };
    }
    case 'area': {
      return { ...layout, folded: { ...layout.folded, area: keys } };
    }
    case 'work_item': {
      return { ...layout, folded: { ...layout.folded, work_item: keys } };
    }
    case 'project': {
      return { ...layout, folded: { ...layout.folded, project: keys } };
    }
  }
}

export function useDeliveryList() {
  const preference = usePreference('delivery.list');
  const groupBy = preference.value.groupBy;
  const folded: ReadonlySet<string> = new Set(foldedIn(preference.value, groupBy));
  const toggleFold = (key: string): void => {
    preference.setValue((current) => {
      const now = foldedIn(current, current.groupBy);
      const next = now.includes(key) ? now.filter((k) => k !== key) : [...now, key];
      return withFolded(current, current.groupBy, next);
    });
  };
  const chooseGroupBy = (next: DeliveryGroupBy): void => {
    preference.setValue((current) => ({ ...current, groupBy: next }));
  };
  return { groupBy, folded, toggleFold, chooseGroupBy };
}
