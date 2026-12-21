import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EveryoneGrants } from '../../../src/organization/core/grants/EveryoneGrants.js';
import { FakeGrants } from '../../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { DevGrants } from '../../../src/organization/infrastructure/data/dev/DevGrants.js';
import {
  PERMISSIONS,
  type Permission,
  ROLES,
  type Role,
  roleHolds,
} from '../../../src/shared/core/domain/permission.js';

const matrix: Record<Permission, Role[]> = {
  'work.view': ['viewer', 'requester', 'product_owner', 'engineer', 'admin', 'super_admin'],
  'cr.view': ['viewer', 'requester', 'product_owner', 'engineer', 'admin', 'super_admin'],
  'work.edit': ['requester', 'product_owner', 'engineer', 'admin', 'super_admin'],
  'cr.answer': ['requester', 'product_owner', 'engineer', 'admin', 'super_admin'],
  'work.manage': ['product_owner', 'super_admin'],
  'work.control': ['product_owner', 'engineer', 'admin', 'super_admin'],
  'cr.process': ['engineer', 'admin', 'super_admin'],
  'cr.approve': ['engineer', 'admin', 'super_admin'],
  'customer.admin': ['admin', 'super_admin'],
  'rogo.view': ['super_admin'],
  'rogo.admin': ['super_admin'],
};

it.each(PERMISSIONS)('grants %s to exactly the named roles', (permission) => {
  expect(ROLES.filter((role) => roleHolds(role, permission))).toEqual(
    new Map(Object.entries(matrix)).get(permission),
  );
});

describe('EveryoneGrants', () => {
  it('answers yes to every permission, anywhere, Rogo-wide included', async () => {
    const grants = new EveryoneGrants();
    for (const permission of PERMISSIONS) {
      await expect(
        grants.read('anyone').then((view) => view.can(permission, { customerId: 'cust-1' })),
      ).resolves.toBe(true);
      await expect(
        grants.read('anyone').then((view) => view.can(permission, 'everything')),
      ).resolves.toBe(true);
      await expect(
        grants.read('anyone').then((view) => view.placesWith(permission)),
      ).resolves.toEqual([{ kind: 'everything' }]);
    }
  });
});

describe('FakeGrants', () => {
  it('holds a person to the role and customer granted', async () => {
    const grants = new FakeGrants().grant('vic', 'viewer', 'cust-1');
    await expect(
      grants.read('vic').then((view) => view.can('cr.view', { customerId: 'cust-1' })),
    ).resolves.toBe(true);
    await expect(
      grants.read('vic').then((view) => view.can('cr.process', { customerId: 'cust-1' })),
    ).resolves.toBe(false);
    await expect(
      grants.read('vic').then((view) => view.can('cr.view', { customerId: 'cust-2' })),
    ).resolves.toBe(false);
    // A grant on one customer never reaches Rogo-wide.
    await expect(
      grants.read('vic').then((view) => view.can('cr.view', 'everything')),
    ).resolves.toBe(false);
    await expect(grants.read('vic').then((view) => view.placesWith('cr.view'))).resolves.toEqual([
      { kind: 'customer', id: 'cust-1' },
    ]);
    await expect(grants.read('vic').then((view) => view.placesWith('cr.process'))).resolves.toEqual(
      [],
    );
  });

  it('gives a person it was never told of nothing', async () => {
    await expect(
      new FakeGrants()
        .read('stranger')
        .then((view) => view.can('work.view', { customerId: 'cust-1' })),
    ).resolves.toBe(false);
  });

  it("reaches every customer and Rogo-wide with '*'", async () => {
    const grants = new FakeGrants().grant('sam', 'super_admin', '*');
    await expect(
      grants.read('sam').then((view) => view.can('rogo.admin', 'everything')),
    ).resolves.toBe(true);
    await expect(
      grants.read('sam').then((view) => view.can('cr.process', { customerId: 'cust-9' })),
    ).resolves.toBe(true);
    await expect(grants.read('sam').then((view) => view.placesWith('cr.view'))).resolves.toEqual([
      { kind: 'everything' },
    ]);
  });

  it('bites at the next question once revoked', async () => {
    const grants = new FakeGrants().grant('eve', 'engineer', 'cust-1');
    await expect(
      grants.read('eve').then((view) => view.can('cr.process', { customerId: 'cust-1' })),
    ).resolves.toBe(true);
    grants.revokeAll('eve');
    await expect(
      grants.read('eve').then((view) => view.can('cr.process', { customerId: 'cust-1' })),
    ).resolves.toBe(false);
  });

  it('throws while unreachable, so a caller can fail closed', async () => {
    const grants = new FakeGrants().grant('eve', 'engineer', 'cust-1');
    grants.failWith();
    await expect(
      grants.read('eve').then((view) => view.can('cr.view', { customerId: 'cust-1' })),
    ).rejects.toThrow(/unreachable/);
    await expect(grants.read('eve').then((view) => view.placesWith('cr.view'))).rejects.toThrow(
      /unreachable/,
    );
    grants.recover();
    await expect(
      grants.read('eve').then((view) => view.can('cr.view', { customerId: 'cust-1' })),
    ).resolves.toBe(true);
  });
});

describe('DevGrants', () => {
  let dir: string;
  let file: string;

  const write = (content: unknown) => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the spec's own temp file.
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'dev-grants-'));
    file = path.join(dir, 'dev-grants.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('holds a named sub to its roles, and lets every other sub fall through to everyone', async () => {
    write({ 'dev-viewer': [{ role: 'viewer', place: { kind: 'customer', id: 'cust-1' } }] });
    const grants = new DevGrants(file, new EveryoneGrants());
    await expect(
      grants.read('dev-viewer').then((view) => view.can('cr.view', { customerId: 'cust-1' })),
    ).resolves.toBe(true);
    await expect(
      grants.read('dev-viewer').then((view) => view.can('cr.process', { customerId: 'cust-1' })),
    ).resolves.toBe(false);
    await expect(
      grants.read('dev-viewer').then((view) => view.can('cr.view', { customerId: 'cust-2' })),
    ).resolves.toBe(false);
    await expect(
      grants.read('dev-viewer').then((view) => view.placesWith('cr.view')),
    ).resolves.toEqual([{ kind: 'customer', id: 'cust-1' }]);
    await expect(
      grants.read('dev-bypass-user').then((view) => view.can('rogo.admin', 'everything')),
    ).resolves.toBe(true);
    await expect(
      grants.read('dev-bypass-user').then((view) => view.placesWith('rogo.admin')),
    ).resolves.toEqual([{ kind: 'everything' }]);
  });

  it('reads an empty list as a person who holds nothing, not as everyone', async () => {
    write({ 'dev-nobody': [] });
    const grants = new DevGrants(file, new EveryoneGrants());
    await expect(
      grants.read('dev-nobody').then((view) => view.can('work.view', { customerId: 'cust-1' })),
    ).resolves.toBe(false);
    await expect(
      grants.read('dev-nobody').then((view) => view.placesWith('work.view')),
    ).resolves.toEqual([]);
  });

  it('reads the file on every call: an edit bites without a restart', async () => {
    write({ 'dev-eng': [{ role: 'engineer', place: { kind: 'everything' } }] });
    const grants = new DevGrants(file, new EveryoneGrants());
    await expect(
      grants.read('dev-eng').then((view) => view.can('cr.process', { customerId: 'cust-1' })),
    ).resolves.toBe(true);
    write({ 'dev-eng': [{ role: 'viewer', place: { kind: 'everything' } }] });
    await expect(
      grants.read('dev-eng').then((view) => view.can('cr.process', { customerId: 'cust-1' })),
    ).resolves.toBe(false);
    await expect(
      grants.read('dev-eng').then((view) => view.can('cr.view', { customerId: 'cust-1' })),
    ).resolves.toBe(true);
  });

  it('throws on a file it cannot read or that is not the shape, so callers fail closed', async () => {
    const grants = new DevGrants(file, new EveryoneGrants());
    await expect(
      grants.read('dev-eng').then((view) => view.can('cr.view', { customerId: 'cust-1' })),
    ).rejects.toThrow();
    write({ 'dev-eng': [{ role: 'owner', place: { kind: 'everything' } }] });
    await expect(
      grants.read('dev-eng').then((view) => view.can('cr.view', { customerId: 'cust-1' })),
    ).rejects.toThrow(/ROGO_DEV_GRANTS_FILE/);
    write('{ not json');
    await expect(
      grants.read('dev-eng').then((view) => view.can('cr.view', { customerId: 'cust-1' })),
    ).rejects.toThrow();
  });

  it('parses the e2e stack’s own file', async () => {
    const e2e = path.resolve(import.meta.dirname, '../../fixtures/dev-grants.e2e.json');
    const grants = new DevGrants(e2e, new EveryoneGrants());
    await expect(
      grants.read('dev-viewer').then((view) => view.can('cr.view', { customerId: 'any' })),
    ).resolves.toBe(true);
    await expect(
      grants.read('dev-viewer').then((view) => view.can('cr.process', { customerId: 'any' })),
    ).resolves.toBe(false);
    await expect(
      grants.read('dev-engineer').then((view) => view.can('cr.process', { customerId: 'any' })),
    ).resolves.toBe(true);
    await expect(
      grants.read('dev-nobody').then((view) => view.can('work.view', { customerId: 'any' })),
    ).resolves.toBe(false);
  });
});
