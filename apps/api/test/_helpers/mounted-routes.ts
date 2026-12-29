import { Router } from 'express';
import { vi } from 'vitest';

import { env } from '../../src/env.js';
import type { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { routesOf } from '../../src/platform/features/middleware/systems.js';
import { buildTestApp } from '../integration/_setup.js';

export function mounted(mode: 'production' | 'development', people: FakePeopleStore) {
  const original = env.NODE_ENV;
  const mounts = vi.spyOn(Router.prototype as Router, 'use');
  try {
    env.NODE_ENV = mode;
    const { app, store } = buildTestApp(people);
    const paths = new Map<unknown, string>();
    for (const args of mounts.mock.calls as unknown[][]) {
      const [prefix, ...handlers] = args;
      if (typeof prefix !== 'string') continue;
      for (const handler of handlers) paths.set(handler, prefix);
    }
    const [root] = app.listeners('request') as unknown as { router: Router }[];
    if (!root) throw new Error('Missing Express listener');
    function descend(router: unknown, base: string) {
      paths.set(router, base);
      for (const layer of (router as { stack: { handle: { stack?: unknown } }[] }).stack) {
        if (layer.handle.stack) descend(layer.handle, base + (paths.get(layer.handle) ?? ''));
      }
    }
    descend(root.router, '');
    const rows = routesOf(root.router).flatMap((route) => {
      const path = (paths.get(route.router) ?? '') + route.path;
      return route.methods.map((method) => ({
        method,
        path,
        people: route.people,
        body: route.body,
      }));
    });
    return { app, rows, store };
  } finally {
    mounts.mockRestore();
    env.NODE_ENV = original;
  }
}
