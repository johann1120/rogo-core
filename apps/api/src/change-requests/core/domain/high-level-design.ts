// The shared gate checks on a high-level design (_plans/high-level-design/plan.md, 2.2): what
// zod cannot see. Pure, and shared by both parents — the Epic plan's gate (cr-intake, Phase 5)
// and the solution design's gate (Phase 6) — each through a thin adapter that turns these
// findings into its own finding shape (`fromHighLevelDesignFindings` in cr-intake's
// `gate/rules.ts`, `highLevelDesignGateFinding` in `solution-design/gate.ts`).
//
// Two rules, and only two:
//   - `hld_reference_unknown`: a view names a component the parent does not have. In a
//     `change_map` every key is a component reference. In a `flow` (actors, steps) and a
//     `contract` (`between`) a string shaped like a component key (`K1`, `P1`) is a reference and
//     must resolve; any other string is an outside party (the person, GitHub). Key-shaped means
//     either prefix, on either parent: a design's flow naming `K1` is the architect mixing up the
//     Epic's components with its own, which is exactly what this rule is for.
//   - `hld_view_empty`: a view that shows nothing about the change — everything in it marked
//     unchanged, or a blank `mermaid` source.
//
// Deliberately absent: a rule on the number of views ("a small change gets at most one view" is
// prompt guidance), a shape that forces a view kind, and any altitude check.

import type { HighLevelDesign, HighLevelDesignView } from '@rogo/api-schemas';
import { ANY_COMPONENT_KEY_PATTERN } from '@rogo/api-schemas';
import { listOf, quoted } from '@rogo/api-schemas/primitives';

export type HighLevelDesignRule = 'hld_reference_unknown' | 'hld_view_empty';

export interface HighLevelDesignFinding {
  rule: HighLevelDesignRule;
  // What is wrong and exactly what to fix, naming the path.
  message: string;
  // Where, from the parent's root when `at` is given: `highLevel.views[1].steps[0].from`.
  path: string;
}

export interface HighLevelDesignCheckContext {
  // Every key the parent's components carry (`K1`… on an Epic plan, `P1`… on a design).
  componentKeys: readonly string[];
  // Where the high-level design sits in the parent's payload (`highLevel`, `plan.highLevel`).
  // Prefixed to every path. Absent: paths start at `views`.
  at?: string;
}

export function checkHighLevelDesign(
  hld: HighLevelDesign,
  ctx: HighLevelDesignCheckContext,
): HighLevelDesignFinding[] {
  const known = new Set(ctx.componentKeys);
  const root = ctx.at === undefined || ctx.at === '' ? '' : `${ctx.at}.`;
  return hld.views.flatMap((view, index) => {
    const at = `${root}views[${String(index)}]`;
    return [...unknownReferences(view, at, known), ...emptyView(view, at)];
  });
}

// ── hld_reference_unknown ───────────────────────────────────────────────────

interface Reference {
  value: string;
  // From the view: `links[2].from`.
  where: string;
  // A change map names components only; a flow or contract may name an outside party.
  componentOnly: boolean;
}

function referencesOf(view: HighLevelDesignView): Reference[] {
  switch (view.kind) {
    case 'change_map': {
      return [
        ...view.components.map((c, i) => ({
          value: c.key,
          where: `components[${String(i)}].key`,
          componentOnly: true,
        })),
        ...view.links.flatMap((link, i) => [
          { value: link.from, where: `links[${String(i)}].from`, componentOnly: true },
          { value: link.to, where: `links[${String(i)}].to`, componentOnly: true },
        ]),
      ];
    }
    case 'flow': {
      return [
        ...view.actors.map((actor, i) => ({
          value: actor,
          where: `actors[${String(i)}]`,
          componentOnly: false,
        })),
        ...view.steps.flatMap((step, i) => [
          { value: step.from, where: `steps[${String(i)}].from`, componentOnly: false },
          { value: step.to, where: `steps[${String(i)}].to`, componentOnly: false },
        ]),
      ];
    }
    case 'contract': {
      return view.between.map((side, i) => ({
        value: side,
        where: `between[${String(i)}]`,
        componentOnly: false,
      }));
    }
    case 'wireframe':
    case 'before_after':
    case 'lifecycle':
    case 'data_shape':
    case 'mermaid': {
      // Regions, elements, states, entities and free diagrams name no components.
      return [];
    }
  }
}

function isReference(ref: Reference): boolean {
  return ref.componentOnly || ANY_COMPONENT_KEY_PATTERN.test(ref.value.trim());
}

// One finding per unknown key per view, listing every place it is named.
function unknownReferences(
  view: HighLevelDesignView,
  at: string,
  known: ReadonlySet<string>,
): HighLevelDesignFinding[] {
  const places = new Map<string, Reference[]>();
  for (const ref of referencesOf(view)) {
    const value = ref.value.trim();
    if (!isReference(ref) || known.has(value)) continue;
    places.set(value, [...(places.get(value) ?? []), ref]);
  }
  return [...places].map(([key, refs]) => {
    const where = refs.map((ref) => `${at}.${ref.where}`);
    const outside =
      view.kind === 'change_map'
        ? ''
        : " An outside party (the person, GitHub) is written by its plain name, never in a key's shape.";
    const [first] = where;
    return {
      rule: 'hld_reference_unknown',
      message: `${listOf(where)} ${where.length === 1 ? 'names' : 'name'} ${quoted(key)}, which is not one of the components' keys (${keysText(known)}). A view draws only the components already listed: use one of those keys, or list the component in \`components\` first.${outside}`,
      path: first ?? at,
    };
  });
}

// ── hld_view_empty ──────────────────────────────────────────────────────────

function emptyView(view: HighLevelDesignView, at: string): HighLevelDesignFinding[] {
  const what = emptiness(view);
  if (what === null) return [];
  return [{ rule: 'hld_view_empty', message: `${at} (${label(view)}) ${what}`, path: at }];
}

function unchanged(marks: readonly { change: string }[]): boolean {
  return marks.every((mark) => mark.change === 'unchanged');
}

// Every change mark a view carries; null for a free diagram, which carries none.
function marksOf(view: HighLevelDesignView): { change: string }[] | null {
  switch (view.kind) {
    case 'wireframe': {
      return [...view.before, ...view.after].flatMap((region) => [region, ...region.items]);
    }
    case 'before_after': {
      return view.elements;
    }
    case 'change_map': {
      return [...view.components, ...view.links];
    }
    case 'flow': {
      return view.steps;
    }
    case 'lifecycle': {
      return [...view.states, ...view.moves];
    }
    case 'data_shape': {
      return view.entities.flatMap((entity) => [entity, ...entity.fields]);
    }
    case 'contract': {
      return view.carries;
    }
    case 'mermaid': {
      return null;
    }
  }
}

const DROP = 'or drop the view if the change has nothing to show here.';

// What to say when everything in a view is marked unchanged, as the rest of a sentence.
const ALL_UNCHANGED: Record<Exclude<HighLevelDesignView['kind'], 'mermaid'>, string> = {
  wireframe: `marks every region and item unchanged on both sides, so it shows no change. Mark what goes, changes or moves on \`before\` and what is added, changed or moved on \`after\`, ${DROP}`,
  before_after: `marks every element unchanged, so it shows no change. List only elements that are added, changed, removed or moved, ${DROP}`,
  change_map: `marks every component and link unchanged, so it shows no change. Mark the components and links that are new, changed or removed, ${DROP}`,
  flow: `marks every step unchanged, so it shows no change. Mark the steps that are new, changed or removed, ${DROP}`,
  lifecycle: `marks every state and move unchanged, so it shows no change. Mark the states and moves that are new, changed or removed, ${DROP}`,
  data_shape: `marks every entity and field unchanged, so it shows no change. Mark the entities that are new, changed or removed and the fields that are added, changed or removed, ${DROP}`,
  contract: `marks everything it carries unchanged, so it shows no change. Mark what is added, changed or removed across the boundary, ${DROP}`,
};

// What is empty about the view, as the rest of a sentence — or null when it shows something.
function emptiness(view: HighLevelDesignView): string | null {
  if (view.kind === 'mermaid') {
    return view.mermaid.trim() === ''
      ? `has a blank \`mermaid\` source. Write the diagram's Mermaid source, ${DROP}`
      : null;
  }
  const marks = marksOf(view);
  return marks !== null && unchanged(marks) ? ALL_UNCHANGED[view.kind] : null;
}

// ── text ────────────────────────────────────────────────────────────────────

function label(view: HighLevelDesignView): string {
  return `${view.kind} ${quoted(view.title)}`;
}

function keysText(known: ReadonlySet<string>): string {
  return known.size === 0 ? 'there are none' : [...known].join(', ');
}
