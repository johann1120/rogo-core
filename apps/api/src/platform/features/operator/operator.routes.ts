// K2 — the Operator's HTTP surface. Propose a fix for a CR, list pending
// proposals, and approve/deny them. Approve is the ONLY path that executes a
// remediation — and only after a human hits it. Same /api-auth posture as the
// other cross-cutting surfaces (AUTH_BYPASS in dev); E1 (auth + redaction) is the
// hard gate before any customer-facing exposure — and this one ACTS, so it must
// never be open in prod without approval-role auth.

import { type Router as ExpressRouter, type Request, Router } from 'express';
import { actorId } from '../../../shared/core/domain/actor.js';
import { getRemediationProposalStore } from '../../core/ports/RemediationProposalStore.port.js';
import { actorOf } from '../middleware/actor.js';
import { approveProposal, denyProposal, proposeRemediation } from './operator.js';

export const operatorRouter: ExpressRouter = Router();

// The approving user, from the auth context (dev bypass sets a fixed sub).
function approver(req: Request): string {
  return actorId(actorOf(req));
}

// Diagnose a CR and, if actionable, record a proposal + request approval. 404 for
// an unknown CR (via triage's existence gate); 200 with `{ proposal: null }` when
// triage says nothing needs doing.
operatorRouter.post('/propose/:crId', async (req, res, next) => {
  try {
    const proposal = await proposeRemediation(req.params.crId);
    res.status(proposal ? 201 : 200).json({ data: { proposal } });
  } catch (error) {
    next(error);
  }
});

operatorRouter.get('/proposals', (_req, res) => {
  res.json({ data: getRemediationProposalStore().list() });
});

operatorRouter.post('/proposals/:id/approve', async (req, res, next) => {
  try {
    const proposal = await approveProposal(req.params.id, approver(req));
    res.json({ data: proposal });
  } catch (error) {
    next(error);
  }
});

operatorRouter.post('/proposals/:id/deny', async (req, res, next) => {
  try {
    const proposal = await denyProposal(req.params.id, approver(req));
    res.json({ data: proposal });
  } catch (error) {
    next(error);
  }
});
