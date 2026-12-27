// @vitest-environment jsdom
// "Checks before it delivered" on a doer's card (in-session-doer-validation 11.4): each refused
// submit with its codes, the ready check's questions with the doer's answers, each judge round
// with its calls and the doer's replies, then the accepted submit — and a header counting
// refused / changed / judged and fixed. A run with no checks has no section at all.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { record } from '../../../shared/lib/__fixtures__/snapshot';
import {
  CHECKS_LEDGER,
  CONTRADICTS_SENTENCE,
  checkedDoerRecord,
  LAST_REJECTION,
  REPLY,
  UNSUPPORTED_SENTENCE,
  VALIDATION_RECORD,
} from './__fixtures__/doerChecks';
import { ValidationTimeline } from './ValidationTimeline';

afterEach(cleanup);

function entries(): HTMLElement[] {
  return screen.getAllByTestId('validation-entry');
}

function entryOf(kind: string, nth = 0): HTMLElement {
  const found = entries()
    .filter((e) => e.dataset['kind'] === kind)
    .at(nth);
  if (found === undefined) throw new Error(`no ${kind} entry #${String(nth)}`);
  return found;
}

function the<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('not on the page');
  return value;
}

describe('ValidationTimeline', () => {
  it('reads the run in order under its section, counted in the header', () => {
    render(<ValidationTimeline record={checkedDoerRecord()} />);
    expect(screen.getByText('Checks before it delivered')).toBeTruthy();
    expect(entries().map((e) => e.dataset['kind'])).toEqual([
      'refused',
      'refused',
      'ready_check',
      'judge_round',
      'judge_round',
      'accepted',
    ]);
    expect(screen.getByTestId('validation-timeline-counts').textContent).toBe(
      '2 refused · 1 changed · 2 judged, 1 fixed, 1 answered',
    );
  });

  it('shows each refused submit with its gate codes, the last one with its text', () => {
    render(<ValidationTimeline record={checkedDoerRecord()} />);
    const first = entryOf('refused');
    expect(first.textContent).toContain('Submit 1 refused');
    expect(within(first).getByTestId('validation-refusal-codes').textContent).toBe(
      'quote_line_mismatch',
    );
    // A schema refusal recorded without rule codes says its zod codes.
    const second = entryOf('refused', 1);
    expect(within(second).getByTestId('validation-refusal-codes').textContent).toBe('too_big');

    fireEvent.click(within(first).getByRole('button', { name: '› reason' }));
    const firstDialog = within(first).getByTestId('validation-refusal-dialog');
    expect(firstDialog.textContent).toContain('check.harness-change#1');
    expect(within(first).queryByTestId('validation-refusal-text')).toBeNull();

    fireEvent.click(within(second).getByRole('button', { name: '› reason' }));
    expect(within(second).getByTestId('validation-refusal-text').textContent).toBe(LAST_REJECTION);
    expect(within(second).getByTestId('validation-refusal-dialog').textContent).toContain(
      'documentConformance.0.items.1.locator',
    );
  });

  it("shows the ready check's questions, each with the doer's answer", () => {
    render(<ValidationTimeline record={checkedDoerRecord()} />);
    const ready = entryOf('ready_check');
    expect(within(ready).getByTestId('validation-ready-check').textContent).toBe(
      'Ready check — 2 asked (1 must), 1 changed',
    );
    const questions = within(ready).getAllByTestId('validation-ready-question');
    expect(questions).toHaveLength(2);
    expect(questions[0]?.textContent).toContain('check.harness-change#1');
    expect(questions[0]?.textContent).toContain('changed');
    expect(questions[0]?.textContent).toContain('Quoted the right line');
    expect(questions[1]?.textContent).toContain('weakest-1');
    expect(questions[1]?.textContent).toContain('confirmed');
  });

  it('shows a judge round with its contradicts call, what became of it, and the doer’s reply', () => {
    render(<ValidationTimeline record={checkedDoerRecord()} />);
    const round = entryOf('judge_round');
    expect(round.textContent).toContain('Judge round 1 — 2 answers');
    const problems = within(round).getAllByTestId('validation-judge-problem');
    expect(problems.map((p) => p.textContent)).toEqual([
      'check.harness-change#1contradicts→ fixed',
      'check.harness-change#2unsupported→ answered',
    ]);

    fireEvent.click(within(round).getByRole('button', { name: '› round' }));
    const calls = within(within(round).getByTestId('validation-round-dialog')).getAllByTestId(
      'validation-round-call',
    );
    expect(calls).toHaveLength(2);
    const contradicts = calls[0];
    if (contradicts === undefined) throw new Error('no call');
    // Named by its title: an unlabelled one-sentence rule is its own, with no body to fold.
    expect(within(contradicts).getByTestId('validation-round-title').textContent).toBe(
      'The launch profile names every per-run file',
    );
    expect(within(contradicts).queryByTestId('validation-round-body')).toBeNull();
    expect(contradicts.textContent).toContain('contradicts');
    expect(contradicts.textContent).toContain(CONTRADICTS_SENTENCE);
    expect(contradicts.textContent).toContain('files: []');
    expect(contradicts.textContent).toContain('judged by openrouter/deepseek-v4-flash (deepseek)');
    expect(within(contradicts).queryByTestId('validation-round-reply')).toBeNull();
    const unsupported = calls[1];
    if (unsupported === undefined) throw new Error('no call');
    expect(unsupported.textContent).toContain(UNSUPPORTED_SENTENCE);
    expect(within(unsupported).getByTestId('validation-round-reply').textContent).toBe(
      `Doer replied: ${REPLY}`,
    );

    expect(entryOf('judge_round', 1).textContent).toContain('all supported');
    expect(entryOf('accepted').textContent).toContain('Submit accepted');
  });

  it('names a call’s obligation by its title and folds the rest of the rule, as Markdown', () => {
    const labelled = {
      ...CHECKS_LEDGER,
      obligations: CHECKS_LEDGER.obligations.map((o) =>
        o.id === 'check.harness-change#1'
          ? {
              ...o,
              text: '**Every per-run file is named.** The launch profile lists `settings.json` and the rest.',
              title: 'Every per-run file is named',
            }
          : o,
      ),
    };
    // #2 is stored without a title, as before obligations carried one: split from its text.
    const base = checkedDoerRecord();
    render(
      <ValidationTimeline
        record={checkedDoerRecord({
          outputData: { ...base.outputData, obligationLedger: labelled },
        })}
      />,
    );
    const round = entryOf('judge_round');
    fireEvent.click(within(round).getByRole('button', { name: '› round' }));
    const [first, second] = within(
      within(round).getByTestId('validation-round-dialog'),
    ).getAllByTestId('validation-round-call');
    if (first === undefined || second === undefined) throw new Error('no calls');
    expect(within(first).getByTestId('validation-round-title').textContent).toBe(
      'Every per-run file is named',
    );
    const body = within(first).getByTestId('validation-round-body');
    expect(body.hasAttribute('open')).toBe(false);
    expect(body.textContent).toContain('The launch profile lists settings.json and the rest.');
    expect(body.textContent).not.toContain('`');
    expect(body.querySelector('code')?.textContent).toBe('settings.json');
    expect(within(second).getByTestId('validation-round-title').textContent).toBe(
      'A harness state lives under $DATA_DIR/harness/<id>/',
    );
  });

  it('says a call a bound kept from the doer was never told, and lists the dropped follow-up', () => {
    const dropped = {
      ...VALIDATION_RECORD,
      judge: {
        ...VALIDATION_RECORD.judge,
        rounds: [{ ...VALIDATION_RECORD.judge.rounds[0], exchange: 'dropped' }],
        results: [
          {
            ...VALIDATION_RECORD.judge.results[0],
            result: 'dropped',
            call: 'contradicts',
            reason: 'host',
          },
        ],
        replies: [],
      },
      droppedFollowUps: [
        {
          checkId: 'obligation_judge',
          bound: 'host',
          trigger: 'contradicts',
          at: '2026-10-16T10:01:40Z',
        },
      ],
    };
    render(
      <ValidationTimeline
        record={checkedDoerRecord({
          submitRejections: null,
          outputData: { payload: {}, validationRecord: dropped },
        })}
      />,
    );
    expect(entries().map((e) => e.dataset['kind'])).toEqual([
      'ready_check',
      'judge_round',
      'dropped',
      'accepted',
    ]);
    const round = entryOf('judge_round');
    expect(within(round).getByTestId('validation-judge-problem').textContent).toBe(
      'check.harness-change#1contradicts→ never told',
    );
    expect(round.textContent).toContain('a follow-up bound kept it from the doer');
    expect(entryOf('dropped').textContent).toContain('obligation_judge');
    expect(screen.getByTestId('validation-timeline-counts').textContent).toBe(
      '0 refused · 0 changed · 1 judged, 0 fixed',
    );
  });

  // run-logging-and-error-handling 2.3: a judge that failed says why under its `not_checked`
  // reason — what was wrong with its reply, and the reply itself, folded.
  it('shows a not-checked call’s detail and the judge’s reply, folded, under its reason', () => {
    const judgeReply = '{"call": "supports",\n  "sentence": "cut off';
    const failed = {
      ...VALIDATION_RECORD,
      judge: {
        ...VALIDATION_RECORD.judge,
        rounds: [VALIDATION_RECORD.judge.rounds[0]],
        results: [
          {
            ...VALIDATION_RECORD.judge.results[0],
            result: 'not_checked',
            call: undefined,
            sentence: undefined,
            quote: undefined,
            reason: 'failed',
            detail: 'Unexpected end of JSON input',
            evidence: judgeReply,
          },
        ],
        replies: [],
      },
    };
    render(
      <ValidationTimeline
        record={checkedDoerRecord({
          submitRejections: null,
          outputData: { payload: {}, validationRecord: failed },
        })}
      />,
    );
    const round = entryOf('judge_round');
    fireEvent.click(within(round).getByRole('button', { name: '› round' }));
    const [call] = within(within(round).getByTestId('validation-round-dialog')).getAllByTestId(
      'validation-round-call',
    );
    if (call === undefined) throw new Error('no call');
    expect(call.textContent).toContain('failed');
    expect(within(call).getByTestId('validation-round-detail').textContent).toBe(
      'Unexpected end of JSON input',
    );
    const fold = within(call).getByTestId('validation-round-evidence');
    expect(fold.hasAttribute('open')).toBe(false);
    expect(within(fold).getByTestId('validation-round-evidence-text').textContent).toBe(judgeReply);
  });

  it('shows what a question about a risk or a guess was about, beside its answer', () => {
    const base = checkedDoerRecord();
    const turn = {
      issuedAt: '2026-12-26T10:00:00Z',
      questions: [
        { ref: 'risk:RK1', subject: 'The list is lost after Close' },
        { ref: 'guess:1', subject: 'Can Clear be spoken?' },
      ],
    };
    render(
      <ValidationTimeline
        record={{
          ...base,
          outputData: {
            ...base.outputData,
            payload: {
              readyCheck: [
                { ref: 'risk:RK1', outcome: 'confirmed', proof: 'Tried it: the list is kept.' },
              ],
            },
            validationRecord: { ...VALIDATION_RECORD, readyCheck: [turn] },
            validation: undefined,
          },
        }}
      />,
    );
    const questions = within(entryOf('ready_check')).getAllByTestId('validation-ready-question');
    expect(questions).toHaveLength(2);
    expect(questions[0]?.textContent).toContain('risk:RK1');
    expect(within(the(questions[0])).getByTestId('validation-ready-subject').textContent).toBe(
      'The list is lost after Close',
    );
    expect(questions[0]?.textContent).toContain('Tried it: the list is kept.');
    expect(within(the(questions[1])).getByTestId('validation-ready-subject').textContent).toBe(
      'Can Clear be spoken?',
    );
    expect(questions[1]?.textContent).toContain('no answer');
  });

  it('a record from before subjects were kept shows the question’s code alone', () => {
    render(<ValidationTimeline record={checkedDoerRecord()} />);
    const ready = entryOf('ready_check');
    expect(within(ready).getAllByTestId('validation-ready-question')).toHaveLength(2);
    expect(within(ready).queryByTestId('validation-ready-subject')).toBeNull();
    expect(ready.textContent).toContain('check.harness-change#1');
  });

  it('reads the ready check off the answers alone on a record that keeps no questions', () => {
    render(
      <ValidationTimeline
        record={record({
          outputData: {
            payload: {
              readyCheck: [{ ref: 'std.naming#1', outcome: 'changed', proof: 'Renamed the file.' }],
            },
          },
        })}
      />,
    );
    expect(screen.getByTestId('validation-ready-check').textContent).toBe(
      'Ready check — 1 answered, 1 changed',
    );
  });

  it('numbers the accepted submit by the run’s count of its submits, with the resubmits a check led to', () => {
    // No refusal; the ready turn and the judge's follow-up each led to a resubmit.
    render(
      <ValidationTimeline
        record={checkedDoerRecord({ submitRejections: [], submitAttempts: 3 })}
      />,
    );
    expect(screen.getByTestId('validation-accepted').textContent).toBe('Submit 3 accepted');
    expect(screen.getByTestId('validation-submit-tally').textContent).toBe(
      '· 3 submits: 0 refused, 2 after a check',
    );
  });

  it('gives no number it cannot know: no count recorded, and a check may have led to a resubmit', () => {
    render(<ValidationTimeline record={checkedDoerRecord({ submitAttempts: null })} />);
    expect(screen.getByTestId('validation-accepted').textContent).toBe('Submit accepted');
    expect(screen.queryByTestId('validation-submit-tally')).toBeNull();
  });

  it('reads any record: a reviewer refused once, then accepted', () => {
    render(
      <ValidationTimeline
        record={record({
          activityType: 'design_review_l1',
          outputData: { payload: { verdict: 'approve' } },
          submitRejections: [
            { kind: 'gate', issues: [], codes: ['attestation_confirm_reason_missing'] },
          ],
          lastRejection: 'Give a reason.',
          submitAttempts: null,
        })}
      />,
    );
    expect(entries().map((e) => e.dataset['kind'])).toEqual(['refused', 'accepted']);
    // No count, but nothing but the refusal can have led to the resubmit.
    expect(screen.getByTestId('validation-accepted').textContent).toBe('Submit 2 accepted');
  });

  it('shows a developer run its self-review turn, and no ready check', () => {
    render(
      <ValidationTimeline
        record={record({
          id: 'rec-developer',
          activityType: 'developer',
          outputData: {
            shape: 'structured',
            contractId: 'developer@1',
            payload: { summary: ['One line'], fileChanges: [] },
            validationRecord: {
              version: 1,
              activityRecordId: 'rec-developer',
              judge: { rounds: [], results: [], replies: [] },
              readyCheck: [],
              droppedFollowUps: [],
              selfReview: {
                acceptedDigest: 'digest',
                tree: 'tree',
                boundAt: '2026-12-23T10:00:00Z',
                askedAt: '2026-12-23T10:00:05Z',
              },
            },
          },
        })}
      />,
    );
    expect(entries().map((e) => e.dataset['kind'])).toEqual(['self_review', 'accepted']);
    expect(entryOf('self_review').textContent).toContain('Self-review');
  });

  it('renders no section for a run that went through no checks', () => {
    const { container } = render(
      <ValidationTimeline
        record={record({
          outputData: { payload: { summary: 'Done.' } },
          submitRejections: [],
          lastRejection: null,
        })}
      />,
    );
    expect(container.textContent).toBe('');
    cleanup();
    // A record stored before any of it, or one whose record does not read.
    const old = render(
      <ValidationTimeline
        record={record({
          outputData: { payload: {}, validationRecord: { version: 2 }, validation: 'nope' },
        })}
      />,
    );
    expect(old.container.textContent).toBe('');
    cleanup();
    expect(render(<ValidationTimeline record={null} />).container.textContent).toBe('');
  });
});
