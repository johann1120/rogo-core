// Authenticates each Socket.io handshake. Reuses the same JWT verifier
// the Express path uses; when AUTH_BYPASS is on, attaches a stub user so
// dev demos work without an Auth0 tenant (P6-D5).

import type { ExtendedError, Socket } from 'socket.io';

import { env } from '../../../../env.js';
import { getLogger } from '../../../../logger.js';
import { bearerOf, DEV_BYPASS_SUB, devPersonOfToken } from '../../../core/domain/dev-person.js';

export interface SocketUser {
  sub: string;
  email?: string;
}

export type SocketAuthVerifier = (token: string) => Promise<SocketUser>;

export interface SocketData {
  user?: SocketUser;
}

const BYPASS_USER: SocketUser = { sub: DEV_BYPASS_SUB, email: 'dev-bypass@local' };

// socket.io types `Socket.data` as `any`; we treat the slot as a typed
// SocketData when reading/writing so the unsafe-member-access rule stays
// happy without per-line suppressions.
function attachUser(socket: Socket, user: SocketUser): void {
  (socket.data as SocketData).user = user;
}

export function socketAuthMiddleware(verifier: SocketAuthVerifier) {
  return (socket: Socket, next: (err?: ExtendedError) => void): void => {
    const handshakeAuth = socket.handshake.auth as { token?: string };
    const token = handshakeAuth.token ?? bearerOf(socket.handshake.headers.authorization);

    if (env.AUTH_BYPASS) {
      // `bypass:<sub>` is a dev person (the `rogo.devPerson` cookie, 12-authorize-by-permissions
      // A1), the same token the web sends on REST; anything else is the fixed dev person.
      const devPerson = devPersonOfToken(token);
      attachUser(socket, devPerson === null ? BYPASS_USER : { sub: devPerson });
      next();
      return;
    }

    if (token === undefined || token === '') {
      next(new Error('unauthorized'));
      return;
    }

    void verifier(token)
      .then((user) => {
        attachUser(socket, user);
        next();
      })
      .catch((error: unknown) => {
        getLogger().warn({ err: error }, 'socket.auth.failed');
        next(new Error('unauthorized'));
      });
  };
}
