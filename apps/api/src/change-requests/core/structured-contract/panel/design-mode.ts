// What the two design consolidate modes share (_plans/design-panel.md D3, _plans/mvp-rework/
// 09-design-panel.md "Contracts and consolidate modes"): the ranks a design's items take on the
// panel's one scale, and the compact-line renderer each mode shows a member's design with. Each
// design contract keeps its own mode in its own folder (`activities/solution-design/
// consolidate.ts`, `activities/detailed-design/consolidate.ts`): which items its payload has, and
// how its delivery reads. A member's payload is never shown as JSON — every field as a line of
// text (`_docs/mvp_design_agent_system.md`, "compact lines, no JSON").
//
// Pure: no I/O, no clock.

import type { PanelItem, PanelItemRank, PanelMemberOutput } from './consolidate-mode.js';

// A decision's rank: a one-way door is a blocker — it can only land on a one-way decision of the
// consolidated design, or be dropped with a reason; a two-way decision is major.
export function rankDecision(reversibility: 'one_way' | 'two_way'): PanelItemRank {
  return reversibility === 'one_way' ? 'blocker' : 'major';
}

// A risk's rank, by its severity.
export function rankRisk(severity: 'low' | 'medium' | 'high'): PanelItemRank {
  if (severity === 'high') return 'major';
  if (severity === 'medium') return 'minor';
  return 'note';
}

// A member's heading: its key, the family it ran on and its agent row's name.
export function memberHeading(member: PanelMemberOutput): string {
  const family = member.family ?? 'family unknown';
  const name = member.agentName === undefined ? '' : `, ${member.agentName}`;
  return `### ${member.key} (${family}${name})`;
}

// The items a disposition names, one line each: id, rank, what it says.
export function itemLines(items: readonly PanelItem[]): string[] {
  if (items.length === 0) return ['(no items)'];
  return items.map((item) => `- \`${item.id}\` · ${item.rank} — ${item.text}`);
}

// One value as text: a string as it is, a list as its entries joined by `; `, an object as its
// fields in brackets — never JSON.
function compactValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.length === 0 ? '—' : value.map((entry) => compactValue(entry)).join('; ');
  }
  if (typeof value === 'object') {
    const fields = Object.entries(value as Record<string, unknown>).filter(
      ([, field]) => field !== undefined,
    );
    const inner = fields.map(([key, field]) => `${key}: ${compactValue(field)}`).join(' · ');
    return `(${inner})`;
  }
  return '—';
}

// One object as one line: `field: value · field: value`.
function compactLine(row: Record<string, unknown>): string {
  return Object.entries(row)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${compactValue(value)}`)
    .join(' · ');
}

// A titled list of rows, one compact line each; nothing for an empty list.
export function compactSection(title: string, rows: readonly unknown[]): string[] {
  if (rows.length === 0) return [];
  return [
    `**${title}**`,
    ...rows.map((row) =>
      typeof row === 'object' && row !== null && !Array.isArray(row)
        ? `- ${compactLine(row as Record<string, unknown>)}`
        : `- ${compactValue(row)}`,
    ),
  ];
}

// Every member, in panel order, each as the mode renders it, separated by a blank line.
export function renderEachMember(
  members: readonly PanelMemberOutput[],
  render: (member: PanelMemberOutput) => string[],
): string {
  return members
    .map((member) => [memberHeading(member), '', ...render(member)].join('\n'))
    .join('\n\n');
}
