// Each high-level design view as markdown (_plans/high-level-design/plan.md, 2.3): what
// `design.md` shows under `## High-level design` (Phase 6.3), where GitHub draws the Mermaid
// fences. One exhaustive switch over every kind:
//
//   change_map   → flowchart, one subgraph per functional area
//   flow         → sequenceDiagram
//   lifecycle    → stateDiagram-v2
//   data_shape   → erDiagram
//   wireframe, before_after, contract → markdown tables, the change marks kept as words
//   mermaid      → its own fence, as the model wrote it
//
// Node ids are never made from labels. A component's id is its key (`K1`, `P1`); anything else —
// an outside party, a state, an entity, a functional area — gets an id from its position (`x1`,
// `s1`, `e1`, `a1`). Every label goes through `mermaidText`, which writes each character Mermaid
// could read as syntax as an entity code (`#59;` for `;`, which broke the first prototype's
// state diagram); Mermaid decodes them when it draws. The spec runs every generated diagram
// through Mermaid's own parser.
//
// The caller resolves the parent's components (a design's `areas`, an Epic component's
// `functionalAreaId` as a one-entry list) and passes them in: a view names components only by
// key, and their name and area live on the parent.

import type { HighLevelDesignView, HighLevelDesignViewOf } from '@rogo/api-schemas';
import { collapseWhitespace } from '@rogo/api-schemas/primitives';

// One of the parent's components, as a view draws it.
export interface HighLevelDesignComponent {
  key: string;
  name: string;
  // Its functional areas. A component with several is drawn under its first; with none, under
  // `OTHER_AREA`.
  areas?: readonly string[];
}

export const OTHER_AREA = 'Other';

export function renderHighLevelDesignView(
  view: HighLevelDesignView,
  components: readonly HighLevelDesignComponent[],
): string {
  const parts = new Map(components.map((c) => [c.key, c]));
  switch (view.kind) {
    case 'change_map': {
      return fence(changeMap(view, parts));
    }
    case 'flow': {
      return fence(flow(view, parts));
    }
    case 'lifecycle': {
      return fence(lifecycle(view));
    }
    case 'data_shape': {
      return fence(dataShape(view));
    }
    case 'wireframe': {
      return wireframe(view);
    }
    case 'before_after': {
      return beforeAfter(view);
    }
    case 'contract': {
      return contract(view, parts);
    }
    case 'mermaid': {
      return `${markdownText(view.shows)}\n\n${fence(view.mermaid.trim())}`;
    }
  }
}

type Parts = ReadonlyMap<string, HighLevelDesignComponent>;

// ── Mermaid diagrams ────────────────────────────────────────────────────────

function changeMap(view: HighLevelDesignViewOf<'change_map'>, parts: Parts): string {
  // Every node the view draws: its components, then any link end it did not list.
  const marks = new Map<string, string>();
  for (const c of view.components) if (!marks.has(c.key)) marks.set(c.key, c.change);
  for (const link of view.links) {
    for (const key of [link.from, link.to]) if (!marks.has(key)) marks.set(key, 'unchanged');
  }
  // Areas in order of first appearance, `Other` last.
  const byArea = new Map<string, string[]>();
  for (const key of marks.keys()) {
    const area = areaOf(parts.get(key));
    byArea.set(area, [...(byArea.get(area) ?? []), key]);
  }
  const areas = [...byArea.keys()].filter((a) => a !== OTHER_AREA);
  if (byArea.has(OTHER_AREA)) areas.push(OTHER_AREA);

  const lines = ['flowchart LR'];
  areas.forEach((area, index) => {
    lines.push(`  subgraph a${String(index + 1)}["${mermaidText(area)}"]`);
    for (const key of byArea.get(area) ?? []) {
      const label = withMark(nameOf(key, parts), marks.get(key) ?? 'unchanged');
      lines.push(`    ${key}["${mermaidText(label)}"]`);
    }
    lines.push('  end');
  });
  for (const link of view.links) {
    const label = mermaidText(withMark(link.label, link.change));
    lines.push(`  ${link.from} ${arrowFor(link.change)}|"${label}"| ${link.to}`);
  }
  return lines.join('\n');
}

function arrowFor(change: string): string {
  if (change === 'new') return '==>';
  if (change === 'removed') return '-.->';
  return '-->';
}

function areaOf(part: HighLevelDesignComponent | undefined): string {
  const first = part?.areas?.find((area) => area.trim() !== '');
  return first?.trim() ?? OTHER_AREA;
}

function flow(view: HighLevelDesignViewOf<'flow'>, parts: Parts): string {
  // Participants in the order they first appear: the actors, then any step end not listed.
  const ids = new Map<string, string>();
  let parties = 0;
  const lines = ['sequenceDiagram', '  autonumber'];
  const participant = (value: string): string => {
    const text = value.trim();
    const known = ids.get(text);
    if (known !== undefined) return known;
    if (!parts.has(text)) parties += 1;
    const id = parts.has(text) ? text : `x${String(parties)}`;
    ids.set(text, id);
    lines.push(`  participant ${id} as ${mermaidText(nameOf(text, parts))}`);
    return id;
  };
  for (const actor of view.actors) participant(actor);
  const steps = view.steps.map((step) => ({
    from: participant(step.from),
    to: participant(step.to),
    step,
  }));
  for (const { from, to, step } of steps) {
    const arrow = step.change === 'removed' ? '--x' : '->>';
    lines.push(`  ${from}${arrow}${to}: ${mermaidText(withMark(step.what, step.change))}`);
  }
  return lines.join('\n');
}

function lifecycle(view: HighLevelDesignViewOf<'lifecycle'>): string {
  const ids = new Map<string, string>();
  const lines = ['stateDiagram-v2'];
  const state = (name: string, label: string, note: string): string => {
    const id = `s${String(ids.size + 1)}`;
    ids.set(name.trim(), id);
    lines.push(`  state "${mermaidText(label)}" as ${id}`);
    if (note.trim() !== '') lines.push(`  ${id} : ${mermaidText(note)}`);
    return id;
  };
  for (const s of view.states) {
    if (!ids.has(s.name.trim())) state(s.name, withMark(s.name, s.change), s.note);
  }
  const idOf = (name: string): string => ids.get(name.trim()) ?? state(name, name, '');
  for (const move of view.moves) {
    const from = idOf(move.from);
    const to = idOf(move.to);
    lines.push(`  ${from} --> ${to} : ${mermaidText(withMark(move.when, move.change))}`);
  }
  return lines.join('\n');
}

function dataShape(view: HighLevelDesignViewOf<'data_shape'>): string {
  const lines = ['erDiagram'];
  view.entities.forEach((entity, index) => {
    const head = `  e${String(index + 1)}["${mermaidText(withMark(entity.name, entity.change))}"]`;
    if (entity.fields.length === 0) {
      lines.push(head);
      return;
    }
    lines.push(`${head} {`);
    for (const field of entity.fields) {
      const name = erName(field.name);
      // The attribute name is an identifier; when the field's own name is not one, the comment
      // carries it in full.
      const said = name === field.name.trim() ? [] : [field.name];
      const comment = [...said, field.note].map((t) => t.trim()).filter((t) => t !== '');
      const tail = comment.length === 0 ? '' : ` "${mermaidText(comment.join(': '))}"`;
      lines.push(`    ${field.change} ${name}${tail}`);
    }
    lines.push('  }');
  });
  return lines.join('\n');
}

// An erDiagram attribute name: ASCII letters, digits and underscores, never starting with a
// digit.
function erName(name: string): string {
  const word = name
    .trim()
    .split(/\W+/)
    .filter((piece) => piece !== '')
    .join('_');
  if (word === '') return 'field';
  return /^\d/.test(word) ? `f_${word}` : word;
}

// ── Markdown tables ─────────────────────────────────────────────────────────

function wireframe(view: HighLevelDesignViewOf<'wireframe'>): string {
  const side = (title: string, regions: typeof view.before): string[] => [
    `**${title}**`,
    '',
    row(['Region', 'Item', 'Type', 'Change', 'Note']),
    row(['---', '---', '---', '---', '---']),
    ...regions.flatMap((region) => [
      row([
        `**${markdownText(region.label)}** (${region.layout})`,
        '—',
        '—',
        region.change,
        cell(region.note),
      ]),
      ...region.items.map((item) =>
        row(['', markdownText(item.label), item.type, item.change, cell(item.note)]),
      ),
    ]),
  ];
  return [
    `Surface: ${markdownText(view.surface)}`,
    '',
    ...side('Before', view.before),
    '',
    ...side('After', view.after),
  ].join('\n');
}

function beforeAfter(view: HighLevelDesignViewOf<'before_after'>): string {
  return [
    `Surface: ${markdownText(view.surface)}`,
    '',
    row(['Element', 'Change', 'Before', 'After']),
    row(['---', '---', '---', '---']),
    ...view.elements.map((e) =>
      row([markdownText(e.element), e.change, cell(e.before), cell(e.after)]),
    ),
  ].join('\n');
}

function contract(view: HighLevelDesignViewOf<'contract'>, parts: Parts): string {
  const [a = '', b = ''] = view.between.map((side) => markdownText(nameOf(side.trim(), parts)));
  return [
    `Between **${a}** and **${b}**`,
    '',
    row(['Item', 'Change', 'Note']),
    row(['---', '---', '---']),
    ...view.carries.map((c) => row([markdownText(c.item), c.change, cell(c.note)])),
  ].join('\n');
}

function row(cells: readonly string[]): string {
  return `| ${cells.join(' | ')} |`;
}

function cell(text: string | undefined): string {
  return text === undefined || text.trim() === '' ? '—' : markdownText(text);
}

// ── text ────────────────────────────────────────────────────────────────────

function nameOf(value: string, parts: Parts): string {
  return parts.get(value)?.name ?? value;
}

function withMark(text: string, change: string): string {
  return change === 'unchanged' ? text : `${text} (${change})`;
}

// Characters Mermaid may read as syntax in a label, a message or a transition, written as
// entity codes. `#` is among them, so every `#` that reaches Mermaid starts a code.
const MERMAID_SYNTAX = /["#;[\]{}|<>`:%&\\]/g;

export function mermaidText(text: string): string {
  return collapseWhitespace(text).replaceAll(
    MERMAID_SYNTAX,
    (ch) => `#${String(ch.codePointAt(0))};`,
  );
}

// Markdown inline syntax, backslash-escaped; one line, so a table row stays one row.
function markdownText(text: string): string {
  return collapseWhitespace(text).replaceAll(/[\\`*_[\]<>|~]/g, (ch) => `\\${ch}`);
}

// A fence longer than any backtick run inside, so a model's own fence cannot close it.
function fence(source: string): string {
  const longest = Math.max(0, ...[...source.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = '`'.repeat(Math.max(3, longest + 1));
  return `${ticks}mermaid\n${source}\n${ticks}`;
}
