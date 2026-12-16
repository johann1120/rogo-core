// The Epic's plan (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The gate" → "The Epic's plan"): the rules the Epic kind adds, so
// the plan holds together as a system — every entity owned, every contract
// across a repository line and honoured on both sides, every component built
// by a change request and every change request building one, the waves in the
// order `after` gives.
//
// And its high-level design (_plans/high-level-design/plan.md, 5.2): every new plan carries one,
// and a `kind` on every component, and its views pass the shared checks
// (`core/domain/high-level-design.ts`). The gate runs only on a submission; a plan stored before
// these fields existed is approved through the schema alone, where both are optional.
//
// And the altitude rule (`high-level-design.md`: an Epic never names file
// paths, class or function names, API definitions or code), which is ADVISORY:
// it notes what the person sees on the plan and never refuses a submit, so a
// misfire cannot keep the analyst resubmitting until a ceiling stops it.

import type { EpicPlan, Proposal, ProposedChangeRequest } from '@rogo/api-schemas';
import { COMPONENT_KINDS } from '@rogo/api-schemas';

import { checkHighLevelDesign } from '../../domain/high-level-design.js';

import type { GateFinding, GateRule } from './rules.js';
import { fromHighLevelDesignFindings } from './rules.js';

const PLAN = 'plan';

type Component = EpicPlan['components'][number];

function finding(rule: string, message: string): GateFinding {
  return { where: PLAN, rule, message };
}

function said(facts: readonly string[]): boolean {
  return facts.some((fact) => fact.trim() !== '');
}

function list(items: Iterable<string>): string {
  return [...items].join(', ');
}

function named(component: Component): string {
  return `${component.key} (${component.name})`;
}

// Goals, weighed decisions, mitigated risks and a word on each quality.
function stated(plan: EpicPlan): GateFinding[] {
  const findings: GateFinding[] = [];
  if (!said(plan.goals)) {
    findings.push(finding('plan_goals_missing', "State the Epic's goals."));
  }
  for (const decision of plan.designDecisions) {
    if (!decision.alternatives.some((alternative) => alternative.option.trim() !== '')) {
      findings.push(
        finding(
          'plan_decision_unweighed',
          `${decision.key} weighs no alternative. Name at least one, with why it was not chosen.`,
        ),
      );
    }
  }
  const unmitigated = plan.risks
    .filter((risk) => risk.mitigation.trim() === '')
    .map((risk) => `"${risk.risk}"`);
  if (unmitigated.length > 0) {
    findings.push(
      finding(
        'plan_risk_unmitigated',
        `Every risk has a mitigation. None given for: ${unmitigated.join(', ')}.`,
      ),
    );
  }
  const quality: [string, readonly string[]][] = [
    ['security', plan.quality.security],
    ['operations', plan.quality.operations],
    ['cost', plan.quality.cost],
  ];
  const silent = quality.filter(([, facts]) => !said(facts)).map(([name]) => `quality.${name}`);
  if (silent.length > 0) {
    findings.push(
      finding(
        'plan_quality_silent',
        `${list(silent)} say${silent.length === 1 ? 's' : ''} nothing. Security, operations and cost each say something, if only "nothing changes".`,
      ),
    );
  }
  return findings;
}

function duplicateKeys(plan: EpicPlan): GateFinding[] {
  const keys = [
    ...plan.components.map((c) => c.key),
    ...plan.entities.map((e) => e.key),
    ...plan.contracts.map((t) => t.key),
    ...plan.designDecisions.map((d) => d.key),
  ];
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) twice.add(key);
    seen.add(key);
  }
  if (twice.size === 0) return [];
  return [
    finding('plan_key_duplicate', `${list(twice)} used more than once. Give each its own key.`),
  ];
}

function entitiesOwned(plan: EpicPlan, components: ReadonlyMap<string, Component>): GateFinding[] {
  return plan.entities
    .filter((entity) => !components.has(entity.owner))
    .map((entity) =>
      finding(
        'plan_entity_unowned',
        `${entity.key} (${entity.name}) is owned by ${entity.owner}, which is not a component. Every entity is owned by a component.`,
      ),
    );
}

function unknownChangeRequests(
  where: string,
  keys: readonly string[],
  crs: ReadonlyMap<string, ProposedChangeRequest>,
): GateFinding[] {
  const unknown = keys.filter((key) => !crs.has(key));
  if (unknown.length === 0) return [];
  return [
    finding(
      'plan_unknown_change_request',
      `${where} names ${list(unknown)}, which ${unknown.length === 1 ? 'is not a change request' : 'are not change requests'} of this proposal.`,
    ),
  ];
}

function contractsHonoured(
  plan: EpicPlan,
  components: ReadonlyMap<string, Component>,
  crs: ReadonlyMap<string, ProposedChangeRequest>,
): GateFinding[] {
  const findings: GateFinding[] = [];
  for (const contract of plan.contracts) {
    findings.push(
      ...unknownChangeRequests(`${contract.key}'s honouredBy`, contract.honouredBy, crs),
    );
    const [a, b] = contract.between.map((key) => components.get(key));
    if (a === undefined || b === undefined || a.key === b.key) {
      findings.push(
        finding(
          'plan_contract_components',
          `${contract.key} joins ${list(contract.between)}: a contract joins two different components of the plan.`,
        ),
      );
      continue;
    }
    if (a.repositoryId === b.repositoryId) {
      findings.push(
        finding(
          'plan_contract_same_repository',
          `${contract.key} joins ${named(a)} and ${named(b)}, which are in the same repository. A contract crosses a repository line; inside one repository it is the change request's design.`,
        ),
      );
    }
    for (const side of [a, b]) {
      if (!side.implementedBy.some((key) => contract.honouredBy.includes(key))) {
        findings.push(
          finding(
            'plan_contract_unhonoured',
            `${contract.key} has no change request honouring it on the side of ${named(side)}. List in honouredBy a change request that implements ${side.key}.`,
          ),
        );
      }
    }
  }
  return findings;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

// One component: built by a change request of the proposal, in its own
// repository.
function componentBuilt(
  component: Component,
  crs: ReadonlyMap<string, ProposedChangeRequest>,
): GateFinding[] {
  const findings = unknownChangeRequests(
    `${component.key}'s implementedBy`,
    component.implementedBy,
    crs,
  );
  const known = component.implementedBy.filter((key) => crs.has(key));
  if (known.length === 0) {
    findings.push(
      finding(
        'plan_component_unimplemented',
        `${named(component)} is implemented by no change request. Name the change request that builds it in implementedBy.`,
      ),
    );
  }
  const elsewhere = known.filter((key) => crs.get(key)?.repositoryId !== component.repositoryId);
  if (elsewhere.length > 0) {
    const n = elsewhere.length;
    findings.push(
      finding(
        'plan_component_repository',
        `${named(component)} is in repository ${component.repositoryId}, but ${list(elsewhere)}, which ${plural(n, 'implements', 'implement')} it, ${plural(n, 'is', 'are')} not. A change request implements components of its own repository.`,
      ),
    );
  }
  return findings;
}

function componentsImplemented(
  plan: EpicPlan,
  crs: ReadonlyMap<string, ProposedChangeRequest>,
): GateFinding[] {
  const findings = plan.components.flatMap((component) => componentBuilt(component, crs));
  const implementing = new Set(plan.components.flatMap((component) => component.implementedBy));
  const idle = [...crs.keys()].filter((key) => !implementing.has(key));
  if (idle.length > 0) {
    findings.push(
      finding(
        'plan_cr_implements_nothing',
        `${list(idle)} ${plural(idle.length, 'implements', 'implement')} no component. Name each in the implementedBy of the components it builds.`,
      ),
    );
  }
  return findings;
}

function relationsNamed(plan: EpicPlan, components: ReadonlyMap<string, Component>): GateFinding[] {
  return plan.relations
    .filter((relation) => !components.has(relation.from) || !components.has(relation.to))
    .map((relation) =>
      finding(
        'plan_relation_unknown',
        `The relation ${relation.from} → ${relation.to} names ${list(
          [relation.from, relation.to].filter((key) => !components.has(key)),
        )}, which is not a component. Every relation names two components.`,
      ),
    );
}

function decisionsConcern(
  plan: EpicPlan,
  crs: ReadonlyMap<string, ProposedChangeRequest>,
): GateFinding[] {
  return plan.designDecisions.flatMap((decision) =>
    unknownChangeRequests(`${decision.key}'s concerns`, decision.concerns, crs),
  );
}

// The waves each change request is in, 1-based.
function wavesOfEach(plan: EpicPlan): Map<string, number[]> {
  const wavesOf = new Map<string, number[]>();
  for (const [index, wave] of plan.waves.entries()) {
    for (const key of wave.changeRequests) {
      wavesOf.set(key, [...(wavesOf.get(key) ?? []), index + 1]);
    }
  }
  return wavesOf;
}

// The one wave a change request is in; undefined when it is in none or several
// (a finding of its own).
function onlyWave(wavesOf: ReadonlyMap<string, number[]>, key: string): number | undefined {
  const waves = wavesOf.get(key);
  return waves?.length === 1 ? waves[0] : undefined;
}

function wavesHoldEach(
  plan: EpicPlan,
  crs: ReadonlyMap<string, ProposedChangeRequest>,
  wavesOf: ReadonlyMap<string, number[]>,
): GateFinding[] {
  const findings = plan.waves.flatMap((wave, index) =>
    unknownChangeRequests(`Wave ${String(index + 1)}`, wave.changeRequests, crs),
  );
  for (const key of crs.keys()) {
    const waves = wavesOf.get(key) ?? [];
    if (waves.length === 0) {
      findings.push(
        finding(
          'plan_wave_missing',
          `${key} is in no wave. Every change request is in exactly one wave.`,
        ),
      );
    } else if (waves.length > 1) {
      findings.push(
        finding(
          'plan_wave_repeated',
          `${key} is in waves ${list(waves.map(String))}. Every change request is in exactly one wave.`,
        ),
      );
    }
  }
  return findings;
}

function wavesFollowAfter(
  crs: ReadonlyMap<string, ProposedChangeRequest>,
  wavesOf: ReadonlyMap<string, number[]>,
): GateFinding[] {
  return [...crs.values()].flatMap((cr) => {
    const wave = onlyWave(wavesOf, cr.key);
    if (wave === undefined) return [];
    return cr.after.flatMap((before) => {
      const theirs = onlyWave(wavesOf, before);
      if (theirs === undefined || theirs < wave) return [];
      return [
        theirs === wave
          ? finding(
              'plan_wave_depends_within',
              `${cr.key} comes after ${before}, and both are in wave ${String(wave)}. A wave's change requests run side by side; put ${cr.key} in a later wave.`,
            )
          : finding(
              'plan_wave_order',
              `${cr.key} (wave ${String(wave)}) comes after ${before} (wave ${String(theirs)}). What a change request comes after is in an earlier wave.`,
            ),
      ];
    });
  });
}

// Waves group the order `after` gives; they do not hold it (4d). So every
// change request is in exactly one wave, what it comes after is in an earlier
// one, and a wave's change requests, which run side by side, do not depend on
// each other.
function wavesOrdered(
  plan: EpicPlan,
  crs: ReadonlyMap<string, ProposedChangeRequest>,
): GateFinding[] {
  const wavesOf = wavesOfEach(plan);
  return [...wavesHoldEach(plan, crs, wavesOf), ...wavesFollowAfter(crs, wavesOf)];
}

// The high-level design and the components' kinds, required on every submission: the plan's views
// draw its components, and each card's icon is its kind.
function highLevelPresent(plan: EpicPlan): GateFinding[] {
  const findings: GateFinding[] = [];
  if (plan.highLevel === undefined) {
    findings.push(
      finding(
        'plan_high_level_missing',
        "An Epic's plan carries its high-level design, the page a reviewer reads first. Add epicPlan.highLevel: its profile (shape system, and a scale), a one-sentence headline, and the fewest views (at most three) that show the system, each naming the plan's components only by their keys (K1, K2…).",
      ),
    );
  }
  const kindless = plan.components.filter((component) => component.kind === undefined);
  if (kindless.length > 0) {
    findings.push(
      finding(
        'plan_component_kind_missing',
        `${list(kindless.map((component) => named(component)))} ${plural(kindless.length, 'has', 'have')} no kind. Set each one's kind to its runtime role: one of ${list(COMPONENT_KINDS)}.`,
      ),
    );
  }
  return findings;
}

// The shared checks on the high-level design's views: every key a view names is one of the
// plan's components, and every view shows something changing.
function highLevelChecked(plan: EpicPlan): GateFinding[] {
  if (plan.highLevel === undefined) return [];
  return fromHighLevelDesignFindings(
    PLAN,
    checkHighLevelDesign(plan.highLevel, {
      componentKeys: plan.components.map((component) => component.key),
      at: 'epicPlan.highLevel',
    }),
  );
}

const planRules: GateRule = (proposal: Proposal) => {
  const plan = proposal.epicPlan;
  if (plan === undefined) return [];
  const components = new Map(plan.components.map((component) => [component.key, component]));
  const crs = new Map(proposal.changeRequests.map((cr) => [cr.key, cr]));
  return [
    ...stated(plan),
    ...duplicateKeys(plan),
    ...entitiesOwned(plan, components),
    ...contractsHonoured(plan, components, crs),
    ...componentsImplemented(plan, crs),
    ...relationsNamed(plan, components),
    ...decisionsConcern(plan, crs),
    ...wavesOrdered(plan, crs),
    ...highLevelPresent(plan),
    ...highLevelChecked(plan),
  ];
};

export const EPIC_PLAN_RULES: GateRule[] = [planRules];

// ── The altitude rule (advisory) ───────────────────────────────────────────

// Read word by word rather than by one pattern over the text: a pattern
// loose enough to find a path anywhere in a sentence backtracks badly, and a
// word is what the person would point at.
const METHODS: ReadonlySet<string> = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);
const TRAILING = '.,:;!?';
const EXTENSION = /^[a-z][a-z0-9]{0,5}$/i;
// A code identifier in backticks: `InvoiceService`.
const CODE_IDENTIFIER = /`[^`\n]+`/;

function wordsOf(text: string): string[] {
  return text
    .split(/[\s()"'[\]]+/)
    .map((word) => {
      let end = word.length;
      while (end > 0 && TRAILING.includes(word.charAt(end - 1))) end -= 1;
      return word.slice(0, end);
    })
    .filter((word) => word !== '');
}

// A path with a `/` and an extension: `billing/invoice.ts`.
function isFilePath(word: string): boolean {
  const slash = word.lastIndexOf('/');
  const dot = word.lastIndexOf('.');
  return slash !== -1 && dot > slash + 1 && EXTENSION.test(word.slice(dot + 1));
}

// A path of two segments or more standing on its own: `/api/invoices`.
function isRoutePath(word: string): boolean {
  return word.startsWith('/') && word.indexOf('/', 1) > 1;
}

// What in a text is below the Epic's altitude, and what it is; null when
// nothing is.
function belowAltitude(text: string): { what: string; found: string } | null {
  const words = wordsOf(text);
  const path = words.find((word) => isFilePath(word));
  if (path !== undefined) return { what: 'a file path', found: path };
  const identifier = CODE_IDENTIFIER.exec(text);
  if (identifier !== null) return { what: 'a code identifier', found: identifier[0] };
  const methodAt = words.findIndex(
    (word, index) => METHODS.has(word) && (words.at(index + 1)?.startsWith('/') ?? false),
  );
  if (methodAt !== -1) {
    return { what: 'an HTTP route', found: words.slice(methodAt, methodAt + 2).join(' ') };
  }
  const route = words.find((word) => isRoutePath(word));
  if (route !== undefined) return { what: 'an HTTP route', found: route };
  return null;
}

export interface AltitudeNote {
  where: string;
  message: string;
}

function noteOn(where: string, text: string): AltitudeNote[] {
  const below = belowAltitude(text);
  if (below === null) return [];
  return [
    {
      where,
      message: `${where} names ${below.what} (${below.found}). The plan stays at the Epic's altitude: what each part does and how they meet. Files, code and routes are each change request's.`,
    },
  ];
}

// What the person sees on the plan: a component, relation or wave that names
// a file path, a code identifier or an HTTP route. Never a finding.
export function altitudeNotes(plan: EpicPlan): AltitudeNote[] {
  return [
    ...plan.components.flatMap((component) =>
      noteOn(component.key, `${component.name} ${component.role}`),
    ),
    ...plan.relations.flatMap((relation) =>
      noteOn(`${relation.from} → ${relation.to}`, relation.what),
    ),
    ...plan.waves.flatMap((wave, index) => noteOn(`Wave ${String(index + 1)}`, wave.why)),
  ];
}
