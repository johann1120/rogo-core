import { freeSpecPaths, nullCaseTitle } from '../detailed-design/null-payload.js';
import type { TestDeterminationGateContext } from './gate.js';
import type { SubmitTestDeterminationInput, TestDecisionCase } from './schema.js';

export function nullTestDeterminationPayload(
  ctx: Pick<TestDeterminationGateContext, 'requirementIds' | 'components' | 'pathExists'>,
): SubmitTestDeterminationInput {
  const required = ctx.requirementIds ?? [];
  const specPath = freeSpecPaths(ctx.components, ctx.pathExists);
  const tested = required.flatMap((requirementId) => {
    const component = ctx.components.find((entry) => entry.satisfies.includes(requirementId));
    return component === undefined ? [] : [{ requirementId, spec: specPath(component.key) }];
  });
  const untested = required.filter((id) => !tested.some((entry) => entry.requirementId === id));
  const cases: TestDecisionCase[] = [
    ...tested.map(
      ({ requirementId, spec }, index): TestDecisionCase => ({
        id: `T${String(index + 1)}`,
        requirementIds: [requirementId],
        action: 'add',
        spec,
        title: nullCaseTitle(requirementId),
        expected: `The components satisfying ${requirementId} show the requested behaviour.`,
        failure: `Nothing else asserts ${requirementId}, so a change that breaks it would pass.`,
      }),
    ),
    ...(untested.length === 0
      ? []
      : [
          {
            id: `T${String(tested.length + 1)}`,
            requirementIds: untested,
            action: 'non_test' as const,
            method: 'inspection' as const,
            how: 'Read the delivered change against the requirement.',
            reason: 'No component carries behaviour for it to assert.',
            expected: 'The delivered change matches the requirement as written.',
          },
        ]),
  ];
  return {
    summary: [
      `${String(tested.length)} new test(s), one per requirement a component satisfies; ${String(untested.length)} requirement(s) shown by inspection.`,
    ],
    cases,
  };
}
