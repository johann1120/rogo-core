import type {
  InFlightHistoryItem,
  InFlightReadyWorkItem,
  ProductWorkSummary,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import {
  cr,
  header,
  intake,
  minutesAgo,
  REPO_MVP,
  TREES,
  uid,
} from '../features/in-flight/__fixtures__/inFlightView';
import {
  type DeliveryItem,
  type DeliverySection,
  deliverySections,
  NO_AREA,
  NO_WORK_ITEM,
  type SectionInput,
  sectionIds,
} from './deliverySections';

const WI_A = uid(500),
  WI_B = uid(501);
const VIEW = {
  workItems: {
    [WI_A]: header({ id: WI_A, displayNumber: 'E-1', title: 'Alpha' }),
    [WI_B]: header({ id: WI_B, displayNumber: 'E-2', title: 'Beta' }),
  },
};
const waiting = cr({
  id: uid(601),
  number: 601,
  state: 'yours',
  workItemId: WI_B,
  enteredAt: minutesAgo(10),
  areas: { declared: ['deploy'], changed: [], unclaimed: 0 },
});
const running = cr({
  id: uid(602),
  number: 602,
  state: 'moving',
  workItemId: WI_A,
  enteredAt: minutesAgo(50),
  areas: { declared: ['workflow', 'deploy'], changed: [], unclaimed: 0 },
});
const designedOnly = cr({
  id: uid(603),
  number: 603,
  state: 'queued',
  workItemId: WI_A,
  enteredAt: minutesAgo(40),
  areas: { declared: [], designed: ['deploy'], changed: [], unclaimed: 0 },
});
const noArea = cr({ id: uid(604), number: 604, state: 'paused', enteredAt: minutesAgo(5) });
const anIntake = intake({ id: uid(605), workItemId: WI_B, state: 'yours' });
const ready: InFlightReadyWorkItem = {
  type: 'work_item_ready',
  id: uid(606),
  number: 606,
  displayNumber: 'RQ-606',
  title: 'Ready to close',
  state: 'yours',
  workItemId: uid(606),
  since: minutesAgo(1),
  href: '/work-items?item=RQ-606',
};
const finished: InFlightHistoryItem = {
  type: 'change_request',
  id: uid(607),
  number: 607,
  displayNumber: 'CR-607',
  repositoryId: REPO_MVP,
  title: 'Finished',
  status: 'completed',
  workItemId: WI_A,
  state: null,
  outcome: 'merged',
  terminalAt: minutesAgo(2),
  prUrl: null,
  mergeSha: null,
  mergedAt: null,
};
const draft: ProductWorkSummary = {
  id: uid(608),
  kind: 'request',
  displayNumber: 'RQ-608',
  title: 'Draft',
  status: 'todo',
  projects: [],
  updatedAt: minutesAgo(1),
};

const ITEMS: DeliveryItem[] = [waiting, running, designedOnly, noArea, anIntake, ready, finished];

function input(over: Partial<SectionInput>): SectionInput {
  return {
    items: ITEMS,
    drafts: [draft],
    groupBy: 'status',
    view: VIEW,
    functionalAreas: TREES,
    ...over,
  };
}
function shape(sections: readonly DeliverySection[]) {
  return sections.map((section) => [
    section.label,
    section.rows.map((row) => (row.kind === 'item' ? row.item.id : `draft:${row.draft.id}`)),
  ]);
}

describe('deliverySections — Status', () => {
  it('keeps the delivery groups in order, drafts under Up next, Done last', () => {
    const sections = deliverySections(input({ groupBy: 'status' }));
    expect(shape(sections)).toEqual([
      ['Needs you', [waiting.id, anIntake.id, ready.id]],
      ['Running', [running.id, noArea.id]],
      ['Up next', [designedOnly.id, `draft:${draft.id}`]],
      ['Done', [finished.id]],
    ]);
    expect(sections.find((section) => section.stepIns)?.key).toBe('needs_you');
    expect(sections.find((section) => section.drafts)?.key).toBe('up_next');
  });
});

describe('deliverySections — Area', () => {
  it('places a CR under its first declared area, else its designed one; the rest under No area', () => {
    const sections = deliverySections(input({ groupBy: 'area' }));
    const workflow = TREES[0]?.areas.find((area) => area.id === 'workflow')?.name;
    const deploy = TREES[0]?.areas.find((area) => area.id === 'deploy')?.name;
    expect(shape(sections)).toEqual([
      [workflow, [running.id]],
      [deploy, [waiting.id, designedOnly.id]],
      ['No area', [noArea.id, anIntake.id, ready.id]],
      ['No work item', [`draft:${draft.id}`]],
      ['Done', [finished.id]],
    ]);
    expect(sections.map((section) => section.key)).toContain(`${REPO_MVP}:deploy`);
    expect(sections.some((section) => section.stepIns)).toBe(false);
    expect(sections.find((section) => section.drafts)?.key).toBe(NO_WORK_ITEM);
  });
  it('orders area sections by their oldest row', () => {
    const late = cr({
      id: uid(620),
      number: 620,
      enteredAt: minutesAgo(500),
      areas: { declared: ['deploy'], changed: [], unclaimed: 0 },
    });
    const sections = deliverySections(input({ groupBy: 'area', items: [running, late] }));
    expect(sections[0]?.key).toBe(`${REPO_MVP}:deploy`);
  });
  it('names an area the code map does not know by its id', () => {
    const unknown = cr({
      id: uid(621),
      number: 621,
      areas: { declared: ['gone'], changed: [], unclaimed: 0 },
    });
    const sections = deliverySections(input({ groupBy: 'area', items: [unknown] }));
    expect(sections[0]?.label).toBe('gone');
  });
});

describe('deliverySections — Work item', () => {
  it('groups by work item, a ready one under its own title, drafts under No work item', () => {
    const sections = deliverySections(input({ groupBy: 'work_item' }));
    expect(shape(sections)).toEqual([
      ['E-1 Alpha', [running.id, designedOnly.id]],
      ['E-2 Beta', [waiting.id, anIntake.id]],
      ['RQ-606 Ready to close', [ready.id]],
      ['No work item', [noArea.id, `draft:${draft.id}`]],
      ['Done', [finished.id]],
    ]);
    expect(sections.find((section) => section.drafts)?.key).toBe(NO_WORK_ITEM);
  });
});

describe('deliverySections — empty and keyboard order', () => {
  it('an empty live list still has Done, and its drafts and step-in slot', () => {
    const status = deliverySections(input({ items: [], groupBy: 'status' }));
    expect(shape(status)).toEqual([
      ['Needs you', []],
      ['Running', []],
      ['Up next', [`draft:${draft.id}`]],
      ['Done', []],
    ]);
    const area = deliverySections(input({ items: [], drafts: [], groupBy: 'area' }));
    expect(area.map((section) => section.key)).toEqual([NO_AREA, NO_WORK_ITEM, 'done']);
  });
  it('steps through the item rows on screen, skipping folded sections and drafts', () => {
    const sections = deliverySections(input({ groupBy: 'status' }));
    expect(sectionIds(sections, new Set(['done']))).toEqual([
      waiting.id,
      anIntake.id,
      ready.id,
      running.id,
      noArea.id,
      designedOnly.id,
    ]);
    expect(sectionIds(sections, new Set(['needs_you', 'running']))).toEqual([
      designedOnly.id,
      finished.id,
    ]);
  });
});

describe('deliverySections — Project', () => {
  it('groups by the repository’s project, else the work item’s, drafts under theirs, by name', () => {
    const P_ONE = uid(701),
      P_TWO = uid(702);
    const view: SectionInput['view'] = {
      workItems: {
        [WI_A]: header({ id: WI_A, displayNumber: 'E-1', title: 'Alpha' }),
        [WI_B]: header({ id: WI_B, displayNumber: 'E-2', title: 'Beta', projectIds: [P_ONE] }),
      },
      repositories: {
        [REPO_MVP]: { id: REPO_MVP, name: 'rogo-mvp', projectId: P_TWO, hasCodeMap: true },
      },
      projects: { [P_ONE]: { id: P_ONE, name: 'visuals' }, [P_TWO]: { id: P_TWO, name: 'core' } },
    };
    const projectDraft = { ...draft, id: uid(609), projects: [{ id: P_ONE, name: 'visuals' }] };
    const sections = deliverySections(
      input({ groupBy: 'project', view, drafts: [draft, projectDraft] }),
    );
    expect(shape(sections)).toEqual([
      ['core', [waiting.id, running.id, designedOnly.id, noArea.id]],
      ['visuals', [anIntake.id, `draft:${projectDraft.id}`]],
      ['No project', [ready.id, `draft:${draft.id}`]],
      ['Done', [finished.id]],
    ]);
  });
});
