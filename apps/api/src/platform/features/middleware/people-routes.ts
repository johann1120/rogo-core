import type { RequestHandler, Router } from 'express';
import { carrySchemas } from './validate.js';

export interface RouteLayer {
  handle: RequestHandler;
  method?: string;
}
export interface RouteLike {
  path: string;
  methods: Record<string, boolean | undefined>;
  stack: RouteLayer[];
}
export interface Layer {
  route?: RouteLike;
  handle: RequestHandler & { stack?: Layer[] };
}

function isRouter(handle: Layer['handle']): handle is Layer['handle'] & { stack: Layer[] } {
  return Array.isArray(handle.stack);
}

export function* routeLayers(router: {
  stack: Layer[];
}): Generator<{ router: unknown; route: RouteLike }> {
  for (const layer of router.stack) {
    if (layer.route !== undefined) yield { router, route: layer.route };
    else if (isRouter(layer.handle)) yield* routeLayers(layer.handle);
  }
}

const declarations = new WeakMap<RouteLike, { prefix: string; frozen: boolean }>();
const secured = new WeakSet<RouteLike>();

export function mountPeople(root: Router, prefix: string, child: Router, frozen = false): void {
  for (const { route } of routeLayers(child as unknown as { stack: Layer[] })) {
    const prior = declarations.get(route);
    if (prior && (prior.prefix !== prefix || prior.frozen !== frozen))
      throw new Error('Ambiguous route declaration');
    declarations.set(route, { prefix, frozen });
  }
  root.use(prefix, child);
}

export type PersonGuard = (
  path: string | undefined,
  frozen: boolean,
  handle: RequestHandler,
) => RequestHandler;

export type Rewrapped = (from: RequestHandler, to: RequestHandler) => void;

export function guardPeopleRoute(
  route: RouteLike,
  people: PersonGuard,
  rewrapped?: Rewrapped,
): void {
  if (secured.has(route)) return;
  const declaration = declarations.get(route);
  const first = route.stack.find((layer) => layer.handle.length < 4);
  if (!first) return;
  const handle = first.handle;
  const path = declaration && declaration.prefix + route.path;
  const wrapped = people(path, declaration?.frozen ?? false, handle);
  carrySchemas(handle, wrapped);
  rewrapped?.(handle, wrapped);
  first.handle = wrapped;
  secured.add(route);
}

export function guardPeopleRoutes<R extends Router>(router: R, people: PersonGuard): R {
  for (const { route } of routeLayers(router as unknown as { stack: Layer[] }))
    guardPeopleRoute(route, people);
  return router;
}

export function peopleDeclarationOf(
  route: RouteLike,
): { path: string; frozen: boolean } | undefined {
  const declaration = declarations.get(route);
  if (!secured.has(route) || !declaration) return undefined;
  return { path: declaration.prefix + route.path, frozen: declaration.frozen };
}
