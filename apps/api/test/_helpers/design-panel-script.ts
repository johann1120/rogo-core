// A design panel's consolidator that asks the person (_plans/mvp-rework/09-design-panel.md,
// Implement 1): the script 05's `ScriptedHeadlessRunner` plays for the consolidator's seat — one
// script per run of the step (`runs[]`). Run 1 reads its members, asks one question and ends its
// turn; the answer re-runs the same call, resuming the session (`expectResume`), and run 2 submits
// the consolidated design with its disposition. Members never reach the runner (they are Null
// agents in the e2e case), so the per-CR, per-activity script is the consolidator's alone.
//
// Pure: the e2e spec writes it to `$DATA_DIR/e2e-scripts/<cr>/<activityType>.json`; the runner's
// unit spec plays it.

// What run 1 must have been shown: the consolidator's lead block (system prompt) and its members
// (user message).
export const CONSOLIDATOR_PROMPT_MARKS = [
  "You are this step's consolidator",
  "The panel members' outputs",
] as const;

// What run 2 must have been shown: the answer, resumed into the same session.
export const ANSWER_PROMPT_MARK = 'The person answered what you asked';

// A choice the members split on that only a person can settle.
export const PANEL_QUESTION = {
  kind: 'question',
  id: 'q1',
  question: 'Should a payment record live in its own table or as an invoice line?',
  why: 'The two members chose differently and the brief leaves it open; either can be built.',
  affects: ['decision:dd-1'],
  context: 'm1 adds a payments table; m2 reuses invoice lines.',
  options: [
    {
      id: 'a',
      label: 'Its own table',
      detail: 'A payments table, one row per payment.',
      recommended: true,
      reason: 'Partial payments need more than one row per invoice.',
    },
    { id: 'b', label: 'An invoice line', detail: 'A negative line on the invoice.' },
  ],
} as const;

export interface AskingConsolidatorScript {
  // The contract's submit tool's bare name (`submit_design`, `submit_detailed_design`).
  readonly submitTool: string;
  // The consolidated design the second run submits.
  readonly payload: Record<string, unknown>;
  // What became of every member item (`disposition`, beside the payload).
  readonly disposition: readonly Record<string, unknown>[];
  // More text run 2's prompt must hold (the option the person chose).
  readonly answerSeen?: readonly string[];
}

export function askingConsolidatorScript(script: AskingConsolidatorScript): {
  runs: unknown[];
} {
  return {
    runs: [
      {
        turns: [
          {
            expectPrompt: [...CONSOLIDATOR_PROMPT_MARKS],
            calls: [{ tool: 'ask_person', input: { items: [PANEL_QUESTION] } }],
            text: 'The members split on where a payment lives; asked the person.',
          },
        ],
      },
      {
        expectResume: true,
        turns: [
          {
            expectPrompt: [ANSWER_PROMPT_MARK, ...(script.answerSeen ?? [])],
            calls: [
              {
                tool: script.submitTool,
                input: { ...script.payload, disposition: [...script.disposition] },
              },
            ],
            text: 'Consolidated with the person’s answer.',
          },
        ],
      },
    ],
  };
}
