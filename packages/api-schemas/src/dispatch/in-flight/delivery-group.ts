import type { InFlightHistoryItem, InFlightItem } from './view.js';
export type DeliveryGroup = 'needs_you' | 'running' | 'up_next' | 'done';
const GROUPS = {
  yours: 'needs_you',
  stuck: 'needs_you',
  moving: 'running',
  held: 'running',
  paused: 'running',
  queued: 'up_next',
  done: 'done',
} as const;
export function deliveryGroupOf(
  item: Pick<InFlightItem, 'state'> | Pick<InFlightHistoryItem, 'state'>,
): DeliveryGroup {
  return item.state === null ? 'done' : GROUPS[item.state];
}
