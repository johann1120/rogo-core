import type { JudgementSaveOptions } from '../ports/DispatchStore.port.js';

export function validateJudgementSave(options: JudgementSaveOptions): void {
  if (
    options.attempts !== undefined &&
    (!Number.isSafeInteger(options.attempts) || options.attempts < 1)
  )
    throw new RangeError('Invalid judgement attempt count');
  if (options.now !== undefined && !Number.isFinite(options.now.getTime()))
    throw new RangeError('Invalid judgement time');
}
