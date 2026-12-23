import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  contractForRun,
  listStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/index.js';

describe('versioned finding contracts', () => {
  it('advertises origin links on every level without changing historical submissions', async () => {
    registerActivityContracts();
    const reviewers = listStructuredContracts().filter(
      (c) => c.reviewProtocol?.side === 'reviewer' && c.reviewProtocol.findingTargets,
    );
    expect(reviewers).toHaveLength(4);
    for (const reviewer of reviewers) {
      const contract = await contractForRun(reviewer.id, 'cr', () => Promise.resolve(null), {
        findingProtocol: 2,
      });
      for (const schema of [contract.schema, contract.advertisedSchema, contract.fileSchema]) {
        if (!(schema instanceof z.ZodObject)) throw new Error('Missing reviewer shape');
        const decisions: unknown = Reflect.get(schema.shape, 'closedRows');
        if (!(decisions instanceof z.ZodType)) throw new Error('Missing decision schema');
        const rows = Array.from({ length: 100 }, (_, i) => ({
          id: String(i),
          status: 'accepted_dispute',
          note: 'confirmed caller guard',
        }));
        expect(decisions.safeParse(rows).success).toBe(true);
        expect(decisions.safeParse([...rows, rows[0]]).success).toBe(false);
        expect(
          JSON.stringify(schema.toJSONSchema({ unrepresentable: 'any' })),
          reviewer.id,
        ).toContain('"predecessor"');
      }
    }
  });
});
