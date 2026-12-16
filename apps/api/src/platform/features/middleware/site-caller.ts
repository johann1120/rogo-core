import type { TLSSocket } from 'node:tls';
import type { Request, RequestHandler } from 'express';
import {
  getSiteCallers,
  type SiteCaller,
  SiteCallerError,
  type SiteCredentials,
} from '../../../organization/core/ports/SiteCallers.port.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';

export const ACCESS_TOKEN_HEADER = 'cf-access-jwt-assertion';

export type CertificateOf = (req: Request) => string | null;

export const peerCertificate: CertificateOf = (req) => {
  const socket = req.socket as Partial<TLSSocket>;
  if (socket.authorized !== true || typeof socket.getPeerCertificate !== 'function') return null;
  const fingerprint = socket.getPeerCertificate().fingerprint256;
  return typeof fingerprint === 'string' && fingerprint !== '' ? fingerprint : null;
};

interface Carrier {
  actor?: SiteCaller['actor'];
  siteCaller?: SiteCaller;
  siteCredentials?: SiteCredentials;
}

export function siteCallerMiddleware(certificateOf: CertificateOf): RequestHandler {
  return (req, _res, next) => {
    const header = req.header(ACCESS_TOKEN_HEADER);
    const credentials = { certificate: certificateOf(req), token: header ?? null };
    getSiteCallers()
      .resolve(credentials)
      .then(
        (caller) => {
          (req as Carrier).siteCaller = caller;
          (req as Carrier).siteCredentials = credentials;
          (req as Carrier).actor = caller.actor;
          next();
        },
        (error: unknown) => {
          if (error instanceof SiteCallerError && error.code !== 'UNAVAILABLE') {
            next(
              new HttpError(401, 'UNAUTHENTICATED', 'Not signed in.', undefined, { cause: error }),
            );
            return;
          }
          next(
            new HttpError(503, 'UNAVAILABLE', 'Access is unavailable.', undefined, {
              cause: error,
              retriable: true,
            }),
          );
        },
      );
  };
}

export function siteCallerOf(req: Request): SiteCaller {
  const caller = (req as Carrier).siteCaller;
  if (!caller) throw new Error('siteCallerOf: the request did not pass the site caller resolver');
  return caller;
}

export function siteCredentialsOf(req: Request): SiteCredentials {
  const credentials = (req as Carrier).siteCredentials;
  if (!credentials)
    throw new Error('siteCredentialsOf: the request did not pass the site caller resolver');
  return credentials;
}
