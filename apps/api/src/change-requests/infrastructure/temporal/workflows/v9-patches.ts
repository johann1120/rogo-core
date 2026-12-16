import { deprecatePatch } from '@temporalio/workflow';

// v8 stays on its frozen runtime. v9 always takes the current behavior, while
// retaining every shipped identity for Temporal's patch-retirement protocol.
export const V8_PATCH_IDS = [
  'redo-prepares',
  'redo-clears-current-phase',
  'dispatch-stop-point',
  'gate-override',
  'preview-slot-wait',
  'closer-override',
  'stepped-in',
  'step-asks-person',
  'gate-no-verdict',
  'verify-before-review',
  'interrupted-gate-reentry',
  'design-panel',
] as const;

export function retireV8Patches(): void {
  for (const id of V8_PATCH_IDS) deprecatePatch(id);
}

export function v9Patch(_id: string): true {
  return true;
}
