import { Prisma, type PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { AskRecord } from '../../../src/models/core/ask/ports/AskLog.port.js';
import { PrismaAskLog } from '../../../src/models/infrastructure/data/prisma/PrismaAskLog.js';

const row: AskRecord = {
  id: 'ask-1',
  purpose: 'evidence_summary',
  model: 'agent/ask',
  provider: 'agent',
  modelEntryId: null,
  clientId: null,
  customerId: null,
  repositoryId: null,
  changeRequestId: null,
  outcome: 'ok',
  repairs: 1,
  tokensInput: 0,
  tokensOutput: 0,
  durationMs: 100,
  costUsd: 0,
  correlationId: null,
  prompt: null,
  reply: null,
  schemaErrors: null,
  toolCalls: 8,
  partsRead: ['left.doc:design.md'],
};
describe('PrismaAskLog evidence reads', () => {
  it('persists read names as JSON and no schema failures as SQL NULL', async () => {
    const create = vi.fn().mockResolvedValue({});
    const log = new PrismaAskLog({ modelAsk: { create } } as unknown as PrismaClient);
    await log.record(row);
    expect(create).toHaveBeenCalledWith({
      data: { ...row, schemaErrors: Prisma.DbNull, executionAudit: Prisma.DbNull },
    });
  });
  it('keeps no-evidence read metadata SQL NULL rather than a JSON null', async () => {
    const create = vi.fn().mockResolvedValue({});
    const log = new PrismaAskLog({ modelAsk: { create } } as unknown as PrismaClient);
    await log.record({ ...row, toolCalls: null, partsRead: null });
    expect(create).toHaveBeenCalledWith({
      data: {
        ...row,
        toolCalls: null,
        partsRead: Prisma.DbNull,
        schemaErrors: Prisma.DbNull,
        executionAudit: Prisma.DbNull,
      },
    });
  });
  it('persists bounded execution limits and coverage without body content', async () => {
    const create = vi.fn().mockResolvedValue({});
    const log = new PrismaAskLog({ modelAsk: { create } } as unknown as PrismaClient);
    const executionAudit = {
      policy: 'evidence-support-v1',
      budget: null,
      failure: 'context_limit',
      coverage: {
        requiredParts: 1,
        completedParts: 0,
        requiredCharacters: 100,
        completedCharacters: 0,
        responseBytes: 0,
        manifestIds: ['snapshot'],
      },
    };
    await log.record({ ...row, executionAudit });
    expect(create).toHaveBeenCalledWith({
      data: { ...row, executionAudit, schemaErrors: Prisma.DbNull },
    });
  });
});
