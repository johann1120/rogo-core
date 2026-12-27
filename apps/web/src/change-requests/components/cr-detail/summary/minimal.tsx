// Layout A · Minimal: each step's summary for the three moments — before it runs, while it
// runs, after it ran — built only from the blocks (blocks.tsx). A function returns null when it
// has nothing worth saying; the Summary then shows one quiet line.

import type { ReactNode } from 'react';

import type { ActivityRecordRow } from '@/change-requests/lib/snapshotTypes';
import { CORRECTED_BY_REVIEWER, correctedByReviewer } from '../review/reviewFlowModel';
import { whatItFixed, whoReviewsNext } from '../review/whatItFixed';
import { Forecast, KeyFacts, OpenThing, Outcome, ShortList } from './blocks';
import {
  arr,
  CHECKS_FIRST,
  decisionOf,
  fileChangesOf,
  firstSentence,
  fixesToCheck,
  type Json,
  mustChange,
  out,
  payload,
  reviewBefore,
  type StepContext,
  shapeOf,
  str,
  upstream,
} from './model';

type SummaryContext = StepContext;

type Summary = (ctx: SummaryContext) => ReactNode | null;

interface ActivitySummaries {
  readonly before?: Summary;
  readonly during?: Summary;
  readonly after?: Summary;
}

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${String(n)} ${n === 1 ? one : many}`;

function approved(record: ActivityRecordRow | null): boolean | null {
  const d = decisionOf(record);
  if (d === 'approved') return true;
  if (d === 'rejected') return false;
  const v = payload(record)['verdict'];
  if (v === 'approve') return true;
  if (typeof v === 'string') return false;
  return null;
}

// The phase of the release plan this step's phase runs.
function planPhase(ctx: SummaryContext): Json | null {
  if (ctx.step.phaseNumber === null) return null;
  const plan = upstream(ctx, 'release_planner', 'cr');
  return arr(payload(plan)['phases'])[ctx.step.phaseNumber - 1] ?? null;
}

function phaseCount(ctx: SummaryContext): number {
  const plan = upstream(ctx, 'release_planner', 'cr');
  return arr(payload(plan)['phases']).length || ctx.snapshot.phases.length;
}

// ── reviews: design, detailed design, plan, code ──────────────────────────────────────────

const review: ActivitySummaries = {
  before: (ctx) => {
    // On a later round: what the last round asked to be fixed is what this one checks first.
    const fixed = fixesToCheck(ctx);
    const asked = fixed.length > 0 ? fixed : mustChange(reviewBefore(ctx));
    if (asked.length === 0) return null;
    return (
      <Forecast>
        <ShortList title={CHECKS_FIRST} items={asked.map((line) => firstSentence(line) ?? line)} />
      </Forecast>
    );
  },
  after: ({ record, snapshot }) => {
    if (record !== null && correctedByReviewer(record)) {
      return (
        <>
          <Outcome tone="neutral" sub={whoReviewsNext(record, snapshot)}>
            {CORRECTED_BY_REVIEWER}
          </Outcome>
          <ShortList
            title="What the reviewer fixed"
            items={whatItFixed(record, snapshot).map((line) => firstSentence(line) ?? line)}
          />
        </>
      );
    }
    const ok = approved(record);
    const p = payload(record);
    const mustFix = mustChange(record);
    const conditions = arr(p['conditions']);
    if (ok === null) return null;
    return (
      <>
        {ok ? (
          <Outcome tone="good">Approved</Outcome>
        ) : (
          <Outcome tone="bad">Sent back: {plural(mustFix.length, 'thing')} must change</Outcome>
        )}
        <ShortList
          title="Must change"
          tone="bad"
          items={mustFix.map((line) => firstSentence(line) ?? line)}
        />
        <ShortList
          title="Conditions for later"
          tone="warn"
          items={conditions.map((c) => firstSentence(str(c['text']) ?? str(c['condition'])) ?? '')}
        />
      </>
    );
  },
};

// ── the summaries, by activity ────────────────────────────────────────────────────────────

const BY_ACTIVITY: ReadonlyMap<string, ActivitySummaries> = new Map(
  Object.entries({
    design_triage: {
      after: ({ record }) => {
        const o = out(record);
        const p = payload(record);
        const depth = str(o['depth']);
        const forYou = arr((p['questions'] as Json | undefined)?.['forRequester']);
        const risks = arr(p['risks']);
        if (depth === null) return null;
        return (
          <>
            <Outcome
              tone="good"
              sub={firstSentence(str(arr<string>((p['verdict'] as Json)['reason'])[0]))}
              subFromAgent
            >
              Needs a {depth} design
            </Outcome>
            <ShortList
              title="Questions for you"
              tone="warn"
              items={forYou.map((q) => str(q['question']) ?? str(q['text']) ?? '')}
            />
            <ShortList
              title="Biggest risks"
              tone="warn"
              max={3}
              items={risks.map((r) => firstSentence(str(r['risk'])) ?? '')}
            />
          </>
        );
      },
    },

    solution_architect: {
      before: (ctx) => {
        const triage = upstream(ctx, 'design_triage');
        const mustCover = arr(payload(triage)['mustCover']);
        if (mustCover.length === 0) return null;
        return (
          <Forecast>
            <ShortList
              title="The design must settle"
              items={mustCover.map((m) => firstSentence(str(m['text']) ?? str(m['what'])) ?? '')}
            />
          </Forecast>
        );
      },
      after: ({ record }) => {
        const p = payload(record);
        const approach = arr<string>((p['approach'] as Json | undefined)?.['summary']);
        const components = arr(p['components']);
        const notAddressed = arr(p['notAddressed']);
        if (components.length === 0 && approach.length === 0) return null;
        return (
          <>
            <Outcome tone="good" sub={approach.slice(0, 2).join(' ')} subFromAgent>
              Design ready: {plural(components.length, 'part')}
            </Outcome>
            <ShortList
              title="What gets built"
              items={components.map((c) => str(c['name']) ?? '')}
            />
            <ShortList
              title="Not covered"
              tone="warn"
              items={notAddressed.map((n) => str(n['requirement']) ?? str(n['id']) ?? '')}
            />
          </>
        );
      },
    },

    detailed_design: {
      before: (ctx) => {
        const sa = upstream(ctx, 'solution_architect');
        const components = arr(payload(sa)['components']);
        if (components.length === 0) return null;
        return (
          <Forecast>
            <ShortList
              title="Parts to turn into files"
              items={components.map((c) => str(c['name']) ?? '')}
            />
          </Forecast>
        );
      },
      after: ({ record }) => {
        const p = payload(record);
        const files = arr(p['files']);
        if (files.length === 0) return null;
        const by = (s: string): number => files.filter((f) => f['status'] === s).length;
        return (
          <>
            <Outcome tone="good" sub={firstSentence(str(p['summary']))} subFromAgent>
              {plural(files.length, 'file')} to change
            </Outcome>
            {(by('new') > 0 || by('removed') > 0) && (
              <KeyFacts
                items={[
                  { label: 'Changed', value: by('existing') },
                  { label: 'New', value: by('new') },
                  { label: 'Removed', value: by('removed') },
                ]}
              />
            )}
          </>
        );
      },
    },

    release_planner: {
      after: ({ record }) => {
        const p = payload(record);
        const phases = arr(p['phases']);
        const deviations = arr(p['deviations']);
        if (phases.length === 0) return null;
        return (
          <>
            <Outcome tone="good" sub={firstSentence(str(p['summary']))} subFromAgent>
              {plural(phases.length, 'phase')}
            </Outcome>
            {phases.length > 1 && (
              <ShortList
                title="Phases"
                max={8}
                items={phases.map((ph, i) => (
                  <>
                    <span className="font-medium">
                      {i + 1}. {str(ph['title'])}
                    </span>
                    {str(ph['delivers']) !== null && (
                      <span className="text-muted-foreground">
                        {' '}
                        — {firstSentence(str(ph['delivers']))}
                      </span>
                    )}
                  </>
                ))}
              />
            )}
            <ShortList
              title="Differs from the triage"
              tone="warn"
              items={deviations.map((d) => firstSentence(str(d['why']) ?? str(d['text'])) ?? '')}
            />
          </>
        );
      },
    },

    phase_planner: {
      before: (ctx) => {
        const ph = planPhase(ctx);
        if (ph === null) return null;
        return (
          <Forecast>
            <Outcome
              tone="neutral"
              sub={firstSentence(str(ph['delivers']))}
              testId="summary-forecast"
            >
              {str(ph['title'])}
            </Outcome>
          </Forecast>
        );
      },
      after: (ctx) => {
        const ph = planPhase(ctx);
        const n = ctx.step.phaseNumber;
        if (n === null) return null;
        return (
          <Outcome tone="good" sub={firstSentence(str(ph?.['delivers']))}>
            Phase {n} of {phaseCount(ctx)}
            {ph !== null && <>: {str(ph['title'])}</>}
          </Outcome>
        );
      },
    },

    developer: {
      before: (ctx) => {
        const ph = planPhase(ctx);
        const files = arr(ph?.['files']);
        const specs = arr(ph?.['steps']).flatMap((s) =>
          arr<string>((s['verifiedBy'] as Json | undefined)?.['specs']),
        );
        if (files.length === 0 && specs.length === 0) return null;
        return (
          <Forecast>
            <ShortList
              title="Files expected to change"
              max={8}
              items={files.map((f) => (
                <>
                  <span className="font-mono text-xs">{str(f['path'])}</span>
                  {f['status'] === 'new' && <span className="text-muted-foreground"> (new)</span>}
                </>
              ))}
            />
            <ShortList
              title="Tests to write"
              items={specs.map((s) => (
                <span key={s} className="font-mono text-xs">
                  {s}
                </span>
              ))}
            />
          </Forecast>
        );
      },
      after: (ctx) => {
        const changes = arr(fileChangesOf(ctx.record));
        if (changes.length === 0) return null;
        const tests = changes.filter((c) => c['isTest'] === true).length;
        // Set against the forecast: the files the plan expected, and the ones it didn't.
        const planned = new Set(arr(planPhase(ctx)?.['files']).map((f) => str(f['path'])));
        const unplanned =
          planned.size === 0 ? [] : changes.filter((c) => !planned.has(str(c['filePath'])));
        return (
          <>
            <Outcome
              tone="good"
              sub={firstSentence(str(payload(ctx.record)['summary']))}
              subFromAgent
            >
              Changed {plural(changes.length, 'file')}
            </Outcome>
            <ShortList
              title="Files"
              items={changes.map((c) => (
                <>
                  <span className="font-mono text-xs">{str(c['filePath'])}</span>
                  <span className="text-muted-foreground">
                    {' '}
                    — {firstSentence(str(c['summary']))}
                  </span>
                </>
              ))}
            />
            {unplanned.length > 0 && (
              <ShortList
                title="Not in the plan"
                tone="warn"
                items={unplanned.map((c) => (
                  <span key={str(c['filePath']) ?? ''} className="font-mono text-xs">
                    {str(c['filePath'])}
                  </span>
                ))}
              />
            )}
            {tests === 0 && (
              <ShortList title="Tests" tone="warn" items={['No tests were written']} />
            )}
          </>
        );
      },
    },

    local_verification: {
      after: ({ record }) => {
        const checks = arr(out(record)['checks']);
        if (checks.length === 0) return null;
        const failed = checks.filter((c) => c['ok'] !== true);
        return (
          <>
            {failed.length === 0 ? (
              <Outcome tone="good">All {plural(checks.length, 'check')} passed</Outcome>
            ) : (
              <Outcome tone="bad">
                {failed.length} of {plural(checks.length, 'check')} failed
              </Outcome>
            )}
            <ShortList title="Failed" tone="bad" items={failed.map((c) => str(c['name']) ?? '')} />
          </>
        );
      },
    },

    remote_ci: {
      after: ({ record }) => {
        if (shapeOf(record) === 'auto_approved') {
          return <Outcome tone="neutral">Skipped: no CI is set up</Outcome>;
        }
        const ok = approved(record);
        if (ok === null) return null;
        return <Outcome tone={ok ? 'good' : 'bad'}>{ok ? 'CI passed' : 'CI failed'}</Outcome>;
      },
    },

    phase_committer: {
      after: ({ record }) => {
        const o = out(record);
        // Rogo's own records under _rogo/ are not the change's files.
        const files = arr((o['scopeVerdict'] as Json | undefined)?.['files']).filter(
          (f) => !(str(f['path']) ?? '').startsWith('_rogo/'),
        );
        // "unclaimed" is a repo with no code map — nothing was promised, so nothing is outside.
        const outside = files.filter(
          (f) => f['status'] === 'out-of-scope' && f['area'] !== 'unclaimed',
        );
        if (typeof o['committed'] !== 'boolean') return null;
        let saved = 'Work saved';
        if (!o['committed']) saved = 'Nothing to save';
        else if (files.length > 0) saved = `Saved ${plural(files.length, 'file')}`;
        return (
          <>
            <Outcome tone="good">{saved}</Outcome>
            <ShortList
              title="Outside the planned areas"
              tone="warn"
              items={outside.map((f) => (
                <span key={str(f['path']) ?? ''} className="font-mono text-xs">
                  {str(f['path'])}
                </span>
              ))}
            />
          </>
        );
      },
    },

    phase_closer: {
      after: (ctx) =>
        ctx.step.phaseNumber === null ? null : (
          <Outcome tone="good">
            Phase {ctx.step.phaseNumber} of {phaseCount(ctx)} done
          </Outcome>
        ),
    },

    test_determination: {
      after: ({ record }) => {
        const p = payload(record);
        const cases = arr(p['cases']);
        const why = firstSentence(str(p['summary']));
        if (cases.length === 0 && why === null) return null;
        const of = (action: string) => cases.filter((c) => c['action'] === action);
        const added = of('add');
        const strengthened = of('strengthen');
        const reused = of('reuse');
        const nonTest = of('non_test');
        const counts = [
          added.length > 0 ? plural(added.length, 'new test') : null,
          strengthened.length > 0 ? `${String(strengthened.length)} strengthened` : null,
          reused.length > 0 ? `${String(reused.length)} already covered` : null,
          nonTest.length > 0 ? `${String(nonTest.length)} shown without a test` : null,
        ].filter((part): part is string => part !== null);
        const changes = added.length + strengthened.length > 0;
        const covered = counts.join(', ');
        const none = covered === '' ? 'No new tests needed' : `No new tests needed: ${covered}`;
        const headline = changes ? covered : none;
        const named = (c: Json, detail: string | null) => {
          const title = str(c['title']) ?? str(c['expected']) ?? '';
          return detail === null ? title : `${title}: ${detail}`;
        };
        return (
          <>
            <Outcome tone="good" sub={why} subFromAgent>
              {headline}
            </Outcome>
            <ShortList
              title="New tests"
              items={added.map((c) => (
                <>
                  {named(c, null)} <span className="text-muted-foreground">{str(c['spec'])}</span>
                </>
              ))}
            />
            <ShortList
              title="Strengthened"
              items={strengthened.map((c) => named(c, firstSentence(str(c['assertion']))))}
            />
            <ShortList
              title="Shown without a test"
              items={nonTest.map((c) => firstSentence(str(c['how'])) ?? str(c['expected']) ?? '')}
            />
          </>
        );
      },
    },
    cr_reviewer: {
      after: ({ record }) => {
        const ok = approved(record);
        const issues = mustChange(record);
        if (ok === null) return null;
        return (
          <>
            {ok ? (
              <Outcome tone="good">Approved for merge</Outcome>
            ) : (
              <Outcome tone="bad">Merge blocked: {plural(issues.length, 'issue')}</Outcome>
            )}
            <ShortList
              title="Must fix"
              tone="bad"
              items={issues.map((line) => firstSentence(line) ?? line)}
            />
          </>
        );
      },
    },

    preview_deploy: {
      after: ({ record }) => {
        const url = str(out(record)['previewUrl']);
        // A skip says why (`skipped`, preview-deploy.ts); a record that says neither, nothing.
        if (url === null && str(out(record)['skipped']) === null) return null;
        return url === null ? (
          <Outcome tone="neutral">Skipped: no preview is set up</Outcome>
        ) : (
          // The preview's address as the page links it (PreviewDeployPanel): an inline link.
          <Outcome
            tone="good"
            sub={
              <a href={url} target="_blank" rel="noreferrer" className="text-accent underline">
                {url}
              </a>
            }
          >
            Ready to try
          </Outcome>
        );
      },
    },

    integration_review: {
      before: (ctx) => {
        const sa = upstream(ctx, 'solution_architect', 'cr');
        const checks = arr(payload(sa)['verification']);
        if (checks.length === 0) return null;
        return (
          <Forecast>
            <ShortList
              title="What to try"
              items={checks.map(
                (v) => firstSentence(str(v['how']) ?? str(v['what']) ?? str(v['text'])) ?? '',
              )}
            />
          </Forecast>
        );
      },
      after: ({ record }) => {
        const o = out(record);
        if (str(o['outcome']) === null) return null;
        const ok = o['outcome'] === 'approved';
        return (
          <Outcome tone={ok ? 'good' : 'bad'} sub={str(o['comments'])}>
            {ok ? 'Approved' : 'Rejected'}
          </Outcome>
        );
      },
    },

    cr_closer: {
      after: ({ record }) => {
        const o = out(record);
        const pr = str(o['prUrl']);
        if (pr === null && o['merged'] !== true) return null;
        return (
          <>
            <Outcome tone={o['merged'] === true ? 'good' : 'neutral'}>
              {o['merged'] === true ? 'Merged' : 'Pull request open, not merged yet'}
            </Outcome>
            {pr !== null && <OpenThing href={pr}>Open the pull request</OpenThing>}
          </>
        );
      },
    },
  } satisfies Record<string, ActivitySummaries>),
);

function summariesFor(activityType: string): ActivitySummaries {
  const own = BY_ACTIVITY.get(activityType);
  if (own !== undefined) return own;
  if (/(^|_)review_l\d$/.test(activityType) || activityType.startsWith('code_review'))
    return review;
  return {};
}

export function summaryFor(
  moment: 'before' | 'during' | 'after',
  ctx: SummaryContext,
): ReactNode | null {
  const own = summariesFor(ctx.step.activityType);
  switch (moment) {
    case 'before': {
      return own.before?.(ctx) ?? null;
    }
    case 'during': {
      return own.during?.(ctx) ?? null;
    }
    case 'after': {
      return own.after?.(ctx) ?? null;
    }
  }
}
