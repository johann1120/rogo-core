import { describe, expect, it } from 'vitest';
import { z } from 'zod';
// @ts-expect-error a plain module shared with the gate stage's script
import { compareContracts } from '../compat/compare.mjs';

const compare = compareContracts as (recorded: unknown, current: unknown) => string[];
const schema = (value: z.ZodType) => z.toJSONSchema(value, { io: 'output' });
const route = (reply: z.ZodType, body?: z.ZodType) => ({
  routes: {
    one: {
      method: 'GET',
      path: '/one',
      reply: schema(reply),
      ...(body && { body: z.toJSONSchema(body, { io: 'input' }) }),
    },
  },
});
const base = z.object({
  id: z.string(),
  kind: z.enum(['a', 'b']),
  rows: z.array(z.object({ n: z.number() })),
});

describe('the site API compatibility check', () => {
  it('passes the same contract, a new route and a new optional field', () => {
    expect(compare(route(base), route(base))).toEqual([]);
    expect(compare(route(base), route(base.extend({ note: z.string().optional() })))).toEqual([]);
    const grown = route(base);
    expect(
      compare(route(base), {
        routes: { ...grown.routes, two: { method: 'GET', path: '/two', reply: null } },
      }),
    ).toEqual([]);
  });

  it.each([
    ['a removed field', base.omit({ id: true }), 'one.reply.id: removed'],
    ['a changed type', base.extend({ id: z.number() }), 'one.reply.id.type: changed'],
    [
      'a new required field',
      base.extend({ more: z.string() }),
      'one.reply.more: new required field',
    ],
    [
      'a field made optional',
      base.extend({ id: z.string().optional() }),
      'one.reply.id: changed between required and optional',
    ],
    [
      'a changed choice',
      base.extend({ kind: z.enum(['a', 'b', 'c']) }),
      'one.reply.kind.enum: changed',
    ],
    [
      'a removed nested field',
      base.extend({ rows: z.array(z.object({})) }),
      'one.reply.rows.items.n: removed',
    ],
  ])('fails on %s', (_name, changed, problem) => {
    expect(compare(route(base), route(changed))).toContain(problem);
  });

  it('fails on a removed or moved route and a body that asks for more', () => {
    expect(compare(route(base), { routes: {} })).toEqual(['one: route removed']);
    const moved = route(base);
    moved.routes.one.path = '/other';
    expect(compare(route(base), moved)).toEqual(['one: method or path changed']);
    const body = z.object({ title: z.string() });
    expect(compare(route(base, body), route(base, body.extend({ text: z.string() })))).toEqual([
      'one.body.text: new required field',
    ]);
    expect(compare(route(base), route(base, body))).toEqual(['one.body.title: new required field']);
  });
});
