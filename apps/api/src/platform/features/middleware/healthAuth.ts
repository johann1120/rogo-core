import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';

import type { RequestHandler } from 'express';

import { env } from '../../../env.js';

const HEADER = 'x-health-token';

/**
 * Constant-time check of the `x-health-token` shared secret.
 *
 * `timingSafeEqual` throws on unequal-length buffers — guard with a length
 * check first, otherwise a malformed header would crash the request before
 * the 401 envelope is returned.
 */
export const healthAuthMiddleware: RequestHandler = (req, res, next) => {
  const provided = Buffer.from(req.header(HEADER) ?? '');
  const expected = Buffer.from(env.HEALTH_TOKEN);

  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Missing or invalid health token',
      },
    });
    return;
  }

  next();
};
