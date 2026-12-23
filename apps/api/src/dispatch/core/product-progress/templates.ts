import type { SiteActivity } from '@rogo/site-api';

export type TemplateOutcome = SiteActivity['outcome'];

export interface TemplateFacts {
  title: string;
  rounds: number;
  phase: number | null;
  date: string | null;
}

export interface Sentences {
  happened: string;
  decided: string;
  next: string;
  means: string;
}

interface Template {
  name: string;
  doing: string;
  did: string;
  decided: string;
  next: string;
  means: string;
}

const NOTHING_NEEDED = 'Nothing is needed from you.';

export const DEFAULT_TEMPLATE: Template = {
  name: 'A delivery step',
  doing: 'The delivery team is working on a step of this change.',
  did: 'A step of this change was finished.',
  decided: 'The change moves on.',
  next: 'The next step starts.',
  means: NOTHING_NEEDED,
};

export const TEMPLATES: ReadonlyMap<string, Template> = new Map<string, Template>([
  [
    'design_triage',
    {
      name: 'Sizing the change',
      doing: 'The change is being sized: how much design and review it needs.',
      did: 'The change was sized.',
      decided: 'How much design and review the change gets.',
      next: 'The design is written.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'solution_architect',
    {
      name: 'Design',
      doing: 'The design is being written: what will change and how it fits what is there.',
      did: 'The design was written.',
      decided: 'How the request will be met.',
      next: 'The design is reviewed.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'design_review',
    {
      name: 'Design review',
      doing: 'The design is being reviewed.',
      did: 'The design was reviewed and accepted.',
      decided: 'The design is good enough to build from.',
      next: 'The details are worked out, or the plan is written.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'detailed_design',
    {
      name: 'Detailed design',
      doing: 'The details of the design are being worked out.',
      did: 'The details of the design were worked out.',
      decided: 'What exactly is built, part by part.',
      next: 'The detailed design is reviewed.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'detailed_design_review',
    {
      name: 'Detailed design review',
      doing: 'The detailed design is being reviewed.',
      did: 'The detailed design was reviewed and accepted.',
      decided: 'The details are settled.',
      next: 'The tests this change needs are decided.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'test_determination',
    {
      name: 'Tests',
      doing: 'The tests this change needs are being decided.',
      did: 'The tests this change needs were decided.',
      decided: 'Which tests show that the change works.',
      next: 'The plan is written.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'release_planner',
    {
      name: 'Plan',
      doing: 'The work is being split into parts that are built one after another.',
      did: 'The work was split into parts.',
      decided: 'The parts and their order.',
      next: 'The plan is reviewed.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'plan_review',
    {
      name: 'Plan review',
      doing: 'The plan is being reviewed.',
      did: 'The plan was reviewed and accepted.',
      decided: 'The plan is good enough to build from.',
      next: 'Building starts.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'phase_planner',
    {
      name: 'Preparing the part',
      doing: 'The steps of this part are being laid out.',
      did: 'The steps of this part were laid out.',
      decided: 'What is built in this part.',
      next: 'The part is built.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'developer',
    {
      name: 'Building',
      doing: 'This part is being built.',
      did: 'This part was built.',
      decided: 'The change for this part is written.',
      next: 'The work is reviewed and checked.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'code_review',
    {
      name: 'Review of the work',
      doing: 'The work of this part is being reviewed.',
      did: 'The work of this part was reviewed and accepted.',
      decided: 'The part does what the plan asked.',
      next: 'The part is saved.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'local_verification',
    {
      name: 'Checks',
      doing: 'The checks are running on the work.',
      did: 'The checks passed.',
      decided: 'The work passes its checks.',
      next: 'The work moves on.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'remote_ci',
    {
      name: 'Automated checks',
      doing: 'The automated checks are running.',
      did: 'The automated checks passed.',
      decided: 'The part passes the automated checks.',
      next: 'The part is saved.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'phase_committer',
    {
      name: 'Saving the part',
      doing: 'This part is being saved.',
      did: 'This part was saved.',
      decided: 'The part is kept.',
      next: 'The part is closed.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'phase_closer',
    {
      name: 'Closing the part',
      doing: 'This part is being closed.',
      did: 'This part was closed.',
      decided: 'The part is finished.',
      next: 'The next part starts, or the final checks.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'cr_reviewer',
    {
      name: 'Final review',
      doing: 'The whole change is being reviewed against the request.',
      did: 'The whole change was reviewed and accepted.',
      decided: 'The change does what was asked.',
      next: 'The change is tried out and merged.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'preview_deploy',
    {
      name: 'Preview',
      doing: 'A preview of the change is being put up.',
      did: 'A preview of the change was put up.',
      decided: 'The change can be tried out.',
      next: 'The change is checked together with other work.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'integration_review',
    {
      name: 'Check with other work',
      doing: 'The change is being checked together with other work in progress.',
      did: 'The change was checked together with other work in progress.',
      decided: 'The change fits with the other work.',
      next: 'The change is merged.',
      means: NOTHING_NEEDED,
    },
  ],
  [
    'cr_closer',
    {
      name: 'Merging',
      doing: 'The change is being merged.',
      did: 'The change was merged.',
      decided: 'The change is part of the product.',
      next: 'It reaches you with the next release.',
      means: 'You will see it once it is released.',
    },
  ],
]);

export function templateKey(activityType: string): string {
  return activityType.replace(/_l\d$/, '');
}

export function templateOf(activityType: string): Template {
  return TEMPLATES.get(templateKey(activityType)) ?? DEFAULT_TEMPLATE;
}

function nameOf(template: Template, facts: TemplateFacts): string {
  return facts.phase === null ? template.name : `${template.name}, part ${String(facts.phase)}`;
}

function roundsOf(facts: TemplateFacts): string {
  if (facts.rounds <= 1) return '';
  const times = facts.rounds - 1;
  return times === 1 ? ' It was sent back once.' : ` It was sent back ${String(times)} times.`;
}

function whenOf(facts: TemplateFacts): string {
  return facts.date === null ? '' : ` That was on ${facts.date}.`;
}

export function activityName(activityType: string, facts: TemplateFacts): string {
  return nameOf(templateOf(activityType), facts);
}

export function sentencesOf(
  activityType: string,
  outcome: TemplateOutcome,
  facts: TemplateFacts,
): Sentences {
  const template = templateOf(activityType);
  switch (outcome) {
    case 'running': {
      return {
        happened: template.doing + roundsOf(facts),
        decided: 'Nothing has been decided yet.',
        next: template.next,
        means: template.means,
      };
    }
    case 'done': {
      return {
        happened: template.did + roundsOf(facts) + whenOf(facts),
        decided: template.decided,
        next: template.next,
        means: template.means,
      };
    }
    case 'skipped': {
      return {
        happened: `"${facts.title}" did not need this step.`,
        decided: 'The step was left out.',
        next: template.next,
        means: NOTHING_NEEDED,
      };
    }
    case 'failed': {
      return {
        happened: 'This step did not finish.',
        decided: 'The delivery team is looking at it.',
        next: 'It continues once they have dealt with it.',
        means: 'Nothing is needed from you. It is with the delivery team.',
      };
    }
  }
}

export function waitingForPart(earlier: string, ended: boolean) {
  return ended
    ? { label: 'Needs attention', sentence: `An earlier part ended without finishing: ${earlier}.` }
    : { label: 'Waiting', sentence: `Work on this part waits for ${earlier} to be merged.` };
}

export function partsSummary(done: number, total: number) {
  return { label: 'In progress', sentence: `${String(done)} of ${String(total)} parts are done.` };
}
