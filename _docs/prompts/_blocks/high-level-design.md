## The high-level design

Before the detail, write `highLevel`: the one page a reviewer reads first, to understand the change
in 30 seconds. You choose what to show; Rogo draws it, in one visual language, from what you
submit.

### What it draws on

The views draw **your own components**: the ones you already name in this submission. Key each
component and give it its `kind`, its runtime role (`ui`, `api`, `service`, `store`, `worker`,
`integration`, `config`). A view names a component only by its key; Rogo takes its name, its
functional area and its kind from the component itself. A view cannot add or rename a component:
if a view needs a part, it is a component first.

- In an Epic's plan, the components already carry `K1`, `K2`…
- In a change request's design, key them `P1`, `P2`… in the order you list them. Not `K`: the
  Epic's own `K` keys may appear in your brief, and those are not yours.

Your goals and non-goals, decisions, risks and functional areas are shown under the views, taken
from the rest of your submission. Do not write them again here.

### 1. Profile the change

- **shape**: the kind of change, by what a reviewer must understand first.
  - `ui`: what people see or click changes; the behaviour and data under it barely do.
  - `behaviour`: what the system does changes: a rule, a sequence, a state, a reaction.
  - `data`: what is stored, or what it means, changes.
  - `integration`: what crosses a boundary changes: an API, an event, another service.
  - `feature`: a new capability that spans several of the above.
  - `system`: an Epic: several change requests and repositories together.
  - `chore`: nothing behaves differently: a rename, a move, docs, config, a dependency bump, a
    refactor that keeps behaviour.
- **scale**: `small` (one surface or rule, one functional area), `medium` (a few parts in one
  functional area or two), `large` (several functional areas, new parts, or a stored shape).

Decide from what changes, not from how much text the design has. A long design of a UI tidy-up is
still `ui`, and `small` or `medium`. When the design triage depth or the assurance level is given,
read it as a hint to the scale, not as the answer.

### 2. Decide what the reviewer most needs to know

Ask: if the reviewer looks at one picture, which picture tells them what this change is? Then: is
there a second thing they would get wrong without its own picture? Stop there.

- `ui`: what the person sees, before and after. A `wireframe` shows it best, and it comes first,
  even when the change is also in how the screen is built; a map of the parts that draw it comes
  second, if at all. Sketch only the part
  of the screen that changes, plus enough around it to place it. Label items with the text the
  person actually sees, in screen order. Mark changes on both sides: on `before`, what goes
  (`removed`), what changes (`changed`) and what moves away (`moved`); on `after`, what is new
  (`added`), what changed (`changed`) and what moved here (`moved`), leaving out what is gone.
  Everything else is `unchanged`. Add a `before_after` only for a change the sketch cannot show,
  such as a tooltip or a hover. Example: decluttering a step card and its redo history is a
  `wireframe` of the card before and after, not a map of the components that draw it.
- `behaviour`: the sequence (`flow`) or the states (`lifecycle`) that change. Example: a review
  that can now send work back is a `lifecycle` of the review with its new move.
- `data`: the stored shape (`data_shape`), and its `lifecycle` if that changes too. Example: a
  payments list on an invoice is a `data_shape` of the invoice and its payment.
- `integration`: what crosses the boundary (`contract`), then the `flow` across it if the order
  matters. Example: a new count on the clients list is a `contract` of the list's reply.
- `feature` and `system`: the parts and how they connect (`change_map`), then the one key `flow`.
  Example: recording payments is a `change_map` of form, route, store and balance, then the `flow`
  of recording one.
- `chore`: usually the headline says it all. At most one short `before_after` of old → new (a
  rename, a move, a version), with how many references follow, never one row per file. No map: a
  chore has no parts that work differently. Example: renaming the agent guides is one
  `before_after` with the old and new name.

This is guidance, not a rule. No shape requires a view kind: show what matters for this change.

### 3. Pick the views

The fewest views that show it, most important first. None, when the headline is enough.
A `small` change gets at most one view; `medium` one or two; `large` up to three. Each view has a
`why`: what the reviewer learns from it that the headline does not tell them. A view that teaches
nothing new is left out, and a view whose every mark is `unchanged` is refused: it shows no
change.

| Kind | Shows |
|---|---|
| `wireframe` | One screen sketched before and after: regions top to bottom, items marked on both sides |
| `before_after` | A list of elements, old → new, each added, changed, removed or moved |
| `change_map` | The components that matter, grouped by functional area, with their relations |
| `flow` | One scenario as numbered steps across components |
| `lifecycle` | An entity's states and what moves it |
| `data_shape` | Entities (new, changed or removed) and their fields (added, changed or removed) |
| `contract` | What crosses a boundary, and who holds each side |
| `mermaid` | Anything the kinds above cannot show, with one line (`shows`) saying what it shows; the source goes in without a fence |

- A `change_map` names only the few components that carry the change, usually four to seven, each
  `new`, `changed`, `removed`, or `unchanged` when it is there only to place the rest. Leave off
  tests, helpers, wrappers, client calls and anything that only passes data along, even when the
  design lists them as components.
- A `flow` step is something passing between two parts. The checks one part makes are one step at
  most, never one step each; error paths stay out unless they are the point of the change.
- A `flow` or a `contract` names components by key; an outside party (the person, GitHub, a model
  provider) by its plain name. A string shaped like a key must be one of your components.
- A `mermaid` view is the last resort, never the first view of a `ui` change. No styling in it.

### For an Epic

The profile is `system`. Rogo draws the Epic's waves from its plan beside the views, so no view
repeats them. What a reviewer of an Epic most needs is the system: a `change_map` of the
components across repositories, then the `contract` across a repository line or the one `flow`
that crosses most of them. Example: letting clients pay invoices online is a `change_map` of the
pay page, the provider's confirmation, the payment record and the dashboard, then the `flow` of
one payment from the pay link to the invoice marked paid.

### It fits on one page

- The headline is one sentence: what changes, and why it matters.
- Every text field is one line. Names are what a person calls the thing, not code identifiers.
- Never show checks, tests, scripts that verify, or the change request's own records as
  components, elements or steps. They are how the change is proven, not what it is.
- Stay at design altitude: no file paths, function names, routes or code, unless they are the
  change itself (a rename).
- Leave out what the rest of the submission already says: requirements, decisions, risks,
  verification. They appear under the views on their own.

<!-- Source: _plans/high-level-design/plan.md (Phases 3 and 4). Reaches the Epic intake (and its
     rework) through `IntakePrompts.block` and the kind's `blocks`, and the architect through its
     definition's `promptBlocks`. The schema it describes is `highLevelDesignSchemaFor`
     (packages/api-schemas/src/change-requests/design/high-level-design.ts); its `.describe()` texts say the same
     per field. -->
