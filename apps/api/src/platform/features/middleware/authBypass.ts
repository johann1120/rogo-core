import type { RequestHandler } from 'express';

import {
  bearerOf,
  DEV_BYPASS_SUB,
  devPersonOfToken,
} from '../../../shared/core/domain/dev-person.js';

// Dev-only stand-in for the Auth0 JWT middleware. Sets req.auth to a fixed
// dev identity so downstream code that reads it still works. Mounted only
// when env.AUTH_BYPASS is true and NODE_ENV !== 'production'.
//
// `x-rogo-dev-system: <client id>` makes the request a system's instead
// (_plans/cr-retro/detailed-design.md §5.2): the subject becomes
// `<client id>@clients`, which the actor resolver reads as an Auth0 machine
// token, so the retrospective analyst posts as its customer's Postmortems
// System on a bypass stack exactly as it will with a real token in production.
// It grants nothing a bypass stack does not already grant — anyone who reaches
// it is the operator — and the system guard still applies to it.
//
// `Authorization: Bearer bypass:<sub>` makes the request that person's
// (_plans/mvp-rework/12-authorize-by-permissions.md, A1): the web sends it when
// the `rogo.devPerson` cookie names one, so a bypass stack can be several people
// (`DevGrants` gives each their role). The system header wins over it.
const DEV_SYSTEM_HEADER = 'x-rogo-dev-system';
const CLIENT_ID = /^[A-Za-z0-9_-]{1,100}$/;

export const authBypassMiddleware: RequestHandler = (req, _res, next) => {
  const system = req.header(DEV_SYSTEM_HEADER);
  const sub =
    system !== undefined && CLIENT_ID.test(system)
      ? `${system}@clients`
      : (devPersonOfToken(bearerOf(req.header('authorization'))) ?? DEV_BYPASS_SUB);
  (req as unknown as { auth: { sub: string } }).auth = { sub };
  next();
};
