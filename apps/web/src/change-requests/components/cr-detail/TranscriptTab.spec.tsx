// @vitest-environment jsdom
// The Transcript tab: the stored transcript is the spine, and the captured
// trace adds each tool call's target — only when it lines up with the
// transcript one-for-one. Every other case shows the transcript as stored.

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';
import type { TranscriptEntry } from '@/change-requests/lib/snapshotTypes';

import { record } from '../../../shared/lib/__fixtures__/snapshot';
import { TranscriptTab } from './TranscriptTab';

const TRANSCRIPT: TranscriptEntry[] = [
  { turn: 1, type: 'assistant', text: 'Reading the **request** first.' },
  { turn: 1, type: 'tool_use', toolName: 'read' },
  { turn: 1, type: 'tool_use', toolName: 'bash' },
  { turn: 2, type: 'tool_use', toolName: 'grep' },
];

function turn(agentSessionId: string, turnIndex: number, startedAt: string, toolCalls: unknown[]) {
  return {
    id: `t-${agentSessionId}-${String(turnIndex)}`,
    agentSessionId,
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    correlationId: null,
    turnIndex,
    role: 'assistant',
    text: null,
    textBytes: 0,
    toolCalls,
    tokensInput: 0,
    tokensOutput: 0,
    flags: [],
    startedAt,
    endedAt: startedAt,
  };
}

// A metadata-only run: basenames, command heads, sizes.
const METADATA_TURNS = [
  turn('s-1', 1, '2026-01-01T00:00:00.000Z', [
    { toolUseId: 'a', name: 'read', input: { file_path: { basename: 'README.md', bytes: 40 } } },
    {
      toolUseId: 'b',
      name: 'bash',
      input: { command: { head: 'pnpm', bytes: 30 }, description: { bytes: 12 } },
      isError: true,
      resultSummary: 'exit 1',
    },
  ]),
  turn('s-1', 2, '2026-01-01T00:00:05.000Z', [
    {
      toolUseId: 'c',
      name: 'grep',
      input: { path: { basename: 'src', bytes: 20 }, pattern: { bytes: 4 } },
    },
  ]),
];

function stubTurns(body: unknown, status = 200) {
  const fetchMock = vi.fn((_url: string) => Promise.resolve(Response.json(body, { status })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function tab(transcript: TranscriptEntry[] = TRANSCRIPT) {
  return (
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      <TranscriptTab record={record({ id: 'rec-1', transcript })} />
    </CrProvider>
  );
}

// Let the request settle, then check nothing was enriched: every tool line is
// the bare name, and the assistant's text is rendered as before.
async function namesOnly() {
  await waitFor(() => {
    expect(vi.mocked(fetch)).toHaveBeenCalled();
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryAllByTestId('transcript-tool-call')).toHaveLength(0);
  expect(screen.getByText('⚙ read')).toBeTruthy();
  expect(screen.getByText('⚙ bash')).toBeTruthy();
  expect(screen.getByText('⚙ grep')).toBeTruthy();
  expect(screen.getByText('request').tagName).toBe('STRONG');
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TranscriptTab', () => {
  it('asks the agent-trace surface for this record’s turns', async () => {
    const fetchMock = stubTurns({ data: { turns: [] } });
    render(tab());
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://api.test/api/change-requests/cr-1/activities/rec-1/tool-calls',
    );
  });

  it('after a redo the replacement attempt shows none of the replaced attempt’s tool calls or text', async () => {
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        Response.json({ data: { turns: url.includes('/rec-1/') ? METADATA_TURNS : [] } }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const view = render(tab());
    expect(await screen.findAllByTestId('transcript-tool-call')).toHaveLength(3);
    view.rerender(
      <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
        <TranscriptTab record={record({ id: 'rec-2', transcript: [] })} />
      </CrProvider>,
    );
    expect(screen.queryAllByTestId('transcript-tool-call')).toHaveLength(0);
    expect(screen.queryByText('request')).toBeNull();
    expect(screen.queryByText('⚙ read')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryAllByTestId('transcript-tool-call')).toHaveLength(0);
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/rec-2/'))).toBe(false);
  });

  it('prints each call’s target next to its name and marks the failed one', async () => {
    stubTurns({ data: { turns: METADATA_TURNS } });
    render(tab());
    const lines = await screen.findAllByTestId('transcript-tool-call');
    expect(lines.map((l) => l.textContent)).toEqual([
      '⚙ readREADME.md',
      '⚙ bashpnpm …failed',
      '⚙ grepsrc',
    ]);
    // The assistant's text is still there, rendered as before.
    expect(screen.getByText('request').tagName).toBe('STRONG');
  });

  it('prints the full values a content capture stored', async () => {
    stubTurns({
      data: {
        turns: [
          turn('s-1', 1, '2026-01-01T00:00:00.000Z', [
            { toolUseId: 'a', name: 'read', input: { file_path: 'docs/README.md' } },
            { toolUseId: 'b', name: 'bash', input: { command: 'pnpm test', description: 'x' } },
          ]),
          turn('s-1', 2, '2026-01-01T00:00:05.000Z', [
            { toolUseId: 'c', name: 'grep', input: { path: 'src', pattern: 'TODO' } },
          ]),
        ],
      },
    });
    render(tab());
    const lines = await screen.findAllByTestId('transcript-tool-call');
    expect(lines.map((l) => l.textContent)).toEqual([
      '⚙ readdocs/README.md',
      '⚙ bashpnpm test',
      '⚙ grep"TODO" in src',
    ]);
  });

  it('lines up only the latest session against the transcript', async () => {
    stubTurns({
      data: {
        turns: [
          // An earlier session of the same record (a retry) — not this transcript.
          turn('s-old', 1, '2025-12-31T23:00:00.000Z', [
            {
              toolUseId: 'x',
              name: 'read',
              input: { file_path: { basename: 'old.md', bytes: 3 } },
            },
          ]),
          ...METADATA_TURNS,
        ],
      },
    });
    render(tab());
    const lines = await screen.findAllByTestId('transcript-tool-call');
    expect(lines[0]?.textContent).toBe('⚙ readREADME.md');
  });

  describe('falls back to the stored transcript', () => {
    it('when the request fails', async () => {
      stubTurns({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid token' } }, 401);
      render(tab());
      await namesOnly();
    });

    it('when the run has no trace', async () => {
      stubTurns({ data: { turns: [] } });
      render(tab());
      await namesOnly();
    });

    it('when the trace does not line up with the transcript', async () => {
      stubTurns({
        data: {
          turns: [
            turn('s-1', 1, '2026-01-01T00:00:00.000Z', [
              { toolUseId: 'a', name: 'read', input: { file_path: 'a.md' } },
              { toolUseId: 'b', name: 'read', input: { file_path: 'b.md' } },
              { toolUseId: 'c', name: 'grep', input: { pattern: 'x' } },
            ]),
          ],
        },
      });
      render(tab());
      await namesOnly();
    });
  });
});
