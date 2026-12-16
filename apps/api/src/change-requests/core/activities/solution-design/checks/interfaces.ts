// `architect.interfaces` — every interface the high-level design names joins components it has
// (design-levels-adoption 5.1): an interface's `from` is one of the design's own component keys,
// and its `to` is one too, or `external` — something outside the change (a provider, a caller the
// request names). A key no component carries is an interface between nothing the reviewer can
// see.
//
// ADVISORY (principle 9): a new check never refuses the submit. What it finds is recorded on the
// delivery (`recorded-checks.ts`) and shown to the design reviewer, who weighs it; it is promoted
// to blocking only once the run record shows it never false-flags.
//
// Pure.

import { EXTERNAL_INTERFACE_END } from '@rogo/api-schemas';
import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';

// What it reads of a high-level design: the components' keys and the interfaces between them.
// A design stored before interfaces has none, and nothing to say.
export interface InterfacesDelivery {
  components: readonly { key?: string | undefined }[];
  interfaces?: readonly { id: string; from: string; to: string }[] | undefined;
}

// Each entry `I<n> → P<n>`: the interface and the end of it no component carries.
export interface InterfaceFinding {
  rule: 'interface_endpoint_unknown';
  entries: string[];
  known: string[];
}

export const architectInterfacesCheck: Check<InterfacesDelivery, null, InterfaceFinding> = {
  id: 'architect.interfaces',
  describe:
    "every interface joins components the design has: its `from` is a component's key, its `to` one too or `external`",
  mode: 'advisory',
  run: (delivery) => resultOf(delivery),
};

function resultOf(delivery: InterfacesDelivery): CheckResult<InterfaceFinding> {
  const interfaces = delivery.interfaces ?? [];
  const keys = delivery.components
    .map((component) => component.key)
    .filter((key): key is string => key !== undefined);
  const known = new Set(keys);
  const flagged = new Map<string, string[]>();
  const entries: string[] = [];
  for (const entry of interfaces) {
    const unknown = [
      ...(known.has(entry.from) ? [] : [entry.from]),
      ...(entry.to === EXTERNAL_INTERFACE_END || known.has(entry.to) ? [] : [entry.to]),
    ];
    if (unknown.length === 0) continue;
    entries.push(`${entry.id} → ${unknown.join(', ')}`);
    flag(flagged, [interfacePart(entry.id)], 'interface_endpoint_unknown');
  }
  return {
    checkId: architectInterfacesCheck.id,
    findings:
      entries.length === 0 ? [] : [{ rule: 'interface_endpoint_unknown', entries, known: keys }],
    items: itemsOf(
      'part',
      interfaces.map((entry) => interfacePart(entry.id)),
      flagged,
    ),
  };
}

// An interface as a part of the delivery — the revise part that names it (`parts.ts`).
function interfacePart(id: string): string {
  return `interface ${id}`;
}
