// C5 — observability chaos drills. A dev-only fault-injection seam: a request
// carrying `x-fault-inject: <fault>` is deliberately failed, so a test (or an
// operator with curl) can verify the system is LEGIBLE when it breaks — the
// failure must surface as a structured, correlated error, not a blank 500.
//
// Fail-loud, never silent: in production the header is REFUSED (403) rather than
// honoured, so chaos can never be triggered against real customers. An
// unrecognized fault is an explicit 400, not a silent pass-through.

import type { RequestHandler } from 'express';

import { env } from '../../../env.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';

const HEADER = 'x-fault-inject';

export const faultInjectionMiddleware: RequestHandler = (req, _res, next) => {
  const fault = req.header(HEADER);
  if (fault === undefined || fault === '') {
    next();
    return;
  }

  if (env.NODE_ENV === 'production') {
    // Never inject faults in prod — refuse loudly so a stray header can't break a
    // real request silently.
    next(
      new HttpError(403, 'FAULT_INJECTION_REFUSED', 'fault injection is disabled in production', {
        fault,
      }),
    );
    return;
  }

  switch (fault) {
    case 'error-500': {
      next(
        new HttpError(500, 'INJECTED_FAULT', `chaos: injected 500 (${fault})`, undefined, {
          retriable: true,
          remediation: 'remove the x-fault-inject header',
        }),
      );
      return;
    }
    case 'error-400': {
      next(
        new HttpError(400, 'INJECTED_FAULT', `chaos: injected 400 (${fault})`, undefined, {
          retriable: false,
          remediation: 'remove the x-fault-inject header',
        }),
      );
      return;
    }
    case 'throw': {
      // An UNenveloped throw — exercises the error middleware's catch-all so the
      // drill can assert even a raw throw still yields a correlated envelope.
      throw new Error(`chaos: injected unhandled throw (${fault})`);
    }
    default: {
      next(
        new HttpError(400, 'UNKNOWN_FAULT', `unknown x-fault-inject fault: ${fault}`, undefined, {
          retriable: false,
          remediation: 'use one of: error-500, error-400, throw',
        }),
      );
    }
  }
};
