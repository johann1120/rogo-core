// @vitest-environment jsdom
// Every web panel that shows a level record's parts, on a legacy record and on a delivery-layout
// one (plan-review-on-the-shared-doer-reviewer-base 2.6): a real record of every level and side,
// captured from the copy of prod, rendered as captured and moved into the layout the writer writes
// (`__fixtures__/deliveryLayout.ts`), shows the same text and makes the same api calls — the
// contract's own panel (`ReviewPanel`, `DeveloperPanel`, `CodeReviewPanel`, `CrReviewPanel`, the
// design and plan panels), the step's meta line (its degraded pill), the summary card, every
// panel's `PanelSection`, and the step card itself on its Summary and Detail tabs. The legacy
// text is what `doerReviewerBaseline.panels.spec.tsx` pins.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';

import {
  STUB_API_URL,
  STUB_TOKEN,
  type StubApi,
  stubApi,
} from '../../../../test/test-kit/stub-api';
import { panelViewFor } from '../../lib/panel';
import type { ActivityRecordRow, CrSnapshot } from '../../lib/snapshotTypes';
import { deriveStepState } from '../../lib/stepState';
import { capturedWebCrsInBothLayouts } from './__fixtures__/deliveryLayout';
import type { CapturedWebCr } from './__fixtures__/doerReviewerRecords';
import { ActivityDetailPanel } from './ActivityDetailPanel';
import { DetailedDesignPanel } from './DetailedDesignPanel';
import { SolutionDesignPanel } from './design/SolutionDesignPanel';
import { DeveloperPanel } from './developer/DeveloperPanel';
import { PanelSection } from './PanelSection';
import type { PanelFileProps } from './panelFileProps';
import { ReleasePlanPanel } from './planning/ReleasePlanPanel';
import { ReviewPanel } from './ReviewPanel';
import { CodeReviewPanel } from './review/CodeReviewPanel';
import { CrReviewPanel } from './review/CrReviewPanel';
import { StepMetaLine } from './stepPanelKit';
import { StepSummary } from './summary/StepSummary';

type Panel = (props: PanelFileProps) => ReactElement | null;

// The summary card's resolve callback: nothing to resolve here.
function noop(): void {
  // Nothing: no ticket is open on a captured record.
}

// Each level contract's panel, as the step card selects it (`ActivityDetailPanel`'s registry).
const LEVEL_PANELS = new Map<string, Panel>([
  ['solution_design@1', SolutionDesignPanel],
  ['detailed_design@1', DetailedDesignPanel],
  ['release_plan@1', ReleasePlanPanel],
  ['design_review@1', ReviewPanel],
  ['detailed_design_review@1', ReviewPanel],
  ['plan_review@1', ReviewPanel],
  ['developer@1', DeveloperPanel],
  ['code_review@1', CodeReviewPanel],
  ['cr_review@1', CrReviewPanel],
]);

let api: StubApi;

beforeEach(() => {
  api = stubApi().install();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// A diagram is drawn asynchronously, and jsdom cannot lay one out: its source stands in, so what
// is compared is what the panel handed it, never how soon mermaid gave up.
vi.mock('../high-level-design/MermaidView', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../high-level-design/MermaidView')>()),
  MermaidView: ({ source }: { readonly source: string }) => <pre>{source}</pre>,
}));

// The one view that shows the stored output as it is stored: the step card's "Raw output" dump,
// which shows the layout by design. Every other line is compared.
const RAW_OUTPUT = 'Raw output';

// Every non-blank text node, trimmed, in document order: what a reader sees, line by line — the
// raw output dump left out.
function visibleText(root: HTMLElement): string[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const lines: string[] = [];
  let skipNext = false;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.textContent?.replaceAll(/\s+/gu, ' ').trim() ?? '';
    if (text === '') continue;
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (text === RAW_OUTPUT) skipNext = true;
    lines.push(text);
  }
  return lines;
}

interface Shown {
  readonly text: string[];
  readonly calls: string[];
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

// Every view rendered inside the change request's context, as the page renders it.
async function shown(crId: string, ui: ReactElement, then?: () => void): Promise<Shown> {
  const { container } = render(
    <CrProvider crId={crId} apiUrl={STUB_API_URL} accessToken={STUB_TOKEN}>
      {ui}
    </CrProvider>,
  );
  // Let a panel's first fetches settle before its text is read.
  await settle();
  if (then !== undefined) {
    then();
    await settle();
  }
  const text = visibleText(container);
  const calls = api.calls.map((call) => `${call.method} ${call.pathname}`);
  cleanup();
  api.reset();
  return { text, calls };
}

const contractOf = (record: ActivityRecordRow): string | null => {
  const id = record.outputData?.['contractId'];
  return typeof id === 'string' ? id : null;
};

function allRecords(snapshot: CrSnapshot): ActivityRecordRow[] {
  return [...snapshot.crActivityRecords, ...snapshot.phases.flatMap((p) => p.activityRecords)];
}

// What one CR shows of its level records, record by record and step by step.
async function shownOf(cr: CapturedWebCr): Promise<Record<string, Shown>> {
  const { snapshot } = cr;
  const crId = snapshot.changeRequest.id;
  const all = allRecords(snapshot);
  const out: Record<string, Shown> = {};
  for (const { name, record } of cr.records) {
    const contract = contractOf(record);
    const Level = contract === null ? undefined : LEVEL_PANELS.get(contract);
    if (Level === undefined) continue;
    const state = deriveStepState(record, false);
    out[`${name} · panel`] = await shown(
      crId,
      <Level
        record={record}
        snapshot={snapshot}
        crId={crId}
        apiUrl={STUB_API_URL}
        accessToken={STUB_TOKEN}
        stepDone
      />,
    );
    out[`${name} · meta`] = await shown(
      crId,
      <StepMetaLine
        activityType={record.activityType}
        agent={undefined}
        record={record}
        state={state}
      />,
    );
    out[`${name} · summary`] = await shown(
      crId,
      <StepSummary
        snapshot={snapshot}
        activityType={record.activityType}
        phaseId={record.phaseId}
        record={record}
        state={state}
        ticket={null}
        crId={crId}
        apiUrl={STUB_API_URL}
        accessToken={STUB_TOKEN}
        onResolved={noop}
      />,
    );
    const view = panelViewFor(record, all);
    if (view !== null && view.run.consolidator?.id === record.id) {
      out[`${name} · panel section`] = await shown(
        crId,
        <PanelSection
          run={view.run}
          revisedBy={view.revisedBy}
          agentNameOf={(member) => member.agentId ?? 'agent'}
        />,
      );
    }
  }
  // The step card of every level step that ran, on its Summary tab and on its Detail tab.
  const steps = new Map<string, { activityType: string; phaseId: string | null }>();
  for (const { record } of cr.records) {
    const contract = contractOf(record);
    if (contract === null || !LEVEL_PANELS.has(contract)) continue;
    steps.set(`${record.activityType}@${record.phaseId ?? 'cr'}`, {
      activityType: record.activityType,
      phaseId: record.phaseId,
    });
  }
  for (const [key, { activityType, phaseId }] of steps) {
    const card = (
      <ActivityDetailPanel
        snapshot={snapshot}
        activityType={activityType}
        phaseId={phaseId}
        apiUrl={STUB_API_URL}
        accessToken={STUB_TOKEN}
      />
    );
    out[`${key} · card`] = await shown(crId, card);
    out[`${key} · card detail`] = await shown(crId, card, () => {
      fireEvent.click(screen.getByTestId('step-tab-detail'));
    });
  }
  return out;
}

for (const { crNumber, legacy, delivery } of capturedWebCrsInBothLayouts()) {
  describe(`web panels on cr-${String(crNumber)}: a legacy record and a delivery-layout one`, () => {
    // Renders every level panel of a whole captured CR twice (cr-17 has 15 records): heavier than
    // the 20 s default under coverage instrumentation on a loaded box, so it carries its own timeout.
    it('every panel shows the same in both layouts', async () => {
      const before = await shownOf(legacy);
      const after = await shownOf(delivery);
      expect(Object.keys(before).length).toBeGreaterThan(0);
      expect(Object.keys(after)).toEqual(Object.keys(before));
      const shownAfter = new Map(Object.entries(after));
      for (const [key, value] of Object.entries(before)) {
        expect(shownAfter.get(key), key).toEqual(value);
      }
    }, 120_000);
  });
}
