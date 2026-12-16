// The shared Ask kind list; each kind's behavior is registered by its owning domain.
export const ASK_KINDS = [
  'ask',
  'cr',
  'intake',
  'work_item',
  'product',
  'project',
  'feature',
  'area',
  'idea',
] as const;
export type AskKind = (typeof ASK_KINDS)[number];
