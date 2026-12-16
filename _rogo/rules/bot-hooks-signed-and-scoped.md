---
id: rule.bot-hooks-signed-and-scoped
title: Every hook delivery is signed and scoped
description: A hook goes only to an active subscription of the event's customer, or the operations System's (every customer's); it carries no record content and is signed with HMAC-SHA256.
kind: rule
status: active
concerns: [security, boundaries]
activities:
  designer: >
    A design that tells a bot something happened sends it a signed hook with ids and links, to
    the subscriptions of the event's customer and the operations System's only, and leaves the
    content to the bot's tools.
  coder: >
    Write deliveries only in the bot-hooks fold and redelivery, from the subscriptions
    `deliversTo` keeps (the event's customer's, and the operations System's: of no customer and
    not built in); sign
    each POST with X-Rogo-Signature sha256=HMAC(secret, raw body); put ids, states and API
    links in the body, never record content, transcripts or findings' text.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a delivery written for a subscription of another customer, for a subscription of no
    customer whose System has a customer or is built in, or by any scope check but `deliversTo`;
    a customer System's subscription made without its customer; a hook made on a built-in
    System; a POST without the signature or signed over anything but the raw body sent, a hook
    body carrying record content, or a secret returned after create. Cite the file and name the
    test.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [bot-hooks]
paths:
  - apps/api/src/run-insights/core/bot-hooks
  - apps/api/src/run-insights/infrastructure/events/bot-hooks
  - apps/api/src/run-insights/features/bot-hooks
level: judgement
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Fold the event through the bot-hooks fold, keyed by the event's customer and checked by `deliversTo`, and sign the raw body.
denyHint: A hook goes unsigned, to another customer, or with record content; name the file.
examples:
  good:
    - apps/api/src/platform/features/middleware/systems.ts
owner: platform
---

## Statement

A hook delivery goes only to its own customer's subscriptions, or to the operations System's.
Every delivery is signed, and its body carries no record content.

Who receives a delivery (_plans/change-request-agent-interface.md, 5.5):

- A hook delivery is written only for an active subscription whose System's customer is the
  event's customer, or for the operations System's subscription.
- The operations System's subscription has no customer, and receives every customer's events of
  its types.
- A customer System's subscription always carries its customer, and receives that customer's
  events only.
- A subscription of no customer on a System that has one receives nothing.
- The operations System is the System of no customer that is not built in.
- Rogo's built-in Systems (the Dispatcher) have no customer either, and take no hook: `create`
  refuses `BUILT_IN`, and a subscription of no customer on one receives nothing.
- Live delivery and a redelivery make the one check, `deliversTo`
  (`run-insights/core/bot-hooks/domain.ts`).

What a delivery carries:

- The body carries ids, states and API links, never record content.
- Every POST carries `X-Rogo-Signature: sha256=<HMAC-SHA256(secret, raw body)>`, `X-Rogo-Event`
  and `X-Rogo-Delivery`.
- The secret is returned once, when the subscription is made, and kept encrypted.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

A hook URL is outside Rogo: whatever it receives may be logged or forwarded. Scoping by the
event's customer keeps one customer's runs from reaching another's bot. The operations System is
the one exception, and a deliberate widening: the operator watches every customer's change
requests, so its hook is Rogo's own and sees them all — which is why only the operations System
may hold one, not any System that merely has no customer, and a bug in the check leaks one customer's events to another's System. The rest
holds for it too: the signature lets the bot refuse a forged or replayed-with-changes body, and
keeping content out of the body leaves the routes' guard the only thing deciding what a machine
token reads.
