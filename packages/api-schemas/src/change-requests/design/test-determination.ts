import { z } from 'zod';
import { facts } from '../../shared/common.js';
import { requirementRefSchema } from './solution-design.js';

export const TEST_DECISION_ACTIONS = ['reuse', 'strengthen', 'add', 'non_test'] as const;
export type TestDecisionAction = (typeof TEST_DECISION_ACTIONS)[number];

export const TEST_DECISION_CASE_ID_PATTERN = /^T\d+$/;

const caseBase = {
  id: z
    .string()
    .regex(TEST_DECISION_CASE_ID_PATTERN)
    .describe('This case, numbered in order: T1, T2, …'),
  requirementIds: z
    .array(requirementRefSchema)
    .min(1)
    .max(30)
    .describe(
      'Every requirement id (R-ids and D-ids) this one case shows. One case may serve several.',
    ),
  expected: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe('The observable result that shows the requirements hold, in one sentence.'),
};

const specTarget = {
  spec: z.string().min(1).max(300).describe('The spec file, repo-root-relative.'),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe('The title of the test in that file, exactly as the test carries it.'),
};

export const testDecisionCaseSchema = z.discriminatedUnion('action', [
  z.object({
    ...caseBase,
    action: z
      .literal('reuse')
      .describe('A test that exists at the working base already shows the result. No edit.'),
    ...specTarget,
  }),
  z.object({
    ...caseBase,
    action: z
      .literal('strengthen')
      .describe('A test that exists shows the result once it gains one assertion.'),
    ...specTarget,
    assertion: z
      .string()
      .trim()
      .min(1)
      .max(400)
      .describe('The assertion the existing test lacks, in one sentence.'),
  }),
  z.object({
    ...caseBase,
    action: z
      .literal('add')
      .describe(
        'A new test: only for an uncovered core outcome, a known regression or a credible ' +
          'material failure.',
      ),
    ...specTarget,
    failure: z
      .string()
      .trim()
      .min(1)
      .max(400)
      .describe('The wrong result that would pass without this test, and why it matters.'),
  }),
  z.object({
    ...caseBase,
    action: z.literal('non_test').describe('Shown without a test.'),
    method: z.enum(['analysis', 'inspection', 'demonstration']),
    how: z
      .string()
      .trim()
      .min(1)
      .max(400)
      .describe('The inspection, analysis or demonstration, in one sentence.'),
    reason: z.string().trim().min(1).max(400).describe('Why that suffices without a test.'),
  }),
]);
export type TestDecisionCase = z.infer<typeof testDecisionCaseSchema>;
export type TestDecisionSpecCase = Extract<TestDecisionCase, { spec: string }>;

export const submitTestDeterminationSchema = z.object({
  summary: facts({
    describe:
      'The decision in facts, one per entry: what existing tests already show, what is ' +
      'strengthened, what is added and why. Never a paragraph joined with semicolons.',
  }),
  cases: z
    .array(testDecisionCaseSchema)
    .max(200)
    .default([])
    .describe(
      'One case per observable result, each naming every requirement id it shows. Every ' +
        'required id is named by at least one case. A compact list: no case per permutation, ' +
        'no test for a helper existing.',
    ),
});
export type SubmitTestDeterminationInput = z.infer<typeof submitTestDeterminationSchema>;
