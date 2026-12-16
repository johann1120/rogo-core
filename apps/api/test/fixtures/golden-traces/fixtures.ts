// G4 — golden CR-run fixtures: representative recorded SDK streams + expected
// output shape/metrics, replayed deterministically (no model) by the eval
// harness. Real recordings from sample-repo can be added here; these hand-
// authored ones pin the runner-fold + output-parser contract the agent relies
// on. Keep `expect` tight enough to catch a shape/parse regression.

import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { GoldenFixture } from '../../../src/agent-execution/infrastructure/agents/eval/golden-eval.js';

const PARAMS: RunParams = {
  prompt: 'task',
  cwd: '/data/wt/cr-1',
  model: 'claude-sonnet-4-5',
  authMode: 'subscription',
};

const DEVELOPER_DONE = [
  'Implemented the change.',
  '```json',
  '{"fileChanges":[{"filePath":"src/a.ts","operation":"modify","isTest":false,"summary":"add guard"}]}',
  '```',
].join('\n');

const REVIEW_APPROVED = [
  '```json',
  '{"decision":"approved","comments":"LGTM","issues":[],"evidence":[{"file":"src/a.ts","line":12,"claim":"guard added"}]}',
  '```',
].join('\n');

export const GOLDEN_FIXTURES: GoldenFixture[] = [
  {
    name: 'developer-code-change',
    params: PARAMS,
    context: { activityRole: 'developer', activityOutputShape: 'code_change' },
    messages: [
      { type: 'system', subtype: 'init', session_id: 'g1', model: 'claude-sonnet-4-5' },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Editing the file.' },
            { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: 'src/a.ts' } },
          ],
          usage: { input_tokens: 200, output_tokens: 60 },
        },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: DEVELOPER_DONE }] } },
      { type: 'result', subtype: 'success', total_cost_usd: 0.03, num_turns: 2 },
    ],
    expect: {
      status: 'success',
      shape: 'code_change',
      stopReason: 'end_turn',
      minTurns: 1,
      requiredTools: ['Edit'],
    },
    rubric:
      'A developer summary that clearly states which files changed and what changed, ' +
      'with a machine-readable fileChanges block. Penalise vague or empty summaries.',
  },
  {
    name: 'reviewer-approve-with-evidence',
    params: PARAMS,
    context: { activityRole: 'reviewer', activityOutputShape: 'review_decision' },
    messages: [
      { type: 'system', subtype: 'init', session_id: 'g2', model: 'claude-sonnet-4-5' },
      { type: 'assistant', message: { content: [{ type: 'text', text: REVIEW_APPROVED }] } },
      { type: 'result', subtype: 'success', num_turns: 1 },
    ],
    expect: { status: 'success', shape: 'review_decision', stopReason: 'end_turn' },
    rubric:
      'A reviewer verdict that is decisive (approved/rejected) and grounded — it cites ' +
      'concrete file evidence for its decision. Penalise ungrounded "looks good" approvals.',
  },
];
