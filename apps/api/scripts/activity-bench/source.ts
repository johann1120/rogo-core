import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { replayQuery } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreReplay.js';
import {
  objects,
  sourceSchema,
  unique,
} from '../../src/run-insights/core/activity-replay/manifest.js';
import { scopeSchema } from '../../src/run-insights/core/domain/replay-attempt.js';
import { canonicalJson, sha256 } from '../../src/shared/core/domain/content-digest.js';
import type { Bank } from './bank.js';

export async function read(instance: string, ...args: string[]) {
  const script = fileURLToPath(new URL('read-source.sh', import.meta.url));
  const { stdout } = await promisify(execFile)('bash', [script, instance, ...args], {
    encoding: 'buffer',
    maxBuffer: 256 * 1024 * 1024,
  });
  return stdout;
}
export const selector = z.object({
  from: z.string().regex(/^prod$|^prod-[a-z0-9]+$/),
  repository: z.string().regex(/^[a-zA-Z0-9_.-]+$/),
  cr: z.coerce.number().int().positive(),
  customer: z.uuid().optional(),
  uuid: z.uuid().optional(),
});
export async function matches(raw: unknown) {
  const q = selector.parse(raw);
  const customer = q.customer ? `and d.customer_id='${q.customer}'` : '';
  const uuid = q.uuid ? `and c.id='${q.uuid}'` : '';
  const sql = `SELECT coalesce(json_agg(json_build_object('cr',c.id,'customer',d.customer_id,'repository',r.id,'number',c.cr_number)),'[]')
 from change_requests.change_requests c join change_requests.cr d on d.cr_id=c.id join organization.repositories r on r.id=c.repository_id
 where c.cr_number=${String(q.cr)} and r.name='${q.repository}' ${customer} ${uuid}`;
  const data = await read(q.from, 'sql', sql);
  return z.array(scopeSchema).parse(JSON.parse(data.toString()));
}
export async function acquire(bank: Bank, raw: unknown, name: string, version?: number) {
  const q = selector.parse(raw);
  const { enrich } = await import('./sealed.js');
  const scope = unique(await matches(q), 'CR');
  const collect = async () => {
    const data = await read(q.from, 'sql', replayQuery(scope.cr, scope.customer, scope.repository));
    const source = sourceSchema.parse(JSON.parse(data.toString()));
    if (canonicalJson(scopeSchema.parse(source)) !== canonicalJson(scope))
      throw new Error('CR scope changed');
    return enrich(q.from, source, read);
  };
  const source = await collect();
  const pack = await read(q.from, 'pack', source.clone, ...objects(source));
  const digest = (s: typeof source) => sha256(canonicalJson({ ...s, cutoff: null }));
  if (digest(source) !== digest(await collect())) throw new Error('Source changed during capture');
  return bank.capture(q.from, name, source, pack, version);
}
