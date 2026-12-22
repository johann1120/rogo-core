// The next-actions subject CONTRACT (_docs/features/next-actions.md, _plans/next-actions.md 1.5):
// every registered subject — its reader, pure policy, catalog, consequences and executors, with
// the domain operations its executors call faked behind their port — is substitutable. Given a
// subject's fixture and a table of its states, it holds that:
//
//   - every offer is acted on and comes back `done`;
//   - every declared kind not offered is refused `not_offered`;
//   - a stale version is refused (`stale`, or `gone` for a subject decided once), and so is a
//     change between the guard and the executor (the
//     executor carries the version to the mutation boundary);
//   - a duplicate delivery (the same execution id) is idempotent;
//   - the policy's output is a subset of the subject's static `kinds`;
//   - offers come back keep-first, with at most one primary, the first that keeps work;
//   - the policy is pure: the same state gives the same offers;
//   - a person-only kind is refused for a System.
//
// Each subject's spec (`<subject>.contract.spec.ts` beside this file) runs it.

import { describe, expect, it } from 'vitest';

import { buildOffers, offeredKinds } from '../../../src/shared/core/next-actions/offers.js';
import {
  type ActionAudit,
  kindOf,
  type NextActionCaller,
  type SubjectRegistration,
} from '../../../src/shared/core/next-actions/ports.js';
import {
  defineSubject,
  NextActionsRegistry,
} from '../../../src/shared/core/next-actions/registry.js';
import { NextActionsService } from '../../../src/shared/core/next-actions/service.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

export interface SubjectFixture<S> {
  registration: SubjectRegistration<S>;
  // One subject id per state in the table, by the state's name; each waits on something.
  rows: readonly { name: string; id: string }[];
  // Moves the subject on to another version (another park, another cycle).
  advance(id: string): void;
  // How many times the faked domain operation took effect for this subject and kind.
  effects(id: string, kind: string): number;
  // The input an act of a kind is sent with, where its form's starting values are not one a
  // person could send (an empty reason); the form's `initial` otherwise.
  argsOf?(kind: string): Record<string, unknown> | undefined;
}

// The value, or a failed spec when it is absent.
export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

export const PERSON: NextActionCaller = { kind: 'person', by: 'person-1' };
export const SYSTEM: NextActionCaller = { kind: 'system', by: 'system:release' };

// The contract reads results only; the service spec asserts the audit lines.
const silent: ActionAudit = { acted: ignore, refused: ignore };
function ignore(): void {
  // nothing to record
  void 0;
}

export function describeSubjectContract<S>(name: string, make: () => SubjectFixture<S>): void {
  const setup = () => {
    const fixture = make();
    const registry = new NextActionsRegistry([defineSubject(fixture.registration)]);
    return { fixture, service: new NextActionsService(registry, silent) };
  };

  describe(`${name} — next-actions subject contract`, () => {
    it('has a state table to run on', () => {
      expect(make().rows.length).toBeGreaterThan(0);
    });

    it('every offer is acted on and comes back done', async () => {
      const { fixture } = setup();
      for (const row of fixture.rows) {
        const kinds = (
          await setup().service.offers({ type: fixture.registration.type, id: row.id })
        ).offers;
        for (const offer of kinds) {
          // A fresh fixture per offer: acting moves the subject on.
          const fresh = setup();
          const view = await fresh.service.offers(offer.subject);
          const same = view.offers.find((o) => o.kind === offer.kind);
          expect(same, `${row.name}: ${offer.kind} offered again`).toBeDefined();
          const result = await fresh.service.act(
            {
              subject: must(view.subject),
              kind: offer.kind,
              args:
                fixture.argsOf?.(offer.kind) ??
                (same?.mode === 'command' ? same.args?.initial : undefined),
            },
            PERSON,
            { viewer: EVERYONE },
          );
          expect(result.status, `${row.name}: ${offer.kind}`).toBe('done');
        }
      }
    });

    it('every declared kind not offered is refused', async () => {
      const { fixture, service } = setup();
      for (const row of fixture.rows) {
        const view = await service.offers({ type: fixture.registration.type, id: row.id });
        const offered = new Set(view.offers.map((o) => o.kind));
        for (const kind of fixture.registration.kinds.filter((k) => !offered.has(k))) {
          const result = await service.act({ subject: must(view.subject), kind }, PERSON, {
            viewer: EVERYONE,
          });
          expect(result.status === 'refused' && result.code, `${row.name}: ${kind}`).toBe(
            'not_offered',
          );
        }
      }
    });

    it('a stale version is refused, with the current offers', async () => {
      const { fixture, service } = setup();
      for (const row of fixture.rows) {
        const view = await service.offers({ type: fixture.registration.type, id: row.id });
        const offer = view.offers.find((o) => o.mode === 'command');
        if (offer === undefined) continue;
        fixture.advance(row.id);
        const result = await service.act(
          { subject: must(view.subject), kind: offer.kind },
          PERSON,
          { viewer: EVERYONE },
        );
        // A subject that moved is stale, or — one decided once, a ticket — waits on nothing now.
        expect(['stale', 'gone'], row.name).toContain(result.status === 'refused' && result.code);
        expect(result.status === 'refused' && Array.isArray(result.offers)).toBe(true);
        expect(fixture.effects(row.id, offer.kind)).toBe(0);
      }
    });

    it('a change between the guard and the executor is refused at the mutation boundary', async () => {
      const { fixture } = setup();
      for (const row of fixture.rows) {
        const snapshot = await fixture.registration.reader.read(row.id);
        expect(snapshot, row.name).not.toBeNull();
        const kinds = offeredKinds(fixture.registration, must(snapshot).state).filter(
          (k) => kindOf(fixture.registration.catalog, k)?.mode === 'command',
        );
        for (const kind of kinds) {
          const fresh = make();
          const before = await fresh.registration.reader.read(row.id);
          fresh.advance(row.id);
          const outcome = await must(kindOf(fresh.registration.executors, kind)).execute({
            id: row.id,
            snapshot: must(before),
            args: fresh.argsOf?.(kind) ?? argsOf(fresh.registration, kind, must(before).state),
            caller: PERSON,
            reason: null,
            executionId: `exec-${kind}`,
            viewer: EVERYONE,
          });
          expect(outcome.status === 'refused' && outcome.code, `${row.name}: ${kind}`).toBe(
            'stale',
          );
          expect(fresh.effects(row.id, kind)).toBe(0);
        }
      }
    });

    it('a duplicate delivery is idempotent by its execution id', async () => {
      const { fixture } = setup();
      for (const row of fixture.rows) {
        const snapshot = await fixture.registration.reader.read(row.id);
        const kinds = offeredKinds(fixture.registration, must(snapshot).state).filter(
          (k) => kindOf(fixture.registration.catalog, k)?.mode === 'command',
        );
        for (const kind of kinds) {
          const fresh = make();
          const at = await fresh.registration.reader.read(row.id);
          const input = {
            id: row.id,
            snapshot: must(at),
            args: fresh.argsOf?.(kind) ?? argsOf(fresh.registration, kind, must(at).state),
            caller: PERSON,
            reason: null,
            executionId: `exec-${kind}`,
            viewer: EVERYONE,
          };
          const first = await must(kindOf(fresh.registration.executors, kind)).execute(input);
          const again = await must(kindOf(fresh.registration.executors, kind)).execute(input);
          expect(first.status, `${row.name}: ${kind}`).toBe('done');
          expect(again.status, `${row.name}: ${kind} again`).toBe('done');
          expect(fresh.effects(row.id, kind)).toBe(1);
        }
      }
    });

    it("the policy's output is a subset of the static kinds, keep-first, pure", async () => {
      const { fixture } = setup();
      const declared = new Set(fixture.registration.kinds);
      for (const row of fixture.rows) {
        const snapshot = await fixture.registration.reader.read(row.id);
        const { state } = must(snapshot);
        const kinds = fixture.registration.policy(state);
        for (const kind of kinds) expect(declared.has(kind), `${row.name}: ${kind}`).toBe(true);
        expect(fixture.registration.policy(state)).toEqual(kinds);
        const offers = buildOffers(fixture.registration, row.id, must(snapshot));
        expect(buildOffers(fixture.registration, row.id, must(snapshot))).toEqual(offers);
        const firstDrop = offers.findIndex((o) => o.consequence.drops !== null);
        if (firstDrop !== -1)
          expect(offers.slice(firstDrop).every((o) => o.consequence.drops !== null)).toBe(true);
        const primaries = offers.filter((o) => o.primary);
        expect(primaries.length).toBeLessThanOrEqual(1);
        if (primaries.length === 1) {
          expect(offers[0]?.primary).toBe(true);
          expect(offers[0]?.consequence.drops).toBeNull();
        }
      }
    });

    it('a person-only kind is refused for a System', async () => {
      const { fixture, service } = setup();
      for (const row of fixture.rows) {
        const view = await service.offers({ type: fixture.registration.type, id: row.id });
        for (const offer of view.offers) {
          if (kindOf(fixture.registration.catalog, offer.kind)?.personOnly !== true) continue;
          const result = await service.act(
            { subject: must(view.subject), kind: offer.kind },
            SYSTEM,
            { viewer: EVERYONE },
          );
          expect(result.status === 'refused' && result.code, `${row.name}: ${offer.kind}`).toBe(
            'caller',
          );
          expect(fixture.effects(row.id, offer.kind)).toBe(0);
        }
      }
    });
  });
}

function argsOf<S>(registration: SubjectRegistration<S>, kind: string, state: S) {
  const entry = kindOf(registration.catalog, kind);
  return entry?.mode === 'command' && entry.args !== undefined ? entry.args.initial(state) : {};
}
