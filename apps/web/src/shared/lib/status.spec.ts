// The colour vocabulary. These maps are the only place a status becomes a
// class, so the contract worth pinning is the FALLBACK: an unknown status must
// render as neutral muted, never as an empty class string that collapses a
// chip into bare text.

import { describe, expect, it } from 'vitest';

import {
  activityDot,
  attestationChip,
  CR_STATUS_CHIP,
  changeChip,
  changeState,
  crStatusChip,
  crStatusLabel,
  DEFAULT_STATUS_CHIP,
  diffLineClass,
  dotClassOf,
  evidenceCheckChip,
  judgeCallChip,
  NODE_STATE,
  OBLIGATION_NO_ANSWER_CHIP,
  obligationAnswerChip,
  obligationLevelChip,
  readyCheckChip,
  requestKindChip,
  requestKindLabel,
  severityRail,
  sourceChip,
  sourceLabel,
  sourceState,
  subscriptionStateChip,
  UNCLASSIFIED_KIND_CHIP,
  worksAsChip,
} from './status';

describe('crStatusChip', () => {
  it('maps every CR status to a chip', () => {
    for (const status of Object.keys(CR_STATUS_CHIP)) {
      expect(crStatusChip(status)).not.toBe('');
    }
  });

  it('falls back to muted for an unknown status', () => {
    expect(crStatusChip('not_a_status')).toBe(DEFAULT_STATUS_CHIP);
  });

  it('separates the two kinds of blocked', () => {
    // A genuine operator-blocker warns; an open human ticket is merely info.
    expect(crStatusChip('blocked')).not.toBe(crStatusChip('awaiting_human'));
  });
});

// 04-join-any-session: a person stepped into a running step — the pill, its word and the step node.
describe('stepped in', () => {
  it('is a calm info pill reading "stepped in", never the blocked warning', () => {
    expect(crStatusChip('stepped_in')).toBe('bg-info/15 text-info');
    expect(crStatusChip('stepped_in')).not.toBe(crStatusChip('blocked'));
    expect(crStatusLabel('stepped_in')).toBe('stepped in');
  });

  it('has a step node of its own: info ring, no pulse, its own glyph', () => {
    expect(NODE_STATE.stepped_in).toEqual({
      ring: 'border-info',
      dot: 'text-info',
      icon: '‖',
      chip: 'bg-info/15 text-info',
    });
    expect(NODE_STATE.stepped_in.dot).not.toContain('animate-pulse');
    expect(NODE_STATE.stepped_in.icon).not.toBe(NODE_STATE.blocked.icon);
  });
});

describe('crStatusLabel', () => {
  it('renames only the display-only status', () => {
    expect(crStatusLabel('awaiting_human')).toBe('waiting for you');
    expect(crStatusLabel('implementation')).toBe('implementation');
  });
});

// `undefined` is a real value here — a row whose `kind` key is absent — so the
// spec passes it through a typed binding rather than a bare literal.
const unset: string | undefined = undefined;

describe('requestKindChip', () => {
  it('gives each kind its own colour', () => {
    const chips = ['bug', 'feature', 'change', 'chore'].map((k) => requestKindChip(k));
    expect(new Set(chips).size).toBe(4);
  });

  it('treats null, undefined and unknown alike as unclassified', () => {
    expect(requestKindChip(null)).toBe(UNCLASSIFIED_KIND_CHIP);
    expect(requestKindChip(unset)).toBe(UNCLASSIFIED_KIND_CHIP);
    expect(requestKindChip('epic')).toBe(UNCLASSIFIED_KIND_CHIP);
  });
});

describe('requestKindLabel', () => {
  it('renders unclassified as an em-dash, not an empty cell', () => {
    expect(requestKindLabel(null)).toBe('—');
    expect(requestKindLabel(unset)).toBe('—');
    expect(requestKindLabel('bug')).toBe('bug');
  });
});

describe('activityDot', () => {
  it('collapses the synonym pairs onto one colour each', () => {
    expect(activityDot('success')).toBe(activityDot('completed'));
    expect(activityDot('in_progress')).toBe(activityDot('active'));
  });

  it('colours the failure states apart from the rest', () => {
    expect(activityDot('failed')).toBe('text-destructive');
    expect(activityDot('blocked')).toBe('text-warning');
    expect(activityDot('anything-else')).toBe('text-muted-foreground');
  });
});

describe('diffLineClass', () => {
  it('colours additions, removals and hunk headers', () => {
    expect(diffLineClass('+added')).toBe('text-success');
    expect(diffLineClass('-removed')).toBe('text-destructive');
    expect(diffLineClass('@@ -1,2 +1,3 @@')).toBe('text-info');
    expect(diffLineClass(' context')).toBe('');
  });
});

describe('severityRail', () => {
  it('rails blockers and errors identically', () => {
    expect(severityRail('blocker')).toBe(severityRail('error'));
    expect(severityRail('blocker')).toContain('destructive');
  });

  it('falls back to a plain border', () => {
    expect(severityRail('info')).toBe('border-l-2 border-border');
  });
});

describe('sourceState / sourceChip / sourceLabel', () => {
  it('is set-here only when the value was written at the scope being viewed', () => {
    expect(sourceState('repository', 'repository')).toBe('set-here');
    expect(sourceState('global', 'repository')).toBe('inherited');
  });

  it('spends the reserved accent on set-here only', () => {
    expect(sourceChip('set-here')).toContain('accent');
    expect(sourceChip('inherited')).not.toContain('accent');
  });

  it('says "set here" or names the ancestor level in words, never an id', () => {
    expect(sourceLabel('repository', 'repository')).toBe('set here');
    expect(sourceLabel('global', 'repository')).toBe('from global');
    expect(sourceLabel('change_request', 'change_request')).toBe('set here');
  });
});

describe('worksAsChip', () => {
  it('keeps who-runs-it neutral for a person or Rogo', () => {
    expect(worksAsChip('A person')).toBe('bg-muted text-muted-foreground');
    expect(worksAsChip('Rogo')).toBe('bg-muted text-muted-foreground');
  });

  it('flags Nobody and unassigned — the step cannot run', () => {
    expect(worksAsChip('Nobody')).toContain('warning');
    expect(worksAsChip('—')).toContain('warning');
  });

  it('falls back to muted for an unrecognized label', () => {
    expect(worksAsChip('made up')).toBe(DEFAULT_STATUS_CHIP);
  });
});

describe('subscriptionStateChip', () => {
  it('spends red on a missing login only — the one state the operator must end', () => {
    expect(subscriptionStateChip('needs_login')).toContain('destructive');
    expect(subscriptionStateChip('exhausted')).toContain('warning');
    expect(subscriptionStateChip('cooling_down')).toContain('warning');
    expect(subscriptionStateChip('available')).toContain('success');
  });

  it('mutes disabled and an unrecognized state', () => {
    expect(subscriptionStateChip('disabled')).toBe('bg-muted text-muted-foreground');
    expect(subscriptionStateChip('made up')).toBe(DEFAULT_STATUS_CHIP);
  });
});

describe('changeState / changeChip (high-level-design 7.2)', () => {
  it('maps every vocabulary onto new, changed, removed', () => {
    expect(['new', 'added'].map((w) => changeState(w))).toEqual(['new', 'new']);
    expect(['changed', 'modified', 'moved'].map((w) => changeState(w))).toEqual([
      'changed',
      'changed',
      'changed',
    ]);
    expect(changeState('removed')).toBe('removed');
  });

  it('colours new success, changed info, removed destructive', () => {
    expect(changeChip('new')).toBe('bg-success/15 text-success');
    expect(changeChip('modified')).toBe('bg-info/15 text-info');
    expect(changeChip('changed')).toBe('bg-info/15 text-info');
    expect(changeChip('removed')).toBe('bg-destructive/15 text-destructive');
  });

  it('mutes unchanged and an unknown word', () => {
    expect(changeState('made up')).toBe('unchanged');
    expect(changeChip('unchanged')).toBe('bg-muted text-muted-foreground');
    expect(changeChip('')).toBe('bg-muted text-muted-foreground');
  });
});

describe('attestationChip (in-session-doer-validation 11.1)', () => {
  it('tells a confirm with no reason apart from one that holds, and colours a dispute', () => {
    expect(attestationChip('confirmed')).toContain('success');
    expect(attestationChip('confirmed_no_reason')).toContain('warning');
    expect(attestationChip('disputed')).toContain('destructive');
    expect(attestationChip('not_a_state')).toBe(DEFAULT_STATUS_CHIP);
  });
});

describe('the obligation ledger and the doer timeline (in-session-doer-validation 11.4, 11.5)', () => {
  it('colours an obligation level and the doer answer, the moved ledger maps', () => {
    expect(obligationLevelChip('must')).toBe('bg-primary text-primary-foreground');
    expect(obligationLevelChip('explain')).toContain('info');
    expect(obligationLevelChip('guideline')).toBe(DEFAULT_STATUS_CHIP);
    expect(obligationAnswerChip('holds')).toContain('success');
    expect(obligationAnswerChip('not_followed')).toContain('warning');
    expect(obligationAnswerChip('waived')).toContain('warning');
    expect(obligationAnswerChip('not_applicable')).toBe(DEFAULT_STATUS_CHIP);
    expect(OBLIGATION_NO_ANSWER_CHIP).toContain('destructive');
    expect(obligationLevelChip('not_a_level')).toBe(DEFAULT_STATUS_CHIP);
  });

  it('colours what code checked: passed, refused or failed, not checked', () => {
    expect(evidenceCheckChip('passed')).toContain('success');
    expect(evidenceCheckChip('refused')).toContain('destructive');
    expect(evidenceCheckChip('failed')).toContain('destructive');
    expect(evidenceCheckChip('not_checked')).toBe(DEFAULT_STATUS_CHIP);
    expect(evidenceCheckChip('not_a_state')).toBe(DEFAULT_STATUS_CHIP);
  });

  it("colours the judge's call, no call and a dropped call muted", () => {
    expect(judgeCallChip('supports')).toContain('success');
    expect(judgeCallChip('contradicts')).toContain('destructive');
    expect(judgeCallChip('unsupported')).toContain('warning');
    expect(judgeCallChip('not_checked')).toBe(DEFAULT_STATUS_CHIP);
    expect(judgeCallChip('dropped')).toBe(DEFAULT_STATUS_CHIP);
    expect(judgeCallChip('not_a_call')).toBe(DEFAULT_STATUS_CHIP);
  });

  it('colours a ready-check answer', () => {
    expect(readyCheckChip('confirmed')).toContain('success');
    expect(readyCheckChip('changed')).toContain('info');
    expect(readyCheckChip('not_an_outcome')).toBe(DEFAULT_STATUS_CHIP);
  });
});

describe('dotClassOf', () => {
  it('colours by delivery group: needs you, running, up next hollow, done', () => {
    expect(dotClassOf({ state: 'yours' })).toContain('bg-warning');
    expect(dotClassOf({ state: 'stuck' })).toContain('bg-warning');
    expect(dotClassOf({ state: 'moving' })).toContain('bg-info');
    expect(dotClassOf({ state: 'held' })).toContain('bg-info');
    expect(dotClassOf({ state: 'queued' })).toContain('border-muted-foreground');
    expect(dotClassOf({ state: 'queued' })).toContain('bg-transparent');
    expect(dotClassOf({ state: 'done' })).toContain('bg-success');
  });
  it('takes the terminal outcome: merged and completed-unmerged green, failed and cancelled grey', () => {
    expect(dotClassOf({ state: null, outcome: 'merged' })).toContain('bg-success');
    expect(dotClassOf({ state: 'done', outcome: 'completed_unmerged' })).toContain('bg-success');
    expect(dotClassOf({ state: null, outcome: 'failed' })).toContain('bg-muted-foreground');
    expect(dotClassOf({ state: null, outcome: 'cancelled' })).toContain('bg-muted-foreground');
    expect(dotClassOf({ state: null, outcome: 'failed' })).not.toContain('bg-success');
  });
});
