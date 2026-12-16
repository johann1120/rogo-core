// A rework of an Epic's plan, gated (_plans/initiatives-and-epics/detailed-design-stage4.md, 9b,
// "The rework intake"): on top of an Epic's own rules, three.
// - Every draft is kept, restated or dropped, by name, once.
// - No started or closed change request is restated or dropped: it is kept, or left out.
// - Each `affected` line names a started change request that still runs.
// And a rework proposal carries its `rework` part; a shaping one uses neither it nor `existing`.

import type { Proposal } from '@rogo/api-schemas';

import type { GateFinding, GateRule, IntakeGateContext } from './rules.js';

function finding(rule: string, message: string): GateFinding {
  return { where: 'proposal', rule, message };
}

function listed(ids: readonly string[]): string {
  return ids.join(', ');
}

type Rework = NonNullable<IntakeGateContext['rework']>;

function everyDraftAccounted(proposal: Proposal, rework: Rework): GateFinding[] {
  const drops = (proposal.rework?.drop ?? []).map((d) => d.changeRequestId);
  const carried = proposal.changeRequests.flatMap((cr) =>
    cr.existing === undefined ? [] : [cr.existing.changeRequestId],
  );
  const named = [...carried, ...drops];
  const missing = rework.drafts.filter((id) => !named.includes(id));
  const twice = [...new Set(named.filter((id, i) => named.indexOf(id) !== i))];
  return [
    ...(missing.length === 0
      ? []
      : [
          finding(
            'rework_draft_unaccounted',
            `Drafts ${listed(missing)} are neither kept, restated nor dropped. Carry each in changeRequests with existing.action keep or restate, or name it in rework.drop with why.`,
          ),
        ]),
    ...(twice.length === 0
      ? []
      : [
          finding(
            'rework_named_twice',
            `${listed(twice)} ${twice.length === 1 ? 'is' : 'are'} named more than once. Keep, restate or drop each change request once.`,
          ),
        ]),
  ];
}

function startedLeftAlone(proposal: Proposal, rework: Rework): GateFinding[] {
  const started = new Set([...rework.running, ...rework.closed]);
  const restated = proposal.changeRequests.flatMap((cr) =>
    cr.existing?.action === 'restate' && started.has(cr.existing.changeRequestId)
      ? [cr.existing.changeRequestId]
      : [],
  );
  const dropped = (proposal.rework?.drop ?? [])
    .map((d) => d.changeRequestId)
    .filter((id) => started.has(id));
  const changed = [...restated, ...dropped];
  const known = new Set([...rework.drafts, ...started]);
  const strangers = [
    ...proposal.changeRequests.flatMap((cr) => cr.existing?.changeRequestId ?? []),
    ...(proposal.rework?.drop ?? []).map((d) => d.changeRequestId),
  ].filter((id) => !known.has(id));
  return [
    ...(changed.length === 0
      ? []
      : [
          finding(
            'rework_started_changed',
            `${listed(changed)} ${changed.length === 1 ? 'has' : 'have'} started: a rework never restates or drops one. Keep it, and name what changes for it in rework.affected.`,
          ),
        ]),
    ...(strangers.length === 0
      ? []
      : [
          finding(
            'rework_not_the_epics',
            `${listed(strangers)} ${strangers.length === 1 ? 'is' : 'are'} not change requests of this Epic.`,
          ),
        ]),
  ];
}

function affectedRunning(proposal: Proposal, rework: Rework): GateFinding[] {
  const running = new Set(rework.running);
  const wrong = (proposal.rework?.affected ?? [])
    .map((a) => a.changeRequestId)
    .filter((id) => !running.has(id));
  return wrong.length === 0
    ? []
    : [
        finding(
          'rework_affected_not_running',
          `rework.affected names ${listed(wrong)}, which ${wrong.length === 1 ? 'is' : 'are'} not a started change request that still runs. Name only those; a draft is restated instead.`,
        ),
      ];
}

export const reworkRules: GateRule = (proposal, ctx) => {
  if (ctx.rework === undefined) {
    const uses =
      proposal.rework !== undefined ||
      proposal.changeRequests.some((cr) => cr.existing !== undefined);
    return uses
      ? [
          finding(
            'rework_outside_a_rework',
            "Only a rework of an Epic's plan carries rework or an existing change request. Leave both out.",
          ),
        ]
      : [];
  }
  if (proposal.verdict.outcome === 'proceed' && proposal.rework === undefined) {
    return [
      finding(
        'rework_missing',
        'A rework carries its rework part: the drafts it drops (drop) and what changes for each started change request (affected), each possibly empty.',
      ),
    ];
  }
  return [
    ...everyDraftAccounted(proposal, ctx.rework),
    ...startedLeftAlone(proposal, ctx.rework),
    ...affectedRunning(proposal, ctx.rework),
  ];
};
