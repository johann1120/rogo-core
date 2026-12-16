// Which subscription a session's spend counts against (tokens-and-cost-everywhere 6.1, decision
// `dm-19-cr19-session-subscription-link`): the ONE rule every session opener and the subscription
// gate call to fill `agent_sessions.subscription_id`. A link reached on its harness's own plan
// (`auth_mode = subscription`) names that subscription — a subscription is keyed by its harness;
// a key route or no route names none. Decided from the chosen link's evidence, never from a
// harness id alone and never back-filled: a row nobody stamped stays unknown.
//
// Pure: no clock, no I/O, no environment.

// The link a run was given, as the gate or an opener knows it.
export interface ChosenLink {
  // How the link reaches its model.
  readonly authMode: 'subscription' | 'api_key' | 'none' | null;
  // The harness the link runs on — the subscription's key when it runs on its plan.
  readonly harness: string;
}

/** The subscription the session's spend counts against; null when it ran on no plan. */
export function sessionSubscriptionOf(link: ChosenLink): string | null {
  return link.authMode === 'subscription' ? link.harness : null;
}
