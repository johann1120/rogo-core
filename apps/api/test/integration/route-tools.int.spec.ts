import { SITE_ROUTES } from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CHANGE_REQUEST_CATALOG,
  CHANGE_REQUEST_KINDS,
} from '../../src/change-requests/core/next-actions/change-request.js';
import { PARK_CATALOG, PARK_KINDS } from '../../src/change-requests/core/next-actions/park.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { toolsets } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import {
  accessOf,
  offerable,
  offeredPermission,
} from '../../src/platform/core/agent-toolsets/tool-access.js';
import { routeAccess } from '../../src/platform/features/middleware/route-access.js';
import { type Permission, ROLES, roleHolds } from '../../src/shared/core/domain/permission.js';
import { FORM_FIELDS, type FormFields, HANDLER_PARSED } from '../_helpers/form-fields.js';
import { mounted } from '../_helpers/mounted-routes.js';
import { ROUTE_TOOLS, type RouteTool } from '../_helpers/route-tools.js';
import { SITE_ROUTE_GROUPS } from '../_helpers/site-route-tools.js';
import { TOOLS_WITHOUT_ROUTE } from '../_helpers/tools-without-route.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);

const holdersOf = (permission: Permission | null | undefined): string =>
  permission == null ? '' : ROLES.filter((role) => roleHolds(role, permission)).join(' ');

const keysOf = (schema: unknown): string[] => {
  const { def } = schema as { def: Record<string, unknown> };
  if (def['type'] === 'object') return Object.keys(def['shape'] as object);
  if (def['type'] === 'pipe') return keysOf(def['in']);
  if (def['type'] === 'union')
    return [...new Set((def['options'] as unknown[]).flatMap((option) => keysOf(option)))];
  if (def['innerType'] !== undefined) return keysOf(def['innerType']);
  throw new Error(`No fields to read in a ${String(def['type'])}`);
};

const toolFields = (tool: string, inside: string | undefined): string[] => {
  const shape = toolsets()
    .flatMap((set) => set.tools)
    .find((row) => row.name === tool)?.inputShape;
  if (shape === undefined) throw new Error(`No tool ${tool}`);
  return Object.entries(shape).flatMap(([field, schema]) =>
    field === inside ? keysOf(schema) : [field],
  );
};

const actFields = (kind: string): string[] => {
  const entry = new Map(
    Object.entries({ ...CHANGE_REQUEST_CATALOG, ...PARK_CATALOG } as Record<
      string,
      { args?: { schema: unknown } }
    >),
  ).get(kind);
  return entry?.args === undefined ? [] : keysOf(entry.args.schema);
};

const ENTRIES = new Map<string, RouteTool>(Object.entries(ROUTE_TOOLS));

async function operatorApp() {
  const people = new FakePeopleStore();
  await people.bootstrap(['operator']);
  const { app, rows } = mounted('development', people);
  const routes = rows.flatMap(({ method, path, people: guard, body }) => {
    const apiPath = path.slice('/api'.length);
    const access = path.startsWith('/api/')
      ? routeAccess(method, apiPath, guard?.frozen)
      : undefined;
    return access === undefined ? [] : [{ key: `${method} ${apiPath}`, access, body }];
  });
  return { app, routes, people };
}

async function offeredTo(app: Parameters<typeof request>[0], user = 'operator') {
  const listed = await request(app)
    .post('/api/agent-tools/mcp')
    .set({
      'x-test-user': user,
      'x-rogo-client': 'claude_code',
      accept: 'application/json, text/event-stream',
    })
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const data = listed.text.split('\n').find((line) => line.startsWith('data: '));
  const body = (data === undefined ? listed.body : JSON.parse(data.slice(6))) as {
    result?: { tools: { name: string }[] };
  };
  return new Set((body.result?.tools ?? []).map((tool) => tool.name));
}

const toolOf = (entry: RouteTool): string | null => {
  if (typeof entry === 'string') return entry;
  if ('tool' in entry) return entry.tool;
  return 'act' in entry ? 'act' : null;
};

const KINDS = new Set<string>([...PARK_KINDS, ...CHANGE_REQUEST_KINDS]);

function permissionOf(name: string): Permission | null | undefined {
  for (const { id, tools } of toolsets()) {
    if (!tools.some((tool) => tool.name === name)) continue;
    const access = accessOf(id, name);
    if (access !== undefined && offerable(access)) return offeredPermission(access);
  }
  return undefined;
}

function toolProblems(tool: string, explained: boolean, needed: Permission | null | undefined) {
  const needs = permissionOf(tool);
  const differs = holdersOf(needs) !== holdersOf(needed);
  if (differs === explained) return [];
  return [
    differs
      ? `the route needs ${String(needed)}, ${tool} needs ${String(needs)}`
      : 'no difference to explain',
  ];
}

function entryProblems(
  entry: RouteTool,
  offered: ReadonlySet<string>,
  needed: Permission | null | undefined,
): string[] {
  if (typeof entry !== 'string') {
    if ('noTool' in entry) return [];
    if ('act' in entry) return KINDS.has(entry.act) ? [] : [`act has no kind ${entry.act}`];
  }
  const tool = typeof entry === 'string' ? entry : entry.tool;
  return [
    ...(offered.has(tool) ? [] : [`${tool} is not offered`]),
    ...toolProblems(tool, typeof entry !== 'string', needed),
  ];
}

function fieldsOf(entry: RouteTool, inside: string | undefined): string[] | null {
  if (typeof entry === 'string') return toolFields(entry, inside);
  if ('tool' in entry) return toolFields(entry.tool, inside);
  return 'act' in entry ? actFields(entry.act) : null;
}

function formProblems(form: string[], { fields = {} }: FormFields, has: ReadonlySet<string>) {
  const explained = new Map(Object.entries(fields));
  return [
    ...form.flatMap((field) => {
      const why = explained.get(field);
      if (why === undefined) return has.has(field) ? [] : [`${field} is not in the tool`];
      if (has.has(field)) return [`${field} is in the tool`];
      return 'as' in why && !has.has(why.as) ? [`the tool has no ${why.as}`] : [];
    }),
    ...[...explained.keys()]
      .filter((field) => !form.includes(field))
      .map((field) => `the form has no ${field}`),
  ];
}

describe('every route a person can reach', () => {
  it('names its tool or why it has none, and nothing else is named', async () => {
    const { routes } = await operatorApp();
    const mountedKeys = new Set(routes.map((route) => route.key));
    expect([...mountedKeys].filter((key) => !ENTRIES.has(key))).toEqual([]);
    expect([...ENTRIES.keys()].filter((key) => !mountedKeys.has(key))).toEqual([]);
  });

  it('names a tool a person’s editor is offered, under the permission of the route', async () => {
    const { app, routes } = await operatorApp();
    const offered = await offeredTo(app);
    const wrong = routes.flatMap(({ key, access }) => {
      const entry = ENTRIES.get(key);
      return entry === undefined
        ? []
        : entryProblems(entry, offered, access.permission).map((problem) => `${key}: ${problem}`);
    });
    expect(wrong).toEqual([]);
  });

  it('has a tool with every field of its form, or says why one is left out', async () => {
    const { routes } = await operatorApp();
    const forms = new Map(Object.entries(FORM_FIELDS));
    const parsed = new Map(Object.entries(HANDLER_PARSED));
    const wrong = routes.flatMap(({ key, body }) => {
      const entry = ENTRIES.get(key);
      const schema = body ?? parsed.get(key);
      const form = forms.get(key) ?? {};
      const has = entry === undefined ? null : fieldsOf(entry, form.inside);
      if (schema === undefined || has === null) return [];
      forms.delete(key);
      return formProblems(keysOf(schema), form, new Set(has)).map(
        (problem) => `${key}: ${problem}`,
      );
    });
    expect([...wrong, ...[...forms.keys()].map((key) => `${key}: no form to compare`)]).toEqual([]);
  });

  it('gives every route of the site a reason, and names tools that exist', async () => {
    const { app } = await operatorApp();
    const offered = await offeredTo(app);
    const grouped = SITE_ROUTE_GROUPS.flatMap(({ routes }) => routes);
    expect(grouped.toSorted((a, b) => a.localeCompare(b))).toEqual(
      Object.keys(SITE_ROUTES).toSorted((a, b) => a.localeCompare(b)),
    );
    expect(
      SITE_ROUTE_GROUPS.flatMap(({ tools }) => tools).filter((tool) => !offered.has(tool)),
    ).toEqual([]);
  });

  it('lists every offered tool that stands for no route', async () => {
    const { app } = await operatorApp();
    const offered = await offeredTo(app);
    const ofRoutes = new Set([...ENTRIES.values()].map((entry) => toolOf(entry)));
    const listed = TOOLS_WITHOUT_ROUTE.flatMap(({ tools }) => tools);
    expect([...offered].filter((tool) => !ofRoutes.has(tool) && !listed.includes(tool))).toEqual(
      [],
    );
    expect(listed.filter((tool) => !offered.has(tool) || ofRoutes.has(tool))).toEqual([]);
  });

  it('offers a person the tools of the grants they hold now', async () => {
    const { app, people } = await operatorApp();
    const full = await offeredTo(app);
    const viewer = await people.create({
      name: 'viewer',
      identities: [{ provider: 'auth0', subject: 'viewer' }],
    });
    const grant = await people.give(viewer.id, 'viewer', {
      kind: 'customer',
      id: TEST_IDS.customerId,
    });
    const some = await offeredTo(app, 'viewer');
    await people.remove(grant.id);
    const none = await offeredTo(app, 'viewer');
    expect(some.has('explain_cr')).toBe(true);
    expect([...some].filter((tool) => !full.has(tool))).toEqual([]);
    for (const tool of ['pause_cr', 'edit_work_item', 'agent_update', 'client_create'])
      expect([full.has(tool), some.has(tool)], tool).toEqual([true, false]);
    expect(none.has('explain_cr')).toBe(false);
    expect(none.size).toBeLessThan(some.size);
  });
});
