// Who may join a feature's hosted session room
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b). A CR
// ticket's room is joined by the ticket rule (a pending hosted-session ticket);
// a feature's session is known by `<feature>:<id>`, and only the feature knows
// whether that record is open. It registers its rule here; the realtime join
// asks it. A key whose feature registered no rule is refused.

export type SessionJoinDecision = { ok: true } | { ok: false; reason: string; unavailable?: true };

// `id` is the key's part after the feature's name; `principal` is who asks.
export type SessionJoinRule = (input: {
  id: string;
  principal: { sub: string };
  moment: 'join' | 'delivery';
}) => Promise<SessionJoinDecision>;

const _rules = new Map<string, SessionJoinRule>();

export function registerSessionJoinRule(feature: string, rule: SessionJoinRule): void {
  _rules.set(feature, rule);
}

export function findSessionJoinRule(feature: string): SessionJoinRule | undefined {
  return _rules.get(feature);
}

export function resetSessionJoinRules(): void {
  _rules.clear();
}
