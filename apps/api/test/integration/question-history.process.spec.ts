import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { getLogger } from '../../src/logger.js';
import { historyEvent, withHistory } from '../../src/shared/core/domain/question-history.js';

import { TRIAGE_FROM, triageHarness, validNew } from '../unit/product/ticket-triage.fixture.js';

function lookup(args: string[], rows: object[], customer = 'customer') {
  const page = {
    status: 'success',
    data: {
      result: [
        {
          stream: { service: 'api', level: 'info' },
          values: rows.map((row, i) => [String(1_000_000_000 * (i + 1)), JSON.stringify(row)]),
        },
      ],
    },
  };
  return execFileSync(
    'bash',
    [
      '-c',
      `dir=$(mktemp -d)
trap 'rm -f "$dir/curl" "$dir/second"; rmdir "$dir"' EXIT
cat > "$dir/curl" <<'STUB'
#!/bin/sh
case "$*" in
  *query_range*query=*paged*)
    if [ -e "$PAGES/second" ]; then
      printf '%s' "$PAGE"
    else
      touch "$PAGES/second"
      START=$(date +%s)000000000 python3 -c 'import os,json; print(json.dumps({"data":{"result":[{"values":[[str(int(os.environ["START"])+i-2000000000), "{}"] for i in range(2000)]}]}}))'
    fi
    ;;
  *agent-trace/questions/$CUSTOMER*) echo '{"data":{"customerId":"'"$CUSTOMER"'","turns" :[{"calls":[{"callId":"read-1","input":{"path":"view.ts"}}]}]}}' ;;
  *agent-trace*) exit 22 ;;
  *) printf '%s' "$PAGE" ;;
esac
STUB
chmod +x "$dir/curl"
export PAGES="$dir"
export PATH="$dir:$PATH"
source "$0" "$@"
`,
      path.resolve('../../scripts/logs.sh'),
      ...args,
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env['PATH'],
        PAGE: JSON.stringify(page),
        CUSTOMER: customer,
        API_URL: 'http://127.0.0.1:1',
        LOKI_URL: 'http://127.0.0.1:1',
        LOGS_PROJECT: 'fixture',
      },
    },
  );
}

it('preserves the dated CR output and legacy field limit', () => {
  expect(
    lookup(
      ['cr', 'cid'],
      [
        { msg: 'start', id: 'cid' },
        { msg: 'end', id: 'a'.repeat(200) },
      ],
    ),
  ).toBe(
    '01-01 00:00:01          api [info]   start id=cid\n' +
      '01-01 00:00:02          api [info]   end id=' +
      'a'.repeat(157) +
      '...\n',
  );
});

function line(history: object) {
  return {
    msg: 'repository.history',
    history: {
      customerId: 'customer',
      connectionId: 'board-pair',
      stage: 'attempt',
      operation: 'triage',
      result: 'ok',
      ...history,
    },
  };
}

it('identifies a repeated kiosk read and missing placement from just the ticket id', () => {
  const ticketId = '13875738020';
  const first = { ticketId, attemptId: 'first' };
  const output = lookup(
    ['ticket', ticketId],
    [
      line({
        ...first,
        stage: 'setup',
        operation: 'pin',
        repositoryId: 'kiosk',
        aliases: ['Kiosk App', 'User Interface'],
      }),
      line({
        ...first,
        stage: 'tool',
        operation: 'read',
        result: 'refused',
        duplicate: true,
        repositoryId: 'kiosk',
        used: 303_533,
        limit: 305_646,
        remaining: 2113,
        cause: 'evidence_budget',
      }),
      line({ ...first, result: 'failed', submitted: false, completed: [], action: 'next_sweep' }),
      line({
        stage: 'mirror',
        operation: 'set_status',
        result: 'failed',
        itemId: 'other',
        cause: 'board_rejected_value',
      }),
      line({
        ...first,
        attemptId: 'second',
        result: 'failed',
        submitted: false,
        action: 'next_sweep',
      }),
      line({
        ...first,
        attemptId: 'third',
        result: 'failed',
        submitted: false,
        action: 'operator_review',
      }),
    ],
  );
  for (const field of [
    'attempts=3',
    'operator_review',
    'evidence_budget',
    'stage="tool"',
    'operation="read"',
    'duplicate=true',
    '303533',
    '305646',
    '2113',
    'Kiosk App',
    'User Interface',
    'submitted=false',
    'completed=[]',
  ])
    expect(output).toContain(field);
  expect(output).not.toContain('board_rejected_value');
});

it('keeps final unpaired calls and authorized detail after an interruption', () => {
  const questionId = 'question';
  const output = lookup(
    ['question', questionId, '--json', '--expand'],
    [
      line({ questionId, stage: 'question', operation: 'ask', result: 'started' }),
      line({
        questionId,
        stage: 'tool',
        sessionId: 'session',
        operation: 'read',
        callId: 'read-1',
        result: 'started',
      }),
    ],
  );
  expect(JSON.parse(output)).toMatchObject({
    summary: {
      result: 'pending_or_interrupted',
      missingTerminal: [{ operation: 'ask' }, { operation: 'read', callId: 'read-1' }],
    },
    details: { session: { turns: [{ calls: [{ input: { path: 'view.ts' } }] }] } },
  });
});

it('isolates a column rejection from healthy items and reports recovery on replay', () => {
  const ticketId = '13875759165';
  const rows = [
    line({
      ticketId,
      attemptId: 'first',
      stage: 'mirror',
      operation: 'set_status',
      result: 'failed',
      itemId: 'dev',
      boardId: 'devs',
      columnIds: ['status'],
      cause: 'rejected_value',
    }),
    line({
      ticketId,
      attemptId: 'first',
      result: 'failed',
      completed: ['comment'],
      pending: ['status'],
      action: 'next_sweep',
    }),
    line({ ticketId: 'healthy', attemptId: 'second', outcome: 'triaged', completed: ['proposal'] }),
  ];
  const first = lookup(['ticket', ticketId], rows);
  for (const field of [
    'attempts=1',
    'set_status',
    'devs',
    'status',
    'itemId="dev"',
    'comment',
    'rejected_value',
    'next_sweep',
  ])
    expect(first).toContain(field);
  expect(first).not.toContain('healthy');
  expect(lookup(['ticket', 'healthy'], rows)).not.toContain('rejected_value');
  const reference = 'r'.repeat(500);
  const retry = lookup(
    ['ticket', ticketId],
    [
      ...rows,
      line({
        ticketId,
        attemptId: 'retry',
        operationId: reference,
        completed: ['status'],
        action: 'none',
      }),
    ],
  );
  expect(retry.split('\n')[0]).toContain('result="ok"');
  expect(retry).toContain('attempts=2');
  expect(retry).toContain(reference);
});

it('shows waiting after edit and discloses nothing for another customer', () => {
  const wait = {
    ticketId: 'waiting',
    stage: 'eligibility',
    operation: 'candidate',
    result: 'skipped',
    cause: 'waiting_after_edit',
    eligibleAt: '2026-12-27T12:30:00Z',
    action: 'next_sweep',
  };
  const output = lookup(['ticket', wait.ticketId], [line(wait)]);
  expect(output).toContain(wait.eligibleAt);
  expect(output).toContain(wait.cause);
  expect(lookup(['ticket', 'waiting'], [line({ ...wait, customerId: 'foreign' })])).toEqual(
    expect.not.stringContaining(wait.cause),
  );
});

it('continues after a saturated Loki page and reaches the last result', () => {
  expect(
    lookup(['connection', 'paged'], [line({ connectionId: 'paged', outcome: 'recovered' })]),
  ).toContain('recovered');
});

it('traces a forced failure and its later recovery through the actual log envelope', () => {
  const ticketId = 'ticket-id';
  const questionId = 'question-id';
  const info = vi.spyOn(getLogger(), 'info').mockReturnValue();
  try {
    withHistory({ customerId: 'customer', ticketId, attemptId: 'a', sweepId: 'one' }, () => {
      historyEvent({
        stage: 'eligibility',
        operation: 'candidate',
        result: 'ok',
        action: 'evaluate',
      });
      historyEvent({ stage: 'attempt', operation: 'triage', result: 'started' });
      withHistory({ questionId }, () => {
        historyEvent({ stage: 'question', operation: 'investigate', result: 'started' });
        withHistory(
          { sessionId: 's', repositoryId: 'repo', revision: 'ab12', aliases: ['App', 'UI'] },
          () => {
            historyEvent({
              stage: 'session',
              operation: 'lease',
              result: 'ok',
              waitMs: 20,
              assignment: 'repository_question',
            });
            historyEvent({
              stage: 'tool',
              operation: 'read_file',
              callId: 'read-1',
              result: 'started',
            });
            historyEvent({
              stage: 'tool',
              operation: 'read_file',
              callId: 'read-1',
              result: 'refused',
              cause: 'outside_root',
              bytes: 0,
            });
          },
        );
        historyEvent({
          stage: 'question',
          operation: 'investigate',
          result: 'failed',
          cause: 'unavailable',
        });
      });
      historyEvent({
        stage: 'attempt',
        operation: 'triage',
        result: 'failed',
        action: 'next_sweep',
      });
    });
    const records = () => info.mock.calls.map(([record, msg]) => ({ ...(record as object), msg }));
    const question = lookup(['question', questionId, '--json'], records());
    expect(JSON.parse(question)).toMatchObject({
      summary: {
        result: 'failed',
        firstFailure: {
          callId: 'read-1',
          stage: 'tool',
          operation: 'read_file',
          cause: 'outside_root',
          repositoryId: 'repo',
        },
      },
    });
    withHistory({ customerId: 'customer', ticketId, attemptId: 'b', sweepId: 'two' }, () => {
      historyEvent({ stage: 'attempt', operation: 'triage', result: 'started', retryCount: 1 });
      historyEvent({ stage: 'evidence', operation: 'validate', result: 'ok', accepted: 1 });
      historyEvent({
        stage: 'decision',
        operation: 'place',
        result: 'ok',
        submitted: true,
        moduleIds: ['UI'],
      });
      historyEvent({ stage: 'write', operation: 'set_status', result: 'ok', operationId: 'op' });
      historyEvent({
        stage: 'attempt',
        operation: 'triage',
        result: 'ok',
        completed: ['op'],
        action: 'none',
      });
    });
    const report = lookup(['ticket', ticketId], records());
    for (const value of [
      'attempts=2',
      'outside_root',
      'read-1',
      'ab12',
      'waitMs=20',
      'App',
      'submitted=true',
      'op',
      'accepted=1',
    ])
      expect(report).toContain(value);
  } finally {
    info.mockRestore();
  }
});

it('reports real pass effects before and after a lost response from a ticket ID alone', async () => {
  const h = await triageHarness();
  const id = '13875738020';
  h.boards.addTicket({ id, createdAt: new Date(TRIAGE_FROM.getTime() + 60_000) });
  h.judge.answer(validNew());
  h.boards.loseNextResponse();
  const info = vi.spyOn(getLogger(), 'info').mockReturnValue();
  try {
    const report = () =>
      JSON.parse(
        lookup(
          ['ticket', id, '--json'],
          info.mock.calls.map(([record, msg]) => ({ ...(record as object), msg })),
          h.connection.customerId,
        ),
      ) as { summary: { pending: string[]; completed: string[] } };
    await h.pass();
    const first = report();
    expect(first).toMatchObject({
      summary: {
        result: 'failed',
        attempts: 1,
        firstFailure: { stage: 'effect', cause: 'board_unavailable' },
        nextAction: 'next_sweep',
      },
    });
    expect(first.summary.pending.length).toBeGreaterThan(0);
    await h.pass();
    const second = report();
    expect(second).toMatchObject({
      summary: { attempts: 2, result: 'ok', outcome: 'triaged', pending: [] },
    });
    expect(second.summary.completed).toEqual(expect.arrayContaining(first.summary.pending));
    expect(h.boards.devItems.size).toBe(1);
  } finally {
    info.mockRestore();
  }
});
