// @vitest-environment jsdom
// The doer/reviewer behaviour baseline, the web's panels (plan-review-on-the-shared-doer-reviewer-
// base 0.4): what the step card shows of a real record of every level and side, captured from the
// copy of prod (`apps/api/test/fixtures/behaviour-baseline/doer-reviewer/`, read from disk) —
// `ReviewPanel` over every design, detailed design and plan review, `DeveloperPanel` over every
// developer, and `PanelSection` over every panel's consolidator. Each rendered in its CR's
// snapshot with the api stubbed (`test/test-kit/stub-api.ts`); what is pinned is the visible text,
// one text node per line, and the api calls the panel made. Pinned under
// `doer-reviewer/pinned/web/panels/`; re-recorded with UPDATE_BEHAVIOUR_BASELINE=1, and every file
// that moves is listed in the phase of the plan that moves it.

import { act, cleanup, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import {
  STUB_API_URL,
  STUB_TOKEN,
  type StubApi,
  stubApi,
} from '../../../../test/test-kit/stub-api';
import { panelViewFor } from '../../lib/panel';
import { capturedWebCrs, pinnedWebJson } from './__fixtures__/doerReviewerRecords';
import { DeveloperPanel } from './developer/DeveloperPanel';
import { PanelSection } from './PanelSection';
import { ReviewPanel } from './ReviewPanel';

const REVIEW_CONTRACTS = new Set(['design_review@1', 'detailed_design_review@1', 'plan_review@1']);

let api: StubApi;

beforeEach(() => {
  api = stubApi().install();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Every non-blank text node, trimmed, in document order: what a reader sees, line by line.
function visibleText(root: HTMLElement): string[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const lines: string[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.textContent?.replaceAll(/\s+/gu, ' ').trim() ?? '';
    if (text !== '') lines.push(text);
  }
  return lines;
}

async function shown(ui: ReactElement): Promise<{ text: string[]; calls: string[] }> {
  const { container } = render(ui);
  // Let a panel's first fetches settle before its text is read.
  await act(async () => {
    await Promise.resolve();
  });
  const text = visibleText(container);
  const calls = api.calls.map((call) => `${call.method} ${call.pathname}`);
  cleanup();
  api.reset();
  return { text, calls };
}

const contractOf = (outputData: Record<string, unknown> | null) =>
  typeof outputData?.['contractId'] === 'string' ? outputData['contractId'] : null;

for (const cr of capturedWebCrs()) {
  const { snapshot } = cr;
  const crId = snapshot.changeRequest.id;
  const at = `panels/cr-${String(cr.crNumber)}`;
  const all = [
    ...snapshot.crActivityRecords,
    ...snapshot.phases.flatMap((phase) => phase.activityRecords),
  ];

  describe(`doer/reviewer baseline (0.4), web panels: cr-${String(cr.crNumber)}`, () => {
    it('ReviewPanel over every design, detailed design and plan review', async () => {
      const out = new Map<string, unknown>();
      for (const { name, record } of cr.records) {
        const contract = contractOf(record.outputData);
        if (contract === null || !REVIEW_CONTRACTS.has(contract)) continue;
        out.set(
          name,
          await shown(
            <ReviewPanel
              record={record}
              snapshot={snapshot}
              crId={crId}
              apiUrl={STUB_API_URL}
              accessToken={STUB_TOKEN}
            />,
          ),
        );
      }
      pinnedWebJson(`${at}/review-panel.json`, Object.fromEntries(out));
    });

    it('DeveloperPanel over every developer', async () => {
      const out = new Map<string, unknown>();
      for (const { name, record } of cr.records) {
        if (contractOf(record.outputData) !== 'developer@1') continue;
        out.set(
          name,
          await shown(
            <DeveloperPanel
              record={record}
              snapshot={snapshot}
              crId={crId}
              apiUrl={STUB_API_URL}
              accessToken={STUB_TOKEN}
              stepDone
            />,
          ),
        );
      }
      pinnedWebJson(`${at}/developer-panel.json`, Object.fromEntries(out));
    });

    it('PanelSection over every panel', async () => {
      const out = new Map<string, unknown>();
      for (const { name, record } of cr.records) {
        const view = panelViewFor(record, all);
        if (view === null || view.run.consolidator?.id !== record.id) continue;
        out.set(
          name,
          await shown(
            <PanelSection
              run={view.run}
              revisedBy={view.revisedBy}
              agentNameOf={(member) => member.agentId ?? 'agent'}
            />,
          ),
        );
      }
      pinnedWebJson(`${at}/panel-section.json`, Object.fromEntries(out));
    });
  });
}
