// `cost@1` (_plans/cr-retro/run-retrospective-service.md, 3.4): where the tokens, the time and the
// money went, the waste, and a cheaper or faster setup that would have done the same. It reads the
// record only, and runs the audit's numbers and cost checks first, as evidence.

import { NO_CODE } from '../../run-analysis/kinds/kind.js';
import { retrospectiveKind, SHARED_INSTRUCTIONS } from '../payload.js';
import type { RunRetrospectiveType } from './type.js';

export const COST = 'cost@1';

const CATEGORIES = [
  'tokens',
  'time',
  'money',
  'failed_attempt',
  'rejected_submit',
  'failover',
  'rereading',
  'waiting',
  'setup',
] as const;
type Category = (typeof CATEGORIES)[number];

const INSTRUCTIONS = [
  'Find where this run’s tokens, time and money went, by step, model, harness and subscription, and what was waste.',
  'Look at: failed attempts, rejected submits, failovers between subscriptions, the same files read again and again, waits for a slot or a person, and attempts with no price.',
  'Where a cheaper or faster setup would have done the same (a smaller model for a step, a lower effort, a tighter cap, fewer review rounds), say which and what it would have saved, from the record’s numbers.',
  'Cite the record: an attempt, a session, a part. There is no code checkout for this type.',
  SHARED_INSTRUCTIONS,
].join('\n');

export const cost: RunRetrospectiveType<Category> = {
  id: COST,
  title: 'Cost',
  purpose: 'Where the tokens, time and money went, the waste, and a cheaper setup that would do.',
  question:
    'Where did this run’s tokens, time and money go, what was waste, and what would have cost less?',
  categories: CATEGORIES,
  checks: ['run.numbers@1', 'cost.unpriced@1', 'subscriptions.failovers@1', 'submits.rejected@1'],
  kind: retrospectiveKind<Category>({
    id: COST,
    title: 'a cost retrospective',
    instructions: INSTRUCTIONS,
    categories: CATEGORIES,
    code: NO_CODE,
  }),
  runs: { completed: 'auto', failed: 'offered', cancelled: 'offered' },
};
