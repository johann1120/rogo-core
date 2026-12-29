import type { Request, RequestHandler, Router } from 'express';
import type { ZodType } from 'zod';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { SystemActor } from '../../../shared/core/domain/actor.js';
import { getSubjectCustomers } from '../../core/ports/SubjectCustomers.port.js';

import { actorOf } from './actor.js';
import {
  guardPeopleRoute,
  type Layer,
  type PersonGuard,
  peopleDeclarationOf,
  type RouteLike,
  routeLayers,
} from './people-routes.js';
import { carrySchemas, schemasOf } from './validate.js';
import { setViewer } from './viewer.js';

// What a system may call (_plans/initiatives-and-epics/detailed-design-stage4.md, 11; decision
// 13; `rule.systems-default-deny`). Default deny: `guardSystems` puts a refusal in front of
// every route of the api router that does not declare `allowsSystems()`, so a system is
// refused `SYSTEM_NOT_ALLOWED` (403) on a route nobody thought about. A route that allows
// systems serves only the system's own customer: `allowsSystems()` compares the `customerId`
// of the query or body (or the customer of each repository the route names) with the
// system's, and refuses another `OUTSIDE_CUSTOMER` (403). For people `customerId` stays a
// filter (R45 is later); both checks pass a person through untouched.
//
// `guardSystems` wraps each route's handlers where Express keeps them (`route.stack`), once,
// when the app is built; `routesOf` walks the same stacks, and a spec fails on a route that
// neither allows systems nor is guarded.

// The handlers `allowsSystems()` made, and those `guardSystems` wrapped.
const allowing = new WeakSet<RequestHandler>();
const refusing = new WeakSet<RequestHandler>();

function refused(statusCode: number, code: string, message: string): Error {
  // Rendered by errorMiddleware, which reads statusCode and code.
  return Object.assign(new Error(message), { statusCode, code });
}

export interface AllowsSystemsOptions {
  // The repositories the request names, for a route that names repositories instead of a
  // customer (`GET /api/functional-areas`): each must be the system's customer's.
  repositories?: (req: Request) => readonly string[];
  // The change request a route is keyed by (`/change-requests/:id/retrospectives`,
  // _plans/cr-retro/detailed-design.md §5.2): its repository's customer must be the system's,
  // and so must the `customerId` the request names. A CR that does not exist is refused like
  // one of another customer, so a system cannot probe for ids.
  changeRequest?: (req: Request) => string;
  // The customer the addressed resource belongs to, read on the server
  // (`GET /api/runs/questions/:analysisId`, _plans/cr-retro/run-analysis-service.md, 8.1): it
  // must be the system's, whatever the request names. Null — no such resource — is refused like
  // another customer's, so a system cannot probe for ids.
  customerOf?: (req: Request) => Promise<string | null>;
  // The route checks each call itself, with `outsideCustomerOf` over what the call names: the bots'
  // toolset (`/api/mcp`, _plans/cr-retro/improvement-bot.md, 4.1), whose JSON-RPC body names no
  // customer. Here only a system of a customer passes.
  perCall?: true;
  // The ops toolset (`/api/mcp/ops`, _plans/cr-retro/hermes-bot-platform.md, 4.1): Rogo-wide facts,
  // no customer's. Only an operations System — registered, of no customer — passes; a customer's
  // System is refused OPERATIONS_ONLY.
  operations?: true;
}

function customerIdsOf(req: Request): string[] {
  const query = req.query as { customerId?: unknown };
  const body = req.body as { customerId?: unknown } | undefined;
  return [query.customerId, body?.customerId].filter(
    (value): value is string => typeof value === 'string',
  );
}

// What one call by a system reaches, as the guard reads it: the customers it names, and the
// resource it is keyed by (read on the server), the change request or the repositories it names.
// The bots' toolset (`/api/mcp`, _plans/cr-retro/improvement-bot.md, phase 4) builds one per tool
// call from the tool's arguments, so a tool and its route make the same check.
export interface SystemTarget {
  named: readonly string[];
  customerOf?: () => Promise<string | null>;
  changeRequest?: string;
  repositories?: readonly string[];
}

// Whether the call reaches outside the system's own customer.
// Only the caller's customer is read: a person through a conversation is held to the
// conversation's the same way (11-rogo-toolsets, the `rogo` reads). The change request's and the
// repositories' customers are read through `SubjectCustomers` (12-authorize-by-permissions, B2),
// the one lookup the conversation tool guard reads too; the branches here are unchanged.
export async function outsideCustomerOf(
  system: Pick<SystemActor, 'customerId'>,
  target: SystemTarget,
): Promise<boolean> {
  // Rogo's own systems have no customer: the built-in one has no token, and an operations System
  // (_plans/cr-retro/hermes-bot-platform.md, 4.1) reaches only the `ops` toolset, never a
  // customer's route.
  if (system.customerId === null) return true;
  const { named } = target;
  if (target.customerOf !== undefined) {
    if (named.some((customerId) => customerId !== system.customerId)) return true;
    return (await target.customerOf()) !== system.customerId;
  }
  if (target.changeRequest !== undefined) {
    if (named.length === 0 || named.some((customerId) => customerId !== system.customerId)) {
      return true;
    }
    const customerId = await getSubjectCustomers().of('changeRequestId', target.changeRequest);
    // A change request that does not exist is refused like one of another customer.
    return customerId === null || customerId !== system.customerId;
  }
  if (target.repositories !== undefined) {
    const subjects = getSubjectCustomers();
    for (const repositoryId of new Set(target.repositories)) {
      if ((await subjects.of('repositoryId', repositoryId)) !== system.customerId) return true;
    }
    return false;
  }
  return named.length === 0 || named.some((customerId) => customerId !== system.customerId);
}

async function outsideCustomer(
  req: Request,
  system: SystemActor,
  options: AllowsSystemsOptions,
): Promise<boolean> {
  const { customerOf, changeRequest, repositories } = options;
  if (options.perCall === true) return system.customerId === null;
  return outsideCustomerOf(system, {
    named: customerIdsOf(req),
    ...(customerOf !== undefined && { customerOf: () => customerOf(req) }),
    ...(changeRequest !== undefined && { changeRequest: changeRequest(req) }),
    ...(repositories !== undefined && { repositories: repositories(req) }),
  });
}

// Put first in a route's handlers: the route takes systems, for their own customer.
export function allowsSystems(options: AllowsSystemsOptions = {}): RequestHandler {
  const handler: RequestHandler = (req, res, next) => {
    const actor = actorOf(req);
    if (actor.kind !== 'system') {
      next();
      return;
    }
    const allowed = () => {
      setViewer(res, Viewer.system(actor.customerId));
      next();
    };
    if (options.operations === true) {
      if (actor.customerId === null) allowed();
      else next(refused(403, 'OPERATIONS_ONLY', `${actor.name} files for a customer, not Rogo`));
      return;
    }
    void outsideCustomer(req, actor, options).then(
      (outside) => {
        if (outside)
          next(refused(403, 'OUTSIDE_CUSTOMER', `${actor.name} files only for its own customer`));
        else allowed();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
  allowing.add(handler);
  return handler;
}

function refusingFirst(handle: RequestHandler): RequestHandler {
  const wrapped: RequestHandler = (req, res, next) => {
    const actor = actorOf(req);
    if (actor.kind === 'system') {
      next(refused(403, 'SYSTEM_NOT_ALLOWED', `${actor.name} may not call this route`));
      return;
    }
    return handle(req, res, next);
  };
  refusing.add(wrapped);
  carrySchemas(handle, wrapped);
  return wrapped;
}

function allows(route: RouteLike): boolean {
  return route.stack.some((layer) => allowing.has(layer.handle));
}

// Default deny over a built router: each handler of a route that does not allow systems
// refuses one first. Error handlers (four arguments) are left as they are. Run once.
export function guardSystems<R extends Router>(router: R, people?: PersonGuard): R {
  for (const { route } of routeLayers(router as unknown as { stack: Layer[] })) {
    const systemAllowed = allows(route);
    if (!systemAllowed)
      for (const layer of route.stack) {
        if (layer.handle.length < 4 && !refusing.has(layer.handle)) {
          layer.handle = refusingFirst(layer.handle);
        }
      }
    if (people)
      guardPeopleRoute(route, people, (from, to) => {
        if (allowing.has(from)) allowing.add(to);
        if (refusing.has(from)) refusing.add(to);
      });
  }
  return router;
}

export interface GuardedRoute {
  // The router that holds it: one of the feature routers, or the app's.
  router: unknown;
  path: string;
  methods: string[];
  people?: { path: string; frozen: boolean };
  body?: ZodType;
  allowsSystems: boolean;
  // Every handler refuses a system first.
  refusesSystems: boolean;
}

// What `guardSystems` left: each route, whether it allows systems and whether it refuses them.
export function routesOf(router: unknown): GuardedRoute[] {
  return [...routeLayers(router as { stack: Layer[] })].map(({ router: holder, route }) => {
    const people = peopleDeclarationOf(route);
    const body = route.stack.map((layer) => schemasOf(layer.handle)?.body).find(Boolean);
    return {
      router: holder,
      path: route.path,
      methods: Object.entries(route.methods)
        .filter(([, handles]) => handles === true)
        .map(([method]) => method),
      ...(people && { people }),
      ...(body && { body }),
      allowsSystems: allows(route),
      refusesSystems:
        route.stack.length > 0 &&
        route.stack.every((layer) => layer.handle.length >= 4 || refusing.has(layer.handle)),
    };
  });
}
