// What a step has to say, read once per activity, in one shape every layout can draw:
// the headline, what upstream expects of it, what it actually produced, its documents, the
// plain questions a reader asks of it, and a picture. The layouts (layouts.tsx) are only
// layouts of this; the knowledge of each activity's output lives here and nowhere else.

import type { ActivityRecordRow } from '@/change-requests/lib/snapshotTypes';

import { CORRECTED_BY_REVIEWER, correctedByReviewer } from '../review/reviewFlowModel';
import { whatItFixed, whoReviewsNext } from '../review/whatItFixed';
import type { Tone } from './blocks';
import {
  arr,
  CHECKS_FIRST,
  decisionOf,
  fileChangesOf,
  firstSentence,
  fixesToCheck,
  type Json,
  ledgerOf,
  mustChange,
  out,
  payload,
  renderedDocumentsOf,
  type StepContext,
  shapeOf,
  str,
  summaryOf,
  upstream,
} from './model';

export interface Item {
  // What matches an expected item to an actual one (a path, a check's name); null never matches.
  readonly key: string | null;
  readonly text: string;
  readonly note?: string | null;
  readonly tone?: Tone;
  readonly mono?: boolean;
}

export type Visual =
  | { readonly kind: 'scale'; readonly steps: readonly string[]; readonly at: number }
  | { readonly kind: 'track'; readonly stops: readonly { title: string; sub?: string | null }[] }
  | {
      readonly kind: 'files';
      readonly files: readonly { path: string; op: string; note?: string | null }[];
    }
  | {
      readonly kind: 'areas';
      readonly groups: readonly {
        title: string;
        files: readonly { path: string; op: string; note?: string | null }[];
      }[];
    }
  | { readonly kind: 'checks'; readonly checks: readonly { name: string; ok: boolean | null }[] }
  | { readonly kind: 'dots'; readonly total: number; readonly bad: number; readonly label: string }
  | { readonly kind: 'link'; readonly href: string; readonly label: string }
  | {
      readonly kind: 'design';
      readonly views: readonly DesignView[];
      readonly groups: readonly {
        title: string;
        items: readonly { name: string; isNew: boolean; does: string | null }[];
      }[];
      readonly diagrams: readonly { title: string | null; mermaid: string }[];
    };

// One view of the high-level design, as the architect drew it: before → after rows, a wireframe
// of a screen before and after, or a flow between actors.
export type DesignView =
  | {
      readonly kind: 'before_after';
      readonly title: string;
      readonly why: string | null;
      readonly elements: readonly {
        element: string;
        change: string;
        before: string;
        after: string;
      }[];
    }
  | {
      readonly kind: 'wireframe';
      readonly title: string;
      readonly why: string | null;
      readonly before: readonly WireRegion[];
      readonly after: readonly WireRegion[];
    }
  | {
      readonly kind: 'flow';
      readonly title: string;
      readonly why: string | null;
      readonly actors: readonly string[];
      readonly steps: readonly { from: string; to: string; what: string; change: string }[];
    };

export interface WireRegion {
  readonly label: string;
  readonly change: string;
  readonly layout: string;
  readonly items: readonly { type: string; label: string; change: string; note: string | null }[];
}

export interface Digest {
  readonly headline: string | null;
  readonly sub?: string | null;
  // The sub is the agent's own words from its payload (its summary, its reason), not Rogo's.
  readonly subFromAgent?: boolean;
  readonly tone: Tone;
  // What the step is expected to produce or face, from upstream; known before it runs.
  readonly expectedTitle: string;
  readonly expected: readonly Item[];
  // What it produced.
  readonly actualTitle: string;
  readonly actual: readonly Item[];
  // Things wrong with the result worth a reader's attention.
  readonly warnings: readonly string[];
  readonly docs: readonly { title: string; source: string }[];
  // The deliverable, cut down to what a reader needs: a few short sections. The full document
  // stays one click away (docs).
  readonly brief?: readonly { title: string; items: readonly Item[] }[];
  // A non-technical reader's questions, answered. `before` answers what is known in advance.
  // `aFromAgent`: the answer after the run is the agent's own words from its payload.
  readonly questions: readonly {
    q: string;
    a: string;
    before?: string | null;
    aFromAgent?: boolean;
  }[];
  readonly visual: Visual | null;
  // The same picture, drawn from what is expected — shown greyed before the step runs.
  readonly expectedVisual?: Visual | null;
}

type Ctx = StepContext;

const n = (k: number, one: string, many = `${one}s`): string =>
  `${String(k)} ${k === 1 ? one : many}`;

// A plan or design file's status as a file operation: new is added, removed is deleted.
function opOf(status: unknown): string {
  if (status === 'new') return 'add';
  if (status === 'removed') return 'delete';
  return 'modify';
}

// The same status as a reader's suffix: " (new)", " (removed)", else nothing.
function statusSuffix(status: unknown): string {
  if (status === 'new') return ' (new)';
  if (status === 'removed') return ' (removed)';
  return '';
}

function decision(record: ActivityRecordRow | null): boolean | null {
  const d = decisionOf(record);
  if (d === 'approved') return true;
  if (typeof d === 'string') return false;
  const v = payload(record)['verdict'];
  if (v === 'approve') return true;
  if (typeof v === 'string') return false;
  return null;
}

function planPhase(ctx: Ctx): Json | null {
  if (ctx.step.phaseNumber === null) return null;
  const plan = upstream(ctx, 'release_planner', 'cr');
  return arr(payload(plan)['phases'])[ctx.step.phaseNumber - 1] ?? null;
}

function phaseTotal(ctx: Ctx): number {
  const plan = upstream(ctx, 'release_planner', 'cr');
  return arr(payload(plan)['phases']).length || ctx.snapshot.phases.length;
}

// "Phase 2 of 3", for a phase step.
function phaseOf(ctx: Ctx): string {
  return `Phase ${String(ctx.step.phaseNumber ?? '?')} of ${String(phaseTotal(ctx))}`;
}

function docsOf(
  record: ActivityRecordRow | null,
  order: readonly string[],
  titles: Record<string, string>,
) {
  const rendered = new Map(Object.entries(renderedDocumentsOf(record)));
  const title = new Map(Object.entries(titles));
  return order.flatMap((k) => {
    const source = rendered.get(k);
    return typeof source === 'string' ? [{ title: title.get(k) ?? k, source }] : [];
  });
}

// Files grouped by the functional area they belong to, largest area first.
function byArea(files: readonly Json[], note = false): Visual | null {
  if (files.length === 0) return null;
  const groups = new Map<string, { path: string; op: string; note?: string | null }[]>();
  for (const f of files) {
    const area = arr<string>(f['areas'])[0] ?? 'other';
    groups.set(area, [
      ...(groups.get(area) ?? []),
      {
        path: str(f['path']) ?? '',
        op: opOf(f['status']),
        note: note ? firstSentence(str(arr<string>(f['change'])[0] ?? null)) : null,
      },
    ]);
  }
  return {
    kind: 'areas',
    groups: [...groups]
      .map(([title, fs]) => ({ title, files: fs }))
      .toSorted((a, b) => b.files.length - a.files.length),
  };
}

// The request in the triage's words (the triage's own, on its own card), else its title.
function requestText(ctx: Ctx): string | null {
  const triage =
    ctx.step.activityType === 'design_triage' ? ctx.record : upstream(ctx, 'design_triage', 'cr');
  return (
    firstSentence(str((payload(triage)['request'] as Json | undefined)?.['restated'])) ??
    str(ctx.snapshot.changeRequest.title)
  );
}

function risksAnswer(risks: readonly Json[]): string {
  if (risks.length === 0) return 'No risks found.';
  return risks.map((r) => firstSentence(str(r['risk']))).join(' ');
}

function needsYou(undecided: boolean, questions: number): string {
  if (undecided) return '';
  return questions === 0 ? 'No.' : `Yes: ${n(questions, 'question')} for you.`;
}

function testedAnswer(tests: number): string {
  return tests === 0 ? 'No tests were written.' : `${n(tests, 'test file')} written.`;
}

function stuckAnswer(extra: readonly Json[]): string {
  if (extra.length === 0) return 'Yes.';
  return `It also changed ${extra.map((c) => str(c['filePath'])).join(', ')}.`;
}

function checksAnswer(total: number, failed: readonly Json[]): string {
  if (total === 0) return '';
  if (failed.length === 0) return 'Yes, all of them.';
  return `No: ${failed.map((c) => str(c['name'])).join(', ')} failed.`;
}

const EMPTY: Omit<Digest, 'headline' | 'tone'> = {
  expectedTitle: 'Expected',
  expected: [],
  actualTitle: 'Result',
  actual: [],
  warnings: [],
  docs: [],
  questions: [],
  visual: null,
};

const DEPTHS = ['minimal', 'light', 'standard', 'full', 'deep'];

function designTriage(ctx: Ctx): Digest {
  const { record } = ctx;
  const o = out(record);
  const p = payload(record);
  const depth = str(o['depth']);
  const reasons = arr<string>((p['verdict'] as Json | undefined)?.['reason']);
  const risks = arr(p['risks']);
  const forYou = arr((p['questions'] as Json | undefined)?.['forRequester']);
  return {
    ...EMPTY,
    headline: depth === null ? null : `Needs a ${depth} design`,
    sub: firstSentence(reasons[0] ?? null),
    subFromAgent: true,
    tone: 'good',
    expectedTitle: 'The request',
    expected: [{ key: null, text: requestText(ctx) ?? '' }],
    actualTitle: 'Why',
    actual: reasons.map((r) => ({ key: null, text: firstSentence(r) ?? r })),
    warnings: forYou.map((q) => `Question for you: ${str(q['question']) ?? str(q['text']) ?? ''}`),
    questions: [
      { q: 'What was asked?', a: requestText(ctx) ?? '', before: requestText(ctx) },
      {
        q: 'How much design does it need?',
        a: depth === null ? '' : `A ${depth} design. ${firstSentence(reasons[0] ?? null) ?? ''}`,
      },
      { q: 'Anything risky?', a: depth === null ? '' : risksAnswer(risks) },
      {
        q: 'Does it need me?',
        a: needsYou(depth === null, forYou.length),
      },
    ],
    visual:
      depth === null
        ? null
        : { kind: 'scale', steps: DEPTHS, at: Math.max(0, DEPTHS.indexOf(depth)) },
  };
}

function solutionArchitect(ctx: Ctx): Digest {
  const { record } = ctx;
  const p = payload(record);
  const triage = upstream(ctx, 'design_triage');
  const mustCover = arr(payload(triage)['mustCover']);
  const components = arr(p['components']);
  const approach = arr<string>((p['approach'] as Json | undefined)?.['summary']);
  const risks = arr(p['risks']);
  const headline = str((p['highLevel'] as Json | undefined)?.['headline']);
  return {
    ...EMPTY,
    headline:
      components.length === 0
        ? null
        : (headline ?? `Design ready: ${n(components.length, 'part')}`),
    sub: null,
    tone: 'good',
    brief: [
      { title: 'Approach', items: approach.slice(0, 3).map((a) => ({ key: null, text: a })) },
      {
        title: 'What gets built',
        items: components.map((c) => ({
          key: null,
          text: `${str(c['name']) ?? ''}${c['change'] === 'new' ? ' (new)' : ''}`,
          note: firstSentence(str(arr<string>(c['responsibility'])[0] ?? null)),
        })),
      },
      {
        title: 'Key decisions',
        items: arr(p['decisions'])
          .slice(0, 3)
          .map((x) => ({ key: null, text: str(x['title']) ?? '' })),
      },
      {
        title: 'Risks',
        items: risks.slice(0, 3).map((r) => ({
          key: null,
          text: firstSentence(str(r['risk'])) ?? '',
          note: str(r['severity']),
          tone: r['severity'] === 'high' ? ('bad' as const) : ('warn' as const),
        })),
      },
    ],
    expectedTitle: 'Works from',
    expected: [
      { key: null, text: requestText(ctx) ?? '' },
      ...(str(out(triage)['depth']) === null
        ? []
        : [{ key: null, text: `A ${str(out(triage)['depth']) ?? ''} design, as the triage set` }]),
      ...mustCover.map((m) => ({
        key: null,
        text: `Must settle: ${firstSentence(str(m['text']) ?? str(m['what'])) ?? ''}`,
      })),
    ],
    actualTitle: 'What gets built',
    actual: components.map((c) => ({
      key: str(c['name']),
      text: str(c['name']) ?? '',
      note: firstSentence(str(c['responsibility'])),
    })),
    warnings: arr(p['notAddressed']).map(
      (x) => `Not covered: ${str(x['requirement']) ?? str(x['id']) ?? ''}`,
    ),
    docs: docsOf(record, ['design.md', 'decisions.md', 'risks.md'], {
      'design.md': 'Read the full design',
      'decisions.md': 'All decisions',
      'risks.md': 'All risks',
    }),
    questions: [
      { q: 'What will change?', a: headline ?? approach[0] ?? '', before: requestText(ctx) },
      { q: 'How?', a: approach.join(' '), aFromAgent: true },
      { q: 'What gets built?', a: components.map((c) => str(c['name'])).join(', ') },
      { q: 'Anything risky?', a: components.length === 0 ? '' : risksAnswer(risks) },
    ],
    visual:
      components.length === 0
        ? null
        : {
            kind: 'design',
            views: arr((p['highLevel'] as Json | undefined)?.['views']).map((v) =>
              designView(v, components),
            ),
            groups: [...groupBy(components)].map(([title, cs]) => ({
              title: title === 'unmapped' ? 'Outside the mapped areas' : title,
              items: cs.map((c) => ({
                name: str(c['name']) ?? '',
                isNew: c['change'] === 'new',
                does: firstSentence(str(arr<string>(c['responsibility'])[0] ?? null)),
              })),
            })),
            diagrams: arr((p['approach'] as Json | undefined)?.['diagrams']).map((x) => ({
              title: str(x['title']),
              mermaid: str(x['mermaid']) ?? '',
            })),
          },
  };
}

function wireRegions(rs: unknown): WireRegion[] {
  return arr(rs).map((r) => ({
    label: str(r['label']) ?? '',
    change: str(r['change']) ?? 'unchanged',
    layout: str(r['layout']) ?? 'column',
    items: arr(r['items']).map((i) => ({
      type: str(i['type']) ?? 'text',
      label: str(i['label']) ?? '',
      change: str(i['change']) ?? 'unchanged',
      note: str(i['note']),
    })),
  }));
}

// One view of the high-level design as the architect wrote it: a wireframe, a flow, else
// before → after rows. The design names its parts P1, P2…; a reader knows them by name.
function designView(v: Json, components: readonly Json[]): DesignView {
  const title = str(v['title']) ?? '';
  const why = str(v['why']);
  const named = (x: unknown): string => {
    const k = str(x) ?? '';
    return str(components.find((c) => c['key'] === k)?.['name']) ?? k;
  };
  if (v['kind'] === 'wireframe') {
    return {
      kind: 'wireframe',
      title,
      why,
      before: wireRegions(v['before']),
      after: wireRegions(v['after']),
    };
  }
  if (v['kind'] === 'flow') {
    return {
      kind: 'flow',
      title,
      why,
      actors: arr<string>(v['actors']).map((a) => named(a)),
      steps: arr(v['steps']).map((st) => ({
        from: named(st['from']),
        to: named(st['to']),
        what: str(st['what']) ?? '',
        change: str(st['change']) ?? 'unchanged',
      })),
    };
  }
  return {
    kind: 'before_after',
    title,
    why,
    elements: arr(v['elements']).map((e) => ({
      element: str(e['element']) ?? '',
      change: str(e['change']) ?? 'unchanged',
      before: str(e['before']) ?? '',
      after: str(e['after']) ?? '',
    })),
  };
}

function groupBy(components: readonly Json[]): Map<string, Json[]> {
  const m = new Map<string, Json[]>();
  for (const c of components) {
    const area = arr<string>(c['areas'])[0] ?? 'other';
    m.set(area, [...(m.get(area) ?? []), c]);
  }
  return m;
}

function detailedDesign(ctx: Ctx): Digest {
  const { record } = ctx;
  const p = payload(record);
  const files = arr(p['files']);
  const sa = upstream(ctx, 'solution_architect');
  const components = arr(payload(sa)['components']);
  return {
    ...EMPTY,
    headline: files.length === 0 ? null : `${n(files.length, 'file')} to change`,
    sub: firstSentence(str(p['summary'])),
    subFromAgent: true,
    tone: 'good',
    expectedTitle: 'Parts to turn into files',
    expected: components.map((c) => ({ key: null, text: str(c['name']) ?? '' })),
    actualTitle: 'Files',
    actual: files.map((f) => ({
      key: str(f['path']),
      text: str(f['path']) ?? '',
      mono: true,
      note: firstSentence(str(f['change'])),
    })),
    brief: [
      {
        title: 'Files',
        items: files.map((f) => ({
          key: null,
          text: `${str(f['path']) ?? ''}${statusSuffix(f['status'])}`,
          mono: true,
          note: firstSentence(str(arr<string>(f['change'])[0] ?? null)),
        })),
      },
    ],
    docs: docsOf(record, ['detailed-design.md'], {
      'detailed-design.md': 'Read the full detailed design',
    }),
    questions: [
      {
        q: 'Exactly what changes?',
        a: str(p['summary']) ?? '',
        aFromAgent: true,
        before:
          components.length === 0
            ? null
            : `The ${n(components.length, 'part')} of the approved design, file by file.`,
      },
      { q: 'Which files?', a: files.map((f) => str(f['path'])).join(', ') },
    ],
    visual: byArea(files, true),
  };
}

function releasePlanner(ctx: Ctx): Digest {
  const { record } = ctx;
  const p = payload(record);
  const phases = arr(p['phases']);
  const dd = upstream(ctx, 'detailed_design');
  const ddFiles = arr(payload(dd)['files']);
  return {
    ...EMPTY,
    headline: phases.length === 0 ? null : n(phases.length, 'phase'),
    sub: firstSentence(str(p['summary'])),
    subFromAgent: true,
    tone: 'good',
    expectedTitle: 'Files to place into phases',
    expected: ddFiles.map((f) => ({ key: str(f['path']), text: str(f['path']) ?? '', mono: true })),
    actualTitle: 'Phases',
    actual: phases.map((ph, i) => ({
      key: null,
      text: `${String(i + 1)}. ${str(ph['title']) ?? ''}`,
      note: firstSentence(str(ph['delivers'])),
    })),
    warnings: arr(p['deviations']).map(
      (d) => `Differs from the triage: ${firstSentence(str(d['why']) ?? str(d['text'])) ?? ''}`,
    ),
    questions: [
      {
        q: 'How will it ship?',
        a:
          phases.length === 0
            ? ''
            : `In ${n(phases.length, 'phase')}. ${firstSentence(str(p['summary'])) ?? ''}`,
        before: ddFiles.length === 0 ? null : `${n(ddFiles.length, 'file')} to place into phases.`,
      },
      ...phases.map((ph, i) => ({
        q: `Phase ${String(i + 1)}?`,
        a: `${str(ph['title']) ?? ''}: ${firstSentence(str(ph['delivers'])) ?? ''}`,
      })),
    ],
    expectedVisual: byArea(ddFiles),
    visual:
      phases.length === 0
        ? null
        : {
            kind: 'track',
            stops: phases.map((ph) => ({
              title: str(ph['title']) ?? '',
              sub: n(arr(ph['steps']).length, 'step'),
            })),
          },
  };
}

function phasePlanner(ctx: Ctx): Digest {
  const ph = planPhase(ctx);
  const steps = arr(ph?.['steps']);
  return {
    ...EMPTY,
    headline: ph === null ? null : `${phaseOf(ctx)}: ${str(ph['title']) ?? ''}`,
    sub: firstSentence(str(ph?.['delivers'])),
    tone: 'good',
    expectedTitle: 'This phase delivers',
    expected: ph === null ? [] : [{ key: null, text: firstSentence(str(ph['delivers'])) ?? '' }],
    actualTitle: 'Order of work',
    actual: steps.map((s, i) => ({
      key: null,
      text: `${String(i + 1)}. ${str(s['title']) ?? ''}`,
      note: firstSentence(str(s['doneMeans'])),
    })),
    questions: [
      {
        q: 'What does this phase deliver?',
        a: str(ph?.['delivers']) ?? '',
        before: str(ph?.['delivers']),
      },
      { q: 'In what order?', a: steps.map((s) => str(s['title'])).join(' → ') },
    ],
    visual:
      steps.length === 0
        ? null
        : { kind: 'track', stops: steps.map((s) => ({ title: str(s['title']) ?? '' })) },
  };
}

function developer(ctx: Ctx): Digest {
  const changes = arr(fileChangesOf(ctx.record));
  const ph = planPhase(ctx);
  const planned = arr(ph?.['files']);
  const tests = changes.filter((c) => c['isTest'] === true).length;
  const plannedPaths = new Set(planned.map((f) => str(f['path'])));
  const extra =
    plannedPaths.size === 0 ? [] : changes.filter((c) => !plannedPaths.has(str(c['filePath'])));
  return {
    ...EMPTY,
    headline: changes.length === 0 ? null : `Changed ${n(changes.length, 'file')}`,
    sub: firstSentence(str(payload(ctx.record)['summary'])),
    subFromAgent: true,
    tone: 'good',
    expectedTitle: 'Files expected to change',
    expected: planned.map((f) => ({ key: str(f['path']), text: str(f['path']) ?? '', mono: true })),
    actualTitle: 'Files changed',
    actual: changes.map((c) => ({
      key: str(c['filePath']),
      text: str(c['filePath']) ?? '',
      mono: true,
      note: firstSentence(str(c['summary'])),
    })),
    warnings: [
      ...(changes.length > 0 && tests === 0 ? ['No tests were written'] : []),
      ...extra.map((c) => `Not in the plan: ${str(c['filePath']) ?? ''}`),
    ],
    questions: [
      {
        q: 'What changed?',
        a: str(payload(ctx.record)['summary']) ?? '',
        aFromAgent: true,
        before:
          planned.length === 0
            ? null
            : `${n(planned.length, 'file')} planned: ${planned.map((f) => str(f['path'])).join(', ')}`,
      },
      { q: 'Is it tested?', a: changes.length === 0 ? '' : testedAnswer(tests) },
      {
        q: 'Did it stick to the plan?',
        a: plannedPaths.size === 0 || changes.length === 0 ? '' : stuckAnswer(extra),
      },
    ],
    visual:
      changes.length === 0
        ? null
        : {
            kind: 'files',
            files: changes.map((c) => ({
              path: str(c['filePath']) ?? '',
              op: str(c['operation']) ?? 'modify',
              note: firstSentence(str(c['summary'])),
            })),
          },
    expectedVisual:
      planned.length === 0
        ? null
        : {
            kind: 'files',
            files: planned.map((f) => ({ path: str(f['path']) ?? '', op: opOf(f['status']) })),
          },
  };
}

const PRODUCER: [RegExp, string][] = [
  [/^design_review/, 'solution_architect'],
  [/^detailed_design_review/, 'detailed_design'],
  [/^plan_review/, 'release_planner'],
  [/^code_review/, 'developer'],
  [/^cr_reviewer$/, 'developer'],
];

// What a review reads, in a reader's words.
function reviewedThing(producerType: string | null): string {
  if (producerType === 'developer') return 'the code';
  if (producerType === 'release_planner') return 'the plan';
  return 'the design';
}

function reviewHeadline(ok: boolean | null, isFinal: boolean, mustFix: number): string | null {
  if (ok === null) return null;
  if (!ok) return `Sent back: ${n(mustFix, 'thing')} must change`;
  return isFinal ? 'Approved for merge' : 'Approved';
}

function reviewAnswer(ok: boolean | null, mustFix: number): string {
  if (ok === null) return '';
  return ok ? 'Yes, approved.' : `No: ${n(mustFix, 'thing')} must change.`;
}

function corrected(record: ActivityRecordRow, ctx: Ctx, what: string): Digest {
  const next = whoReviewsNext(record, ctx.snapshot);
  return {
    ...simple(CORRECTED_BY_REVIEWER, 'neutral'),
    sub: next,
    actualTitle: 'What the reviewer fixed',
    actual: whatItFixed(record, ctx.snapshot).map((text) => ({ key: null, text })),
    questions: [{ q: `Is ${what} good?`, a: `Not decided: the reviewer fixed it. ${next}` }],
  };
}

function reviewExpects(
  toCheck: readonly string[],
  obligations: readonly Json[],
  what: string,
): Pick<Digest, 'expectedTitle' | 'expected' | 'expectedVisual'> {
  if (toCheck.length > 0) {
    return {
      expectedTitle: CHECKS_FIRST,
      expected: toCheck.map((text) => ({ key: null, text })),
      expectedVisual: null,
    };
  }
  return {
    expectedTitle: `Will check ${what} against`,
    expected: obligations.map((o) => ({
      key: str(o['id']),
      text: str(o['title']) ?? str(o['text']) ?? '',
    })),
    expectedVisual:
      obligations.length === 0
        ? null
        : { kind: 'dots', total: obligations.length, bad: 0, label: 'points to check' },
  };
}

function review(ctx: Ctx): Digest {
  const { step, record } = ctx;
  const p = payload(record);
  const ok = decision(record);
  const producerType = PRODUCER.find(([re]) => re.test(step.activityType))?.[1] ?? null;
  const producer = producerType === null ? null : upstream(ctx, producerType);
  const obligations = arr(ledgerOf(producer)?.obligations);
  const mustFix = mustChange(record);
  const said = arr<unknown>(p['comments']).filter((c): c is string => typeof c === 'string');
  const what = reviewedThing(producerType);
  if (record !== null && correctedByReviewer(record)) return corrected(record, ctx, what);
  const author = producerType === 'developer' ? 'developer' : 'author';
  return {
    ...EMPTY,
    headline: reviewHeadline(ok, step.activityType === 'cr_reviewer', mustFix.length),
    sub: firstSentence(said[0] ?? str(p['summary'])),
    subFromAgent: true,
    tone: ok === false ? 'bad' : 'good',
    ...reviewExpects(record?.completedAt == null ? fixesToCheck(ctx) : [], obligations, what),
    actualTitle: ok === false ? 'Must change' : 'What the reviewer said',
    actual:
      ok === false
        ? mustFix.map((line) => ({
            key: null,
            text: firstSentence(line) ?? line,
            tone: 'bad' as const,
          }))
        : said.map((s) => ({ key: null, text: s })),
    questions: [
      {
        q: `Is ${what} good?`,
        a: reviewAnswer(ok, mustFix.length),
        before:
          obligations.length === 0
            ? null
            : `It will check ${n(obligations.length, 'point')} the ${author} committed to.`,
      },
      {
        q: 'What did it check?',
        a: ok === null || obligations.length === 0 ? '' : `${n(obligations.length, 'point')}.`,
      },
    ],
    visual:
      obligations.length === 0 || ok === null
        ? null
        : {
            kind: 'dots',
            total: obligations.length,
            bad: ok ? 0 : mustFix.length,
            label: ok ? 'all points hold' : 'points that failed',
          },
  };
}

function checksHeadline(total: number, failed: number): string | null {
  if (total === 0) return null;
  if (failed === 0) return `All ${n(total, 'check')} passed`;
  return `${String(failed)} of ${n(total, 'check')} failed`;
}

function localVerification(ctx: Ctx): Digest {
  const checks = arr(out(ctx.record)['checks']);
  // Before a run: the checks the last run of this step anywhere in the CR ran.
  const prior = arr(out(ctx.step.records.at(-1) ?? null)['checks']);
  const failed = checks.filter((c) => c['ok'] !== true);
  return {
    ...EMPTY,
    headline: checksHeadline(checks.length, failed.length),
    tone: failed.length > 0 ? 'bad' : 'good',
    expectedTitle: 'Checks to run',
    expected: prior.map((c) => ({ key: str(c['name']), text: str(c['name']) ?? '' })),
    actualTitle: 'Checks',
    actual: checks.map((c) => ({
      key: str(c['name']),
      text: str(c['name']) ?? '',
      tone: c['ok'] === true ? ('good' as const) : ('bad' as const),
    })),
    questions: [
      {
        q: 'Do the tests pass?',
        a: checksAnswer(checks.length, failed),
        before:
          prior.length === 0 ? null : `It will run ${prior.map((c) => str(c['name'])).join(', ')}.`,
      },
    ],
    visual:
      checks.length === 0
        ? null
        : {
            kind: 'checks',
            checks: checks.map((c) => ({ name: str(c['name']) ?? '', ok: c['ok'] === true })),
          },
    expectedVisual:
      prior.length === 0
        ? null
        : { kind: 'checks', checks: prior.map((c) => ({ name: str(c['name']) ?? '', ok: null })) },
  };
}

function simple(
  headline: string | null,
  tone: Tone,
  q?: { q: string; a: string; before?: string | null },
  visual: Visual | null = null,
): Digest {
  return { ...EMPTY, headline, tone, questions: q === undefined ? [] : [q], visual };
}

function remoteCi({ record }: Ctx): Digest {
  if (shapeOf(record) === 'auto_approved') return simple('Skipped: no CI is set up', 'neutral');
  const ok = decision(record);
  if (ok === null) return simple(null, 'neutral');
  return simple(ok ? 'CI passed' : 'CI failed', ok ? 'good' : 'bad');
}

function phaseCloser(ctx: Ctx): Digest {
  // Outside a known phase there is no "Phase ? of 0 done" to claim.
  if (ctx.step.phaseNumber === null || ctx.record === null) return simple(null, 'neutral');
  const total = phaseTotal(ctx);
  const at = ctx.step.phaseNumber;
  return simple(`${phaseOf(ctx)} done`, 'good', undefined, {
    kind: 'track',
    stops: Array.from({ length: total }, (_, i) => ({
      title: `Phase ${String(i + 1)}`,
      sub: i + 1 <= at ? 'done' : null,
    })),
  });
}

function previewDeploy({ record }: Ctx): Digest {
  const url = str(out(record)['previewUrl']);
  if (url === null) {
    // A skip says why (`skipped`, preview-deploy.ts): no deploy file is no preview set up.
    const skipped = str(out(record)['skipped']);
    return skipped === null
      ? simple(null, 'neutral')
      : { ...simple('Skipped: no preview is set up', 'neutral'), sub: skipped };
  }
  return simple(
    'Ready to try',
    'good',
    { q: 'Where can I try it?', a: url },
    { kind: 'link', href: url, label: url },
  );
}

function integrationReview({ record }: Ctx): Digest {
  const o = out(record);
  const ok = o['outcome'] === 'approved';
  const decided = record !== null && o['outcome'] != null;
  let headline: string | null = null;
  if (decided) headline = ok ? 'Approved' : 'Rejected';
  return { ...simple(headline, ok ? 'good' : 'bad'), sub: str(o['comments']) };
}

function crCloser({ record }: Ctx): Digest {
  const o = out(record);
  const pr = str(o['prUrl']);
  const merged = o['merged'] === true;
  let headline: string | null = null;
  if (merged) headline = 'Merged';
  else if (pr !== null) headline = 'Pull request open, not merged yet';
  return simple(
    headline,
    merged ? 'good' : 'neutral',
    undefined,
    pr === null ? null : { kind: 'link', href: pr, label: 'Open the pull request' },
  );
}

const BY_ACTIVITY: ReadonlyMap<string, (ctx: Ctx) => Digest> = new Map([
  ['design_triage', designTriage],
  ['solution_architect', solutionArchitect],
  ['detailed_design', detailedDesign],
  ['release_planner', releasePlanner],
  ['phase_planner', phasePlanner],
  ['developer', developer],
  ['local_verification', localVerification],
  ['remote_ci', remoteCi],
  ['phase_closer', phaseCloser],
  ['preview_deploy', previewDeploy],
  ['integration_review', integrationReview],
  ['cr_closer', crCloser],
]);

export function digestOf(ctx: Ctx): Digest {
  return cleaned(rawDigestOf(ctx));
}

function rawDigestOf(ctx: Ctx): Digest {
  const t = ctx.step.activityType;
  const own = BY_ACTIVITY.get(t);
  if (own !== undefined) return own(ctx);
  if (PRODUCER.some(([re]) => re.test(t))) return review(ctx);
  const o = out(ctx.record);
  if (t === 'phase_committer') {
    if (typeof o['committed'] !== 'boolean') return simple(null, 'neutral');
    return simple(o['committed'] ? 'Work saved' : 'Nothing to save', 'good');
  }
  return simple(firstSentence(str(summaryOf(ctx.record))), 'neutral');
}

// The golden rule, kept in one place: no line renders from an empty field — an item, a warning
// or a brief section with nothing in it, a question with no answer before or after, is dropped.
function blank(text: string | null | undefined): boolean {
  return text == null || text.trim() === '' || /:\s*$/.test(text);
}

function cleaned(d: Digest): Digest {
  const items = (list: readonly Item[]): Item[] =>
    list
      .filter((i) => !blank(i.text))
      .map((i) => (i.note != null && blank(i.note) ? { ...i, note: null } : i));
  return {
    ...d,
    sub: blank(d.sub) ? null : (d.sub ?? null),
    expected: items(d.expected),
    actual: items(d.actual),
    warnings: d.warnings.filter((w) => !blank(w)),
    ...(d.brief !== undefined && {
      brief: d.brief
        .map((b) => ({ ...b, items: items(b.items) }))
        .filter((b) => b.items.length > 0),
    }),
    questions: d.questions
      .map((q) => ({ ...q, before: blank(q.before) ? null : (q.before ?? null) }))
      .filter((q) => !blank(q.a) || q.before !== null),
  };
}
