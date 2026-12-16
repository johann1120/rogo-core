// What the high-level design dialog draws, read from either parent
// (_plans/high-level-design/plan.md, 7.3). The high-level design itself holds
// the profile, the headline and the views; everything else comes from the
// parent and is never written twice: goals, non-goals, decisions, risks, and
// each component's name, role, functional area and kind. Views name the
// parent's components by key only, so a view cannot be drawn without them.
//
//   fromSolutionDesign(source)                     a change request's design
//   fromEpicPlan(highLevel, plan, resolveWaveMember)  an Epic's plan
//
// Both return null when the parent has no `highLevel` (anything recorded
// before it existed): the caller shows no button. `highLevel` is parsed alone
// with `highLevelDesignSchema`; a stored Epic plan is never re-parsed through
// `epicPlanSchema` (its waves hold change request ids, not keys).

import {
  type ChangeProfile,
  COMPONENT_KINDS,
  type ComponentKind,
  type HighLevelDesignView,
  highLevelDesignSchema,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { type ComponentType, createElement, type ReactNode } from 'react';

import {
  CycleIcon,
  DatabaseIcon,
  EndpointIcon,
  ExternalIcon,
  GearIcon,
  ScreenIcon,
  SlidersIcon,
} from '@/shared/components/ui/icons';

// ── The model ───────────────────────────────────────────────────────────────

/** One of the parent's components, as a card draws it. */
export interface HldComponent {
  readonly key: string;
  readonly name: string;
  /** One line: a design's first `responsibility`, an Epic component's `role`. */
  readonly role: string | null;
  /** The functional area the card is grouped under: its first area, else "Other". */
  readonly area: string;
  readonly areas: readonly string[];
  /** Its runtime role, for the icon; null draws no icon. */
  readonly kind: ComponentKind | null;
  /** The parent's own word (`new`, `modified`, `changed`, `removed`). */
  readonly change: string;
}

/** A decision or a risk, as one line, with what a hover may add. */
export interface HldOneLiner {
  readonly text: string;
  readonly detail: string | null;
}

/** One change request in a wave, as the strip names it. */
export interface WaveMember {
  /** Short: `CR-12`, or a proposal's `C2`. */
  readonly label: string;
  /** Its title. */
  readonly title: string;
}

/**
 * A wave's member, as the plan holds it (a change request id in a stored plan,
 * a `C1` key in a proposal or a rework draft) → how to name it, or null to
 * leave it out.
 */
export type ResolveWaveMember = (member: string) => WaveMember | null;

export interface HldWave {
  readonly members: readonly WaveMember[];
  readonly why: string;
}

export interface HighLevelDesignModel {
  readonly parent: 'design' | 'epic';
  readonly profile: ChangeProfile;
  readonly headline: string;
  /** In the model's order: most important first. */
  readonly views: readonly HighLevelDesignView[];
  readonly components: ReadonlyMap<string, HldComponent>;
  readonly goals: readonly string[];
  readonly nonGoals: readonly string[];
  readonly decisions: readonly HldOneLiner[];
  readonly risks: readonly HldOneLiner[];
  /** An Epic's waves; null on a design. */
  readonly waves: readonly HldWave[] | null;
}

export interface HighLevelDesignOptions {
  /** A functional area id → how a person reads it (its path in the code map). */
  readonly areaLabel?: (id: string, repositoryId?: string) => string;
}

/**
 * Everything `fromSolutionDesign` reads from a design. The design review route
 * (Phase 8.1) returns exactly this, picked from the revision under review; a
 * full design payload carries the same fields among its others.
 */
export interface SolutionDesignHighLevelSource {
  readonly highLevel: unknown;
  readonly components: readonly {
    readonly key?: string;
    readonly name: string;
    readonly change: string;
    readonly areas?: readonly string[];
    readonly kind?: string;
    readonly responsibility?: readonly string[];
  }[];
  readonly goals: readonly string[];
  readonly nonGoals: readonly string[];
  readonly decisions: readonly { readonly title: string; readonly decision: string }[];
  readonly risks: readonly { readonly risk: string; readonly mitigation?: string }[];
}

// ── Icons ───────────────────────────────────────────────────────────────────

type KindIcon = ComponentType<{ readonly className?: string }>;

/** One icon per kind (`components/ui/icons.tsx`). */
export const COMPONENT_KIND_ICON: ReadonlyMap<ComponentKind, KindIcon> = new Map<
  ComponentKind,
  KindIcon
>([
  ['ui', ScreenIcon],
  ['api', EndpointIcon],
  ['service', GearIcon],
  ['store', DatabaseIcon],
  ['worker', CycleIcon],
  ['integration', ExternalIcon],
  ['config', SlidersIcon],
]);

/** A kind's icon, drawn; null for a kind the map does not know. */
export function kindIcon(kind: ComponentKind, className?: string): ReactNode {
  const icon = COMPONENT_KIND_ICON.get(kind);
  if (icon === undefined) return null;
  return createElement(icon, className === undefined ? {} : { className });
}

// ── Reading loosely ─────────────────────────────────────────────────────────

const OTHER_AREA = 'Other';
const UNMAPPED_AREA = 'unmapped';
const KINDS: ReadonlySet<string> = new Set(COMPONENT_KINDS);

function rec(value: unknown): Readonly<Record<string, unknown>> | null {
  return isRecord(value) ? value : null;
}

function recs(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((v: unknown) => {
    const r = rec(v);
    return r === null ? [] : [r];
  });
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function strList(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    : [];
}

function orNull(value: string): string | null {
  return value.trim() === '' ? null : value;
}

function kindOf(value: unknown): ComponentKind | null {
  return typeof value === 'string' && KINDS.has(value) ? (value as ComponentKind) : null;
}

function parseHighLevel(value: unknown) {
  if (value === undefined || value === null) return null;
  const parsed = highLevelDesignSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function keyed(components: readonly HldComponent[]): ReadonlyMap<string, HldComponent> {
  return new Map(components.map((c) => [c.key, c]));
}

// ── A change request's design ───────────────────────────────────────────────

/**
 * A design payload, or the picked `SolutionDesignHighLevelSource` → the model;
 * null without `highLevel` (a design from before it, or an unreadable one).
 */
export function fromSolutionDesign(
  source: SolutionDesignHighLevelSource | Readonly<Record<string, unknown>> | null | undefined,
  options: HighLevelDesignOptions = {},
): HighLevelDesignModel | null {
  const design = rec(source);
  if (design === null) return null;
  const hld = parseHighLevel(design['highLevel']);
  if (hld === null) return null;
  const label = (id: string) => options.areaLabel?.(id) ?? id;
  const components = recs(design['components']).flatMap((c): HldComponent[] => {
    const key = str(c['key']);
    if (key === '') return [];
    // `unmapped` is no functional area: such a component groups under "Other", as in design.md.
    const areas = strList(c['areas'])
      .filter((id) => id !== UNMAPPED_AREA)
      .map((id) => label(id));
    return [
      {
        key,
        name: str(c['name']) || key,
        role: strList(c['responsibility'])[0] ?? null,
        area: areas[0] ?? OTHER_AREA,
        areas,
        kind: kindOf(c['kind']),
        change: str(c['change']),
      },
    ];
  });
  return {
    parent: 'design',
    profile: hld.profile,
    headline: hld.headline,
    views: hld.views,
    components: keyed(components),
    goals: strList(design['goals']),
    nonGoals: strList(design['nonGoals']),
    decisions: recs(design['decisions']).flatMap((d) => {
      const text = str(d['title']) || str(d['decision']);
      return text === '' ? [] : [{ text, detail: orNull(str(d['decision'])) }];
    }),
    risks: recs(design['risks']).flatMap((r) => {
      const text = str(r['risk']);
      return text === '' ? [] : [{ text, detail: orNull(str(r['mitigation'])) }];
    }),
    waves: null,
  };
}

// ── An Epic's plan ──────────────────────────────────────────────────────────

/**
 * An Epic's plan → the model; null without `highLevel`. The plan is read
 * loosely, so the same call serves a stored plan (waves of change request
 * ids), a proposal and a rework draft (waves of `C` keys): `resolveWaveMember`
 * names each member.
 */
export function fromEpicPlan(
  highLevel: unknown,
  plan: unknown,
  resolveWaveMember: ResolveWaveMember,
  options: HighLevelDesignOptions = {},
): HighLevelDesignModel | null {
  const hld = parseHighLevel(highLevel);
  if (hld === null) return null;
  const epic = rec(plan) ?? {};
  const components = recs(epic['components']).flatMap((c): HldComponent[] => {
    const key = str(c['key']);
    if (key === '') return [];
    const id = str(c['functionalAreaId']);
    const repositoryId = orNull(str(c['repositoryId'])) ?? undefined;
    const areas = id === '' ? [] : [options.areaLabel?.(id, repositoryId) ?? id];
    return [
      {
        key,
        name: str(c['name']) || key,
        role: orNull(str(c['role'])),
        area: areas[0] ?? OTHER_AREA,
        areas,
        kind: kindOf(c['kind']),
        change: str(c['change']),
      },
    ];
  });
  return {
    parent: 'epic',
    profile: hld.profile,
    headline: hld.headline,
    views: hld.views,
    components: keyed(components),
    goals: strList(epic['goals']),
    nonGoals: strList(epic['nonGoals']),
    decisions: recs(epic['designDecisions']).flatMap((d) => {
      const text = str(d['decision']);
      return text === '' ? [] : [{ text, detail: orNull(str(d['chosen'])) }];
    }),
    risks: recs(epic['risks']).flatMap((r) => {
      const text = str(r['risk']);
      return text === '' ? [] : [{ text, detail: orNull(str(r['mitigation'])) }];
    }),
    waves: recs(epic['waves']).map((w) => ({
      members: strList(w['changeRequests']).flatMap((m) => resolveWaveMember(m) ?? []),
      why: str(w['why']),
    })),
  };
}

// ── For the renderers ───────────────────────────────────────────────────────

/** A party in a flow or a contract: a component's name when the key is one, else the text. */
export function partyName(
  party: string,
  components: ReadonlyMap<string, HldComponent>,
): { readonly name: string; readonly component: HldComponent | null } {
  const component = components.get(party) ?? null;
  return { name: component?.name ?? party, component };
}
