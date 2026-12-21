import { z } from 'zod';

const deliveryFilters = z.object({
  search: z.string().default(''),
  states: z
    .array(z.enum(['yours', 'stuck', 'moving', 'held', 'paused', 'queued', 'done']))
    .default(['yours', 'stuck', 'moving', 'held', 'paused', 'queued']),
  withoutChangeRequests: z.boolean().default(false),
});
// Delivery's list (_plans/delivery-list-and-cr-monitor.md, 2.1): how it is grouped, and which
// sections are folded in each grouping. Done is folded by default in every one.
export const DELIVERY_GROUP_BYS = ['status', 'area', 'work_item', 'project'] as const;
export type DeliveryGroupBy = (typeof DELIVERY_GROUP_BYS)[number];
const foldedSections = z.array(z.string()).default(['done']);
const deliveryList = z.object({
  groupBy: z.enum(DELIVERY_GROUP_BYS).default('status'),
  folded: z
    .object({
      status: foldedSections,
      area: foldedSections,
      work_item: foldedSections,
      project: foldedSections,
    })
    .default({ status: ['done'], area: ['done'], work_item: ['done'], project: ['done'] }),
});
const productTree = z.object({
  search: z.string().default(''),
  show: z.enum(['all', 'needs_you', 'stuck', 'in_flight', 'new']).default('all'),
  showArchived: z.boolean().default(false),
  foldedProjects: z.array(z.string()).default([]),
  foldedAreas: z.array(z.string()).default([]),
  hiddenProjects: z.array(z.string()).default([]),
  foldedSections: z.array(z.string()).default([]),
  openIdeas: z.array(z.string()).default([]),
});
const productSeen = z.record(z.string(), z.iso.datetime());
export const PREFERENCE_KEYS = {
  'delivery.filters': deliveryFilters,
  'delivery.list': deliveryList,
  'product.tree': productTree,
  'product.seen': productSeen,
} as const;
export type PreferenceKey = keyof typeof PREFERENCE_KEYS;
export const preferenceKeySchema = z.enum(
  Object.keys(PREFERENCE_KEYS) as [PreferenceKey, ...PreferenceKey[]],
);
export type PreferenceValue<K extends PreferenceKey = PreferenceKey> = z.infer<
  (typeof PREFERENCE_KEYS)[K]
>;
export interface PersonPreference<K extends PreferenceKey = PreferenceKey> {
  key: K;
  value: PreferenceValue<K>;
  version: number;
  updatedAt: string | null;
}
export const DEFAULT_PREFERENCES = {
  'delivery.filters': deliveryFilters.parse({}),
  'delivery.list': deliveryList.parse({}),
  'product.tree': productTree.parse({}),
  'product.seen': {},
} satisfies { [K in PreferenceKey]: PreferenceValue<K> };

// Settings replace their prior value; seen marks only move forward by instant,
// regardless of whether a timestamp includes fractional seconds.
export function preferenceValueAfter<K extends PreferenceKey>(
  key: K,
  current: PreferenceValue<K>,
  next: PreferenceValue<K>,
): PreferenceValue<K> {
  // eslint-disable-next-line security/detect-object-injection -- key is a closed PreferenceKey.
  const parsed = PREFERENCE_KEYS[key].parse(next) as PreferenceValue<K>;
  if (key !== 'product.seen') return parsed;
  const merged = new Map(Object.entries(PREFERENCE_KEYS['product.seen'].parse(current)));
  for (const [subject, at] of Object.entries(PREFERENCE_KEYS['product.seen'].parse(parsed))) {
    const prior = merged.get(subject);
    if (prior === undefined || Date.parse(at) > Date.parse(prior)) merged.set(subject, at);
  }
  return Object.fromEntries(merged) as PreferenceValue<K>;
}
