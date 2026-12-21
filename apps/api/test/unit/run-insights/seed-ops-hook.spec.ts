// The operations System's seeded hook (`prisma/seed-ops-hook.ts`;
// _plans/change-request-agent-interface.md, 7.7; _plans/work-tracking-agent-interface.md, 5.4): which stack seeds it, its stable and distinct
// secret, and that a re-seed leaves an existing hook exactly as it is.

import { hookedEventTypeSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  OPS_HOOK_EVENTS,
  OPS_HOOK_RECEIVER_URL,
  OPS_HOOK_STACKS,
  opsHookSecret,
  opsHookStackOf,
  seedOpsHook,
} from '../../../prisma/seed-ops-hook.js';
import { SecretBox } from '../../../src/shared/core/domain/secrets.js';

const OPS_SYSTEM = '00000000-0000-4000-8000-000000000304';
const HEALTH = 'h'.repeat(64);
const LOCAL = { NODE_ENV: 'development', ROGO_STACK: 'rogo-local', HEALTH_TOKEN: HEALTH };
const DEVELOP = { ...LOCAL, ROGO_STACK: 'rogo-develop' };

interface Row {
  id: string;
  systemId: string;
  customerId: string | null;
  url: string;
  events: string[];
  secretSealed: string;
  active: boolean;
  createdBy: string | null;
}

// The two calls the seed makes, over a map.
function fakeDb(rows = new Map<string, Row>()) {
  const db = {
    rows,
    botHookSubscription: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(rows.get(where.id) ?? null),
      upsert: ({ where, create }: { where: { id: string }; create: Row }) => {
        if (!rows.has(where.id)) rows.set(where.id, { ...create });
        return Promise.resolve(rows.get(where.id));
      },
    },
  };
  return db as typeof db & Parameters<typeof seedOpsHook>[0];
}

describe('which stack seeds the operations hook', () => {
  it('local and develop', () => {
    expect(opsHookStackOf(LOCAL)).toBe('rogo-local');
    expect(opsHookStackOf(DEVELOP)).toBe('rogo-develop');
  });

  it('never e2e: by its stack name, and by its sample-repo flag whatever the name', () => {
    expect(opsHookStackOf({ ...LOCAL, ROGO_STACK: 'rogo-e2e' })).toBeNull();
    expect(opsHookStackOf({ ...LOCAL, ROGO_SEED_SAMPLE_REPO: 'true' })).toBeNull();
    expect(opsHookStackOf({ ...DEVELOP, ROGO_SEED_SAMPLE_REPO: 'true' })).toBeNull();
  });

  it('never production, whatever the stack name', () => {
    expect(opsHookStackOf({ ...LOCAL, ROGO_STACK: 'rogo', NODE_ENV: 'production' })).toBeNull();
    expect(opsHookStackOf({ ...LOCAL, NODE_ENV: 'production' })).toBeNull();
    expect(opsHookStackOf({ ...DEVELOP, NODE_ENV: 'production' })).toBeNull();
  });

  it('never a process that was not told its stack', () => {
    expect(opsHookStackOf({ NODE_ENV: 'development' })).toBeNull();
    expect(opsHookStackOf({ ...LOCAL, ROGO_STACK: 'unknown' })).toBeNull();
  });
});

describe('the operations hook secret', () => {
  it('is the same every time it is derived', () => {
    expect(opsHookSecret(LOCAL, 'rogo-local')).toBe(opsHookSecret({ ...LOCAL }, 'rogo-local'));
    expect(opsHookSecret(LOCAL, 'rogo-local')).toMatch(/^rhs_[A-Za-z0-9_-]{43}$/);
  });

  it('differs between local and develop, even under one HEALTH_TOKEN', () => {
    expect(opsHookSecret(LOCAL, 'rogo-local')).not.toBe(opsHookSecret(DEVELOP, 'rogo-develop'));
  });

  it('follows the seal key: BOT_HOOKS_SECRET_KEY over HEALTH_TOKEN', () => {
    const keyed = { ...LOCAL, BOT_HOOKS_SECRET_KEY: 'k'.repeat(32) };
    expect(opsHookSecret(keyed, 'rogo-local')).not.toBe(opsHookSecret(LOCAL, 'rogo-local'));
  });

  it('is ROGO_OPS_HOOK_SECRET when the stack sets it', () => {
    expect(opsHookSecret({ ...LOCAL, ROGO_OPS_HOOK_SECRET: 'given-secret' }, 'rogo-local')).toBe(
      'given-secret',
    );
  });

  it('cannot be derived without a key', () => {
    expect(opsHookSecret({ ROGO_STACK: 'rogo-local' }, 'rogo-local')).toBeNull();
  });
});

describe('seeding the operations hook', () => {
  it('takes every cr.signal.* and work.signal.* type and nothing else', () => {
    expect(OPS_HOOK_EVENTS).toEqual(
      hookedEventTypeSchema.options.filter(
        (type) => type.startsWith('cr.signal.') || type.startsWith('work.signal.'),
      ),
    );
    expect(OPS_HOOK_EVENTS.length).toBeGreaterThan(0);
  });

  it('takes the five work.signal.* types (_plans/work-tracking-agent-interface.md, 5.4)', () => {
    expect(OPS_HOOK_EVENTS.filter((type) => type.startsWith('work.signal.'))).toEqual([
      'work.signal.ready_to_close',
      'work.signal.plan_moved',
      'work.signal.stale',
      'work.signal.proposal_decided',
      'work.signal.proposal_created',
    ]);
  });

  it('a row made before the work signals is kept as it is, and reports them missing', async () => {
    const db = fakeDb();
    await seedOpsHook(db, DEVELOP, OPS_SYSTEM);
    const id = OPS_HOOK_STACKS['rogo-develop'].subscriptionId;
    const made = db.rows.get(id);
    if (made === undefined) throw new Error('the first seed made no row');
    const before = { ...made, events: made.events.filter((type) => type.startsWith('cr.signal.')) };
    db.rows.set(id, before);
    expect(await seedOpsHook(db, DEVELOP, OPS_SYSTEM)).toEqual({
      outcome: 'kept',
      stack: 'rogo-develop',
      missing: OPS_HOOK_EVENTS.filter((type) => type.startsWith('work.signal.')),
    });
    expect(db.rows.get(id)).toEqual(before);
  });

  it('local and develop each make their own row, sealed with the key the api opens it with', async () => {
    const db = fakeDb();
    expect(await seedOpsHook(db, LOCAL, OPS_SYSTEM)).toEqual({
      outcome: 'created',
      stack: 'rogo-local',
      missing: [],
    });
    expect(await seedOpsHook(db, DEVELOP, OPS_SYSTEM)).toMatchObject({ outcome: 'created' });
    const local = db.rows.get(OPS_HOOK_STACKS['rogo-local'].subscriptionId);
    const develop = db.rows.get(OPS_HOOK_STACKS['rogo-develop'].subscriptionId);
    expect(local).toMatchObject({
      systemId: OPS_SYSTEM,
      customerId: null,
      url: OPS_HOOK_RECEIVER_URL,
      events: [...OPS_HOOK_EVENTS],
      active: true,
      createdBy: 'seed',
    });
    const box = new SecretBox(`bot-hooks:${HEALTH}`);
    expect(box.open(local?.secretSealed ?? '')).toBe(opsHookSecret(LOCAL, 'rogo-local'));
    expect(box.open(develop?.secretSealed ?? '')).toBe(opsHookSecret(DEVELOP, 'rogo-develop'));
    expect(OPS_HOOK_STACKS['rogo-local'].subscriptionId).not.toBe(
      OPS_HOOK_STACKS['rogo-develop'].subscriptionId,
    );
  });

  it('a re-seed rotates nothing and leaves the operator`s edits; a missing signal is reported', async () => {
    const db = fakeDb();
    await seedOpsHook(db, LOCAL, OPS_SYSTEM);
    const id = OPS_HOOK_STACKS['rogo-local'].subscriptionId;
    const made = db.rows.get(id);
    if (made === undefined) throw new Error('the first seed made no row');
    const edited = {
      ...made,
      url: 'https://elsewhere.test/hooks',
      events: ['cr.signal.needs_you'],
      active: false,
    };
    db.rows.set(id, edited);
    const again = await seedOpsHook(
      db,
      { ...LOCAL, ROGO_OPS_HOOK_SECRET: 'a-new-secret' },
      OPS_SYSTEM,
    );
    expect(again).toEqual({
      outcome: 'kept',
      stack: 'rogo-local',
      missing: OPS_HOOK_EVENTS.filter((type) => type !== 'cr.signal.needs_you'),
    });
    expect(db.rows.get(id)).toEqual(edited);
  });

  it('e2e and production make no row', async () => {
    const db = fakeDb();
    const e2e = { ...LOCAL, ROGO_STACK: 'rogo-e2e', ROGO_SEED_SAMPLE_REPO: 'true' };
    expect(await seedOpsHook(db, e2e, OPS_SYSTEM)).toMatchObject({ outcome: 'skipped' });
    const prod = { ...LOCAL, ROGO_STACK: 'rogo', NODE_ENV: 'production' };
    expect(await seedOpsHook(db, prod, OPS_SYSTEM)).toMatchObject({ outcome: 'skipped' });
    expect(db.rows.size).toBe(0);
  });

  it('no key to seal with: skipped, no row', async () => {
    const db = fakeDb();
    const bare = { NODE_ENV: 'development', ROGO_STACK: 'rogo-develop' };
    expect(await seedOpsHook(db, bare, OPS_SYSTEM)).toMatchObject({ outcome: 'skipped' });
    expect(db.rows.size).toBe(0);
  });
});
