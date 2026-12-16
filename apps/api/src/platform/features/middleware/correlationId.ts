import { randomUUID } from 'node:crypto';

import type { RequestHandler } from 'express';

import { correlationStore } from '../../../logger.js';

import { processRuntimeOperations } from '../../core/runtime-diagnostics/operations.js';

const HEADER = 'x-correlation-id';

export const correlationIdMiddleware: RequestHandler = (req, res, next) => {
  const incoming = req.header(HEADER);
  const correlationId = incoming && incoming.length > 0 ? incoming : `corr_${randomUUID()}`;
  const requestId = `req_${randomUUID()}`;

  res.setHeader(HEADER, correlationId);

  correlationStore.run({ correlationId, requestId }, () => {
    const end = processRuntimeOperations.begin({
      id: requestId,
      kind: 'request',
      operation: 'http.request',
      correlationId,
    });
    res.once('finish', () => {
      end(res.statusCode >= 500 ? 'failed' : 'completed');
    });
    res.once('close', () => {
      end(res.writableFinished ? 'completed' : 'cancelled');
    });
    next();
  });
};
