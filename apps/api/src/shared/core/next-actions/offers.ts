// A subject's offers from its state (_docs/features/next-actions.md): the policy's kinds, worded by
// the catalog, each with what it keeps and drops, ordered keep-first, the first that keeps work
// primary. Pure: the same state gives the same offers.

import type { ActionOffer, OfferedSubject } from '@rogo/api-schemas';

import { kindOf, type SubjectRegistration, type SubjectSnapshot } from './ports.js';

export class OfferPolicyError extends Error {
  override readonly name = 'OfferPolicyError';
}

// The kinds the policy offers now, checked against the subject's static kinds: a policy that
// offers a kind its subject never declared is a bug, never an offer.
export function offeredKinds<S>(registration: SubjectRegistration<S>, state: S): string[] {
  const kinds = registration.policy(state);
  const declared = new Set(registration.kinds);
  const seen = new Set<string>();
  for (const kind of kinds) {
    if (!declared.has(kind))
      throw new OfferPolicyError(`subject ${registration.type} offered undeclared kind ${kind}`);
    if (seen.has(kind))
      throw new OfferPolicyError(`subject ${registration.type} offered ${kind} twice`);
    seen.add(kind);
  }
  return [...kinds];
}

export function buildOffers<S>(
  registration: SubjectRegistration<S>,
  id: string,
  snapshot: SubjectSnapshot<S>,
): ActionOffer[] {
  const subject: OfferedSubject = { type: registration.type, id, version: snapshot.version };
  const { state } = snapshot;
  const offers = offeredKinds(registration, state).map((kind): ActionOffer => {
    const entry = kindOf(registration.catalog, kind);
    if (entry === undefined)
      throw new OfferPolicyError(`subject ${registration.type}: ${kind} has no catalog entry`);
    const base = {
      subject,
      kind,
      label: entry.label(state),
      meaning: entry.meaning(state),
      consequence: registration.consequence(state, kind),
      primary: false,
    };
    if (entry.mode === 'navigate')
      return {
        ...base,
        mode: 'navigate',
        href: entry.href(state, id),
        external: entry.external === true,
      };
    const confirm = entry.confirm?.(state) ?? null;
    return {
      ...base,
      mode: 'command',
      ...(entry.args === undefined
        ? {}
        : { args: { form: entry.args.form, initial: entry.args.initial(state) } }),
      ...(confirm === null ? {} : { confirm }),
    };
  });
  return keepFirst(offers);
}

// Every offer that keeps the work before any that drops some, each group in the policy's order;
// the first that keeps work is primary.
export function keepFirst(offers: readonly ActionOffer[]): ActionOffer[] {
  const keeps = offers.filter((offer) => offer.consequence.drops === null);
  const drops = offers.filter((offer) => offer.consequence.drops !== null);
  return [...keeps, ...drops].map((offer, index) => ({
    ...offer,
    primary: index === 0 && offer.consequence.drops === null,
  }));
}
