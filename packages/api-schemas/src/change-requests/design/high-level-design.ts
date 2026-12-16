// The high-level design (_plans/high-level-design/plan.md, Phase 2.1): the one page a reviewer
// reads first. The model classifies the change (`profile`), says it in one sentence (`headline`)
// and picks 0–3 `views` from a fixed catalog; Rogo draws each kind in one visual language.
//
// One schema for both parents. An Epic's plan carries it (its components are keyed `K1`, `K2`…)
// and so does a change request's design (its components are keyed `P1`, `P2`…: a different
// prefix because the Epic's K-keys reach every one of its change requests' requirements, so the
// architect would otherwise see two K1s). A view never adds or renames a component: it names the
// parent's components by key, and the card's name, role, area and kind come from the parent.
//
//   highLevelDesignSchemaFor(keyPattern)   the factory; the key pattern is the only parameter
//   epicHighLevelDesignSchema              K-keys, for the Epic plan (Phase 5)
//   designHighLevelDesignSchema            P-keys, for the solution design (Phase 6)
//   highLevelDesignSchema                  either prefix, for readers (the web view, Phase 7)
//
// What zod cannot see — that a key names a component the parent really has, and that a view
// shows something changing — is checked by the shared gate checks in
// `apps/api/src/change-requests/core/domain/high-level-design.ts`.
//
// Published-shape rules (they reach the model through `z.toJSONSchema`):
//   - every field is `.describe()`d: that text is the model's only instruction for the field;
//   - the view union carries `.meta({ type: 'object' })`: a bare `oneOf` names no type, and a
//     field whose published schema names no type has arrived on the rig as a JSON string
//     (`designAssumptionsSchema` in solution-design.ts);
//   - no `.meta({ id })` and no recursion: either puts a `$ref` in the JSON schema, and a `$ref`
//     makes the whole submit tool advertise untyped (`advertised-shape.ts`).

import { z } from 'zod';

// ── component keys ──────────────────────────────────────────────────────────

// An Epic plan's components (`proposal.ts`, `componentKey`).
export const EPIC_COMPONENT_KEY_PATTERN = /^K\d+$/;
// A solution design's components.
export const DESIGN_COMPONENT_KEY_PATTERN = /^P\d+$/;
// Either: what a reader accepts when it does not know (or care) which parent it is drawing.
export const ANY_COMPONENT_KEY_PATTERN = /^[KP]\d+$/;

// ── the profile ─────────────────────────────────────────────────────────────

export const changeShapeSchema = z
  .union([
    z
      .literal('ui')
      .describe('What people see or click changes; the behaviour and data under it barely do.'),
    z
      .literal('behaviour')
      .describe('What the system does changes: a rule, a sequence, a state, a reaction.'),
    z.literal('data').describe('What is stored, or what it means, changes.'),
    z
      .literal('integration')
      .describe('What crosses a boundary changes: an API, an event, another service.'),
    z.literal('feature').describe('A new capability spanning several of the shapes above.'),
    z
      .literal('system')
      .describe('An Epic: several change requests and repositories changing together.'),
    z
      .literal('chore')
      .describe(
        'Nothing behaves differently: a rename, a move, docs, config, a dependency bump, a ' +
          'behaviour-preserving refactor.',
      ),
  ])
  .describe('The kind of change, by what a reviewer must understand first.');
export type ChangeShape = z.infer<typeof changeShapeSchema>;

export const changeScaleSchema = z
  .union([
    z.literal('small').describe('One surface or rule, in one functional area.'),
    z.literal('medium').describe('A few parts, in one functional area or two.'),
    z.literal('large').describe('Several functional areas, new parts, or a stored shape.'),
  ])
  .describe('How big the change is, judged by what changes, not by how long the design is.');
export type ChangeScale = z.infer<typeof changeScaleSchema>;

export const changeProfileSchema = z
  .object({ shape: changeShapeSchema, scale: changeScaleSchema })
  .describe('What kind of change this is and how big: it decides which views fit.');
export type ChangeProfile = z.infer<typeof changeProfileSchema>;

// ── component kind ──────────────────────────────────────────────────────────

// A component's runtime role. Not part of the high-level design itself: both parents' components
// carry it (the Epic plan in 5.1, the design in 6.1), and the view reads it for the card's icon.
export const componentKindSchema = z
  .union([
    z.literal('ui').describe('Something people see and use: a page, a panel, a dialog.'),
    z.literal('api').describe('An entry point other code calls: routes, a tool, an endpoint.'),
    z.literal('service').describe('Logic that decides or orchestrates, called in process.'),
    z.literal('store').describe('Where data is kept: a table, a file store, a cache.'),
    z.literal('worker').describe('Work that runs on its own: a workflow, a job, a queue consumer.'),
    z
      .literal('integration')
      .describe('The edge to something outside: another service, GitHub, a model provider.'),
    z.literal('config').describe('Settings, rules or prompts that shape what the others do.'),
  ])
  .describe("The component's runtime role.");
export type ComponentKind = z.infer<typeof componentKindSchema>;
export const COMPONENT_KINDS = [
  'ui',
  'api',
  'service',
  'store',
  'worker',
  'integration',
  'config',
] as const satisfies readonly ComponentKind[];

// ── change marks ────────────────────────────────────────────────────────────

// On what a person sees (a wireframe's regions and items, a before/after element).
export const elementChangeSchema = z
  .enum(['added', 'changed', 'removed', 'moved', 'unchanged'])
  .describe(
    'How this changes: added, changed, removed, moved, or unchanged (shown only to place the rest).',
  );
export type ElementChange = z.infer<typeof elementChangeSchema>;

// On a part of the system (a component, a link, a step, a state, a move, an entity).
export const partChangeSchema = z
  .enum(['new', 'changed', 'removed', 'unchanged'])
  .describe(
    'How this changes: new, changed, removed, or unchanged (shown only to place the rest).',
  );
export type PartChange = z.infer<typeof partChangeSchema>;

// On something a part holds or carries (a field, an item across a contract).
export const fieldChangeSchema = z
  .enum(['added', 'changed', 'removed', 'unchanged'])
  .describe(
    'How this changes: added, changed, removed, or unchanged (shown only to place the rest).',
  );
export type FieldChange = z.infer<typeof fieldChangeSchema>;

// Every view kind, in the catalog's order (a spec holds it equal to the union's).
export const HIGH_LEVEL_DESIGN_VIEW_KINDS = [
  'wireframe',
  'before_after',
  'change_map',
  'flow',
  'lifecycle',
  'data_shape',
  'contract',
  'mermaid',
] as const satisfies readonly HighLevelDesignViewKind[];

// ── the schema ──────────────────────────────────────────────────────────────

const TITLE = z.string().min(1).max(80).describe('The view’s title, one short line.');
const WHY = z
  .string()
  .min(1)
  .max(120)
  .describe('What the reviewer learns from this view that the headline does not tell them.');

// A wireframe names no component, so it is the same view under every key pattern — and the
// one a markdown text may carry in a ```wireframe fence (`wireframe-fence.ts`).
const wireframeItem = z.object({
  label: z.string().min(1).max(50).describe('The visible text, or what the item is.'),
  type: z
    .enum(['text', 'heading', 'button', 'link', 'chip', 'input', 'list', 'icon', 'meta', 'image'])
    .describe('What kind of thing it is on the screen.'),
  change: elementChangeSchema,
  note: z.string().max(60).optional().describe('One short line, only when the mark needs it.'),
});
const wireframeRegion = z.object({
  label: z
    .string()
    .min(1)
    .max(40)
    .describe("What this region is, e.g. 'Header', 'Step card footer'."),
  layout: z.enum(['row', 'column']).describe('How its items sit: side by side, or stacked.'),
  change: elementChangeSchema,
  note: z.string().max(60).optional().describe('One short line, only when the mark needs it.'),
  items: z
    .array(wireframeItem)
    .max(8)
    .describe("The region's items in screen order, each with its visible text."),
});

export const wireframeViewSchema = z
  .object({
    kind: z.literal('wireframe').describe('One screen sketched before and after.'),
    title: TITLE,
    why: WHY,
    surface: z.string().min(1).max(80).describe('The screen, or the part of it, sketched.'),
    before: z
      .array(wireframeRegion)
      .min(1)
      .max(8)
      .describe(
        'Regions top to bottom as the screen is today. Mark what goes (removed), what ' +
          'changes (changed) and what moves away (moved).',
      ),
    after: z
      .array(wireframeRegion)
      .min(1)
      .max(8)
      .describe(
        'The same regions after the change, in screen order. Mark what is new (added), what ' +
          'changed (changed) and what moved here (moved); leave out what is gone.',
      ),
  })
  .describe(
    'A wireframe: one screen before and after, regions top to bottom, changes marked on both sides.',
  );
export type WireframeView = z.infer<typeof wireframeViewSchema>;

// The view catalog and the whole high-level design, for one key pattern. Every reference to one
// of the parent's components is a string matching `keyPattern`.
export function highLevelDesignSchemaFor(keyPattern: RegExp) {
  const keys = `matching ${keyPattern.source}`;
  const componentKey = z
    .string()
    .regex(keyPattern)
    .describe(`The key of one of the parent's own components (${keys}).`);
  // A component, or someone outside the system.
  const party = z
    .string()
    .min(1)
    .max(40)
    .describe(
      `The key of one of the parent's own components (${keys}), or the plain name of an outside ` +
        'party such as the person or GitHub. A string shaped like a key must name an existing ' +
        'component.',
    );

  const beforeAfter = z
    .object({
      kind: z.literal('before_after').describe('A list of elements, old → new.'),
      title: TITLE,
      why: WHY,
      surface: z.string().min(1).max(80).describe('The screen or part of it, or what is renamed.'),
      elements: z
        .array(
          z.object({
            element: z.string().min(1).max(60).describe('What the element is.'),
            change: elementChangeSchema,
            before: z.string().max(100).describe('How it is today; empty when added.'),
            after: z.string().max(100).describe('How it is after the change; empty when removed.'),
          }),
        )
        .min(1)
        .max(10)
        .describe('Each element that changes, old → new.'),
    })
    .describe(
      "A before/after list: elements old → new — UI details a sketch can't show, or a chore's renames.",
    );

  const changeMap = z
    .object({
      kind: z.literal('change_map').describe('The components that matter and how they connect.'),
      title: TITLE,
      why: WHY,
      components: z
        .array(z.object({ key: componentKey, change: partChangeSchema }))
        .min(1)
        .max(12)
        .describe(
          "The parent's components that matter to this change, by key. Rogo draws each with " +
            'its name and functional area from the parent. No tests, no plumbing.',
        ),
      links: z
        .array(
          z.object({
            from: componentKey,
            to: componentKey,
            label: z.string().min(1).max(40).describe('What passes, or why they connect.'),
            change: partChangeSchema,
          }),
        )
        .max(16)
        .describe('How the components connect, each link from one key to another.'),
    })
    .describe('A change map: the components grouped by functional area, with their relations.');

  const flow = z
    .object({
      kind: z.literal('flow').describe('One scenario as numbered steps across components.'),
      title: TITLE,
      why: WHY,
      actors: z
        .array(party)
        .min(2)
        .max(5)
        .describe('Who takes part, left to right: component keys, or outside parties by name.'),
      steps: z
        .array(
          z.object({
            from: party,
            to: party,
            what: z.string().min(1).max(70).describe('What passes in this step, one short line.'),
            change: partChangeSchema,
          }),
        )
        .min(2)
        .max(8)
        .describe('The steps in order.'),
    })
    .describe('A flow: one scenario, step by step, across components and outside parties.');

  const lifecycle = z
    .object({
      kind: z.literal('lifecycle').describe("One entity's states and what moves it."),
      title: TITLE,
      why: WHY,
      entity: z.string().min(1).max(40).describe('What has these states.'),
      states: z
        .array(
          z.object({
            name: z.string().min(1).max(30).describe('The state, as a person names it.'),
            note: z.string().max(60).describe('What being in this state means, one short line.'),
            change: partChangeSchema,
          }),
        )
        .min(2)
        .max(7)
        .describe('The states, in the order the entity usually passes through them.'),
      moves: z
        .array(
          z.object({
            from: z.string().min(1).max(30).describe('The state it leaves, by its name.'),
            to: z.string().min(1).max(30).describe('The state it enters, by its name.'),
            when: z.string().min(1).max(50).describe('What moves it, one short line.'),
            change: partChangeSchema,
          }),
        )
        .max(10)
        .describe('What moves the entity from one state to another.'),
    })
    .describe("A lifecycle: one entity's states and the moves between them.");

  const dataShape = z
    .object({
      kind: z.literal('data_shape').describe('Entities and their fields.'),
      title: TITLE,
      why: WHY,
      entities: z
        .array(
          z.object({
            name: z.string().min(1).max(40).describe('The entity, as a person names it.'),
            change: partChangeSchema,
            fields: z
              .array(
                z.object({
                  name: z.string().min(1).max(40).describe('The field.'),
                  change: fieldChangeSchema,
                  note: z.string().max(60).describe('What it holds, one short line.'),
                }),
              )
              .max(8)
              .describe('The fields that matter to this change.'),
          }),
        )
        .min(1)
        .max(5)
        .describe('The entities whose stored shape changes, and what places them.'),
    })
    .describe('A data shape: entities and fields, each added, changed or removed.');

  const contract = z
    .object({
      kind: z.literal('contract').describe('What crosses a boundary, and who holds each side.'),
      title: TITLE,
      why: WHY,
      between: z
        .array(party)
        .length(2)
        .describe('The two sides of the boundary: component keys, or outside parties by name.'),
      carries: z
        .array(
          z.object({
            item: z.string().min(1).max(40).describe('What crosses: a field, a call, an event.'),
            change: fieldChangeSchema,
            note: z.string().max(80).describe('What it means, one short line.'),
          }),
        )
        .min(1)
        .max(8)
        .describe('What crosses the boundary.'),
    })
    .describe('A contract: what crosses a boundary between two sides.');

  const mermaid = z
    .object({
      kind: z.literal('mermaid').describe('Anything the other kinds cannot show.'),
      title: TITLE,
      why: WHY,
      shows: z.string().min(1).max(120).describe('What this diagram shows, one line.'),
      mermaid: z
        .string()
        .min(1)
        .max(3000)
        .describe('The Mermaid source, without a ``` fence and without styling.'),
    })
    .describe('A free Mermaid diagram: the escape hatch, only when no other kind fits.');

  const view = z
    .discriminatedUnion('kind', [
      wireframeViewSchema,
      beforeAfter,
      changeMap,
      flow,
      lifecycle,
      dataShape,
      contract,
      mermaid,
    ])
    .meta({ type: 'object' })
    .describe('One view, by its kind.');

  return z
    .object({
      profile: changeProfileSchema,
      headline: z
        .string()
        .min(1)
        .max(200)
        .describe('One sentence: what changes and why it matters.'),
      views: z
        .array(view)
        .max(3)
        .describe(
          'The fewest views that show what the reviewer most needs to know, most important ' +
            'first; none when the headline is enough.',
        ),
    })
    .describe(
      'The high-level design: the one page a reviewer reads first to understand the change.',
    );
}

export const epicHighLevelDesignSchema = highLevelDesignSchemaFor(EPIC_COMPONENT_KEY_PATTERN);
export const designHighLevelDesignSchema = highLevelDesignSchemaFor(DESIGN_COMPONENT_KEY_PATTERN);
export const highLevelDesignSchema = highLevelDesignSchemaFor(ANY_COMPONENT_KEY_PATTERN);

export type HighLevelDesign = z.infer<typeof highLevelDesignSchema>;
export type HighLevelDesignView = HighLevelDesign['views'][number];
export type HighLevelDesignViewKind = HighLevelDesignView['kind'];
export type HighLevelDesignViewOf<K extends HighLevelDesignViewKind> = Extract<
  HighLevelDesignView,
  { kind: K }
>;
