import { Client } from 'pg';
import { z } from 'zod';

const migration = '20261126140000_product_plan_format_version';
const checksum = '9c8bd446b91b385da0a5d6ff37c06c0ba8410a91ae00c8b68bd58e4812e5fa2b';

export function database(input: string, role: 'source' | 'target') {
  const url = new URL(input);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.port !== '19303' ||
    url.search ||
    url.hash ||
    !url.pathname.startsWith('/rogo_move_' + role + '_') ||
    !/^\/rogo_move_[a-z0-9_]+$/.test(url.pathname)
  )
    throw new Error('Use separate offline databases on local Core');
  return new Client({ connectionString: input });
}

export function checkMigration(row?: {
  migration_name: string;
  checksum: string;
  finished_at: unknown;
}) {
  if (!row?.finished_at || row.migration_name !== migration || row.checksum !== checksum)
    throw new Error('Unexpected MVP migration');
}

const scope = `WITH chosen AS (SELECT * FROM organization.customers WHERE id=$1),
products AS (SELECT * FROM organization.products WHERE customer_id=$1),
projects AS (SELECT * FROM organization.projects WHERE product_id IN (SELECT id FROM products)),
repos AS (SELECT * FROM organization.repositories WHERE project_id IN (SELECT id FROM projects)),
items AS (SELECT * FROM work_tracking.items WHERE customer_id=$1),
places AS (SELECT w.work_item_id, p.id AS project_id, p.product_id
 FROM work_tracking.projects w JOIN projects p ON p.id=w.project_id WHERE w.work_item_id IN (SELECT id FROM items)),
roots AS (SELECT a.id,a.customer_id,p.product_id,a.title,a.is_general,a.version,a.created_at,a.updated_at,a.archived_at,
 a.converted_from_idea_id,a.parent_id FROM product.areas a JOIN projects p ON p.id=a.project_id
 WHERE a.customer_id=$1 AND a.product_id IS NULL),
features AS (SELECT f.* FROM product.features f JOIN roots r ON r.id=f.area_id AND r.product_id=f.product_id WHERE f.customer_id=$1)`;

const owned = (table: string) => `SELECT * FROM ${table} WHERE customer_id=$1`;
const member = (table: string) =>
  `SELECT * FROM work_tracking.${table} WHERE work_item_id IN (SELECT id FROM items)`;
const selections = new Map<string, string>([
  [
    'organization.clients',
    'SELECT * FROM organization.clients WHERE id IN (SELECT client_id FROM chosen)',
  ],
  ['organization.customers', 'SELECT * FROM chosen'],
  ['organization.products', 'SELECT * FROM products'],
  ['organization.projects', 'SELECT * FROM projects'],
  ['organization.repositories', 'SELECT * FROM repos'],
  [
    'work_tracking.items',
    `SELECT i.*, CASE WHEN status IN ('done','canceled') THEN updated_at END AS completed_at FROM items i`,
  ],
  ['work_tracking.counters', owned('work_tracking.counters')],
  ['work_tracking.projects', member('projects')],
  ['work_tracking.functional_areas', member('functional_areas')],
  ['work_tracking.initiatives', member('initiatives')],
  ['work_tracking.epics', member('epics')],
  ['work_tracking.requests', member('requests')],
  ['work_tracking.bugs', member('bugs')],
  ['work_tracking.tech_debt', member('tech_debt')],
  ['work_tracking.work_item_order', member('work_item_order')],
  [
    'product.areas',
    `SELECT a.id,a.customer_id,a.product_id,a.title,a.is_general,a.version,a.created_at,a.updated_at,a.archived_at,
 a.converted_from_idea_id,a.parent_id FROM product.areas a WHERE a.customer_id=$1 AND a.product_id IS NOT NULL
 UNION ALL SELECT * FROM roots
 UNION ALL SELECT id,customer_id,product_id,title,false,version,created_at,updated_at,archived_at,converted_from_idea_id,area_id FROM features`,
  ],
  ['product.repositories', owned('product.repositories')],
  [
    'product.work_items',
    `SELECT w.*,w.work_item_id AS request_id FROM product.work_items w WHERE customer_id=$1
 UNION ALL SELECT i.id,$1,p.product_id,p.project_id,i.created_at,i.created_by,1,i.id FROM items i
 JOIN places p ON p.work_item_id=i.id WHERE NOT EXISTS (SELECT 1 FROM product.work_items w WHERE w.work_item_id=i.id)`,
  ],
  [
    'product.work_item_areas',
    `SELECT * FROM product.work_item_areas WHERE customer_id=$1
 UNION SELECT l.work_item_id,l.feature_id,$1,f.product_id,l.linked_at,l.by FROM product.feature_work_items l
 JOIN features f ON f.id=l.feature_id WHERE l.customer_id=$1`,
  ],
  [
    'product.descriptions',
    `SELECT CASE WHEN subject_kind='feature' THEN 'area' ELSE subject_kind END AS subject_kind,
    subject_id,customer_id,revision,body,updated_at FROM product.descriptions WHERE customer_id=$1 AND subject_kind<>'idea'`,
  ],
  [
    'product.description_revisions',
    `SELECT id,CASE WHEN subject_kind='feature' THEN 'area' ELSE subject_kind END AS subject_kind,
    subject_id,customer_id,revision,body,digest,by,source,source_note_ids,op_id,updated_at FROM product.description_revisions WHERE customer_id=$1 AND subject_kind<>'idea'`,
  ],
  [
    'product.notes',
    `SELECT id,customer_id,CASE WHEN subject_kind='feature' THEN 'area' ELSE subject_kind END AS subject_kind,
    subject_id,body,by,version,created_at,updated_at FROM product.notes WHERE customer_id=$1 AND subject_kind<>'idea'`,
  ],
]);

async function inventory(source: Client, customer: string) {
  const latest = await source.query<{
    migration_name: string;
    checksum: string;
    finished_at: unknown;
  }>(
    'SELECT migration_name,checksum,finished_at FROM public._prisma_migrations WHERE rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1',
  );
  checkMigration(latest.rows[0]);
  const {
    rows: [row],
  } = await source.query<Record<string, number>>(
    `${scope} SELECT
    (SELECT count(*)::int FROM chosen) customers,
    (SELECT count(*)::int FROM roots) legacy,
    (SELECT count(*)::int FROM product.areas WHERE customer_id=$1 AND product_id IS NOT NULL) native,
    (SELECT count(*)::int FROM items i WHERE NOT EXISTS (SELECT 1 FROM places p WHERE p.work_item_id=i.id)) unplaced,
    (SELECT count(*)::int FROM work_tracking.files WHERE customer_id=$1) archived_files,
    (SELECT count(*)::int FROM work_tracking.change_request_links WHERE work_item_id IN (SELECT id FROM items)) archived_cr_links,
    (SELECT count(*)::int FROM product.ideas WHERE customer_id=$1) archived_ideas,
    (SELECT count(*)::int FROM product.area_mappings WHERE customer_id=$1) archived_mappings,
    (SELECT count(*)::int FROM product.plan_filings WHERE customer_id=$1 AND status='filing') active_filings,
    (SELECT count(*)::int FROM items WHERE status='in_progress') held_in_mvp,
    (SELECT count(*)::int FROM (
      SELECT id FROM items WHERE client_id NOT IN (SELECT client_id FROM chosen)
      OR (kind <> 'initiative' AND id NOT IN (SELECT work_item_id FROM places))
      OR initiative_id NOT IN (SELECT id FROM items) OR duplicate_of_id NOT IN (SELECT id FROM items)
      UNION ALL SELECT work_item_id FROM places GROUP BY work_item_id HAVING count(*)>1
      UNION ALL SELECT work_item_id FROM work_tracking.projects WHERE work_item_id IN (SELECT id FROM items) AND project_id NOT IN (SELECT id FROM projects)
      UNION ALL SELECT work_item_id FROM work_tracking.functional_areas WHERE work_item_id IN (SELECT id FROM items) AND repository_id NOT IN (SELECT id FROM repos)
      UNION ALL SELECT id FROM product.areas WHERE customer_id=$1 AND coalesce(product_id,(SELECT product_id FROM projects WHERE id=project_id)) NOT IN (SELECT id FROM products)
      UNION ALL SELECT id FROM product.areas WHERE customer_id=$1 AND product_id IS NULL AND id NOT IN (SELECT id FROM roots)
      UNION ALL SELECT id FROM product.features WHERE customer_id=$1 AND id NOT IN (SELECT id FROM features)
      UNION ALL SELECT work_item_id FROM product.work_items w WHERE customer_id=$1 AND NOT EXISTS (SELECT 1 FROM places p WHERE p.work_item_id=w.work_item_id AND p.product_id=w.product_id AND p.project_id=w.project_id)
      UNION ALL SELECT work_item_id FROM product.feature_work_items WHERE customer_id=$1 AND (feature_id NOT IN (SELECT id FROM features) OR work_item_id NOT IN (SELECT id FROM items))
      UNION ALL SELECT work_item_id FROM product.work_item_areas WHERE customer_id=$1 AND (area_id NOT IN (SELECT id FROM product.areas WHERE customer_id=$1) OR work_item_id NOT IN (SELECT id FROM items))
      UNION ALL SELECT repository_id FROM product.repositories WHERE customer_id=$1 AND (repository_id NOT IN (SELECT id FROM repos) OR product_id NOT IN (SELECT id FROM products))
      UNION ALL SELECT work_item_id FROM work_tracking.work_item_order WHERE work_item_id IN (SELECT id FROM items) AND after_work_item_id NOT IN (SELECT id FROM items)
    ) broken) invalid`,
    [customer],
  );
  if (row?.['customers'] !== 1 || row['invalid'] || row['active_filings'])
    throw new Error('Missing customer, ambiguous links or unfinished filing');
  return row;
}

async function transfer(
  source: Client,
  target: Client,
  customer: string,
  table: string,
  query: string,
) {
  const {
    rows: [batch],
  } = await source.query<{ data: string; count: number }>(
    `${scope} SELECT coalesce(jsonb_agg(r),'[]')::text AS data, count(*)::int AS count FROM (${query}) r`,
    [customer],
  );
  if (!batch) throw new Error('Missing batch');
  const populate = `SELECT * FROM jsonb_populate_recordset(NULL::${table},$1::jsonb)`;
  const inserted = await target.query(`INSERT INTO ${table} ${populate} ON CONFLICT DO NOTHING`, [
    batch.data,
  ]);
  const difference = await target.query(
    `SELECT 1 FROM (SELECT to_jsonb(r) FROM (${populate}) r EXCEPT ALL SELECT to_jsonb(t) FROM ${table} t) mismatch LIMIT 1`,
    [batch.data],
  );
  if (difference.rowCount) throw new Error(`Conflicting content in ${table}`);
  return { rows: batch.count, inserted: inserted.rowCount };
}

export async function runMove(
  source: Client,
  target: Client,
  customer: string,
  stopAfter?: string,
) {
  z.uuid().parse(customer);
  await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await target.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  try {
    const report = await inventory(source, customer);
    const results = new Map<string, Awaited<ReturnType<typeof transfer>>>();
    for (const [table, query] of selections) {
      results.set(table, await transfer(source, target, customer, table, query));
      if (table === stopAfter) throw new Error('Interrupted rehearsal');
    }
    await source.query('COMMIT');
    await target.query('COMMIT');
    return { report, tables: Object.fromEntries(results) };
  } catch (error) {
    await Promise.all([source.query('ROLLBACK'), target.query('ROLLBACK')]);
    throw error;
  }
}

async function main() {
  const source = database(process.env['MVP_DUMP_URL'] ?? '', 'source');
  const target = database(process.env['CORE_IMPORT_URL'] ?? '', 'target');
  try {
    await Promise.all([source.connect(), target.connect()]);
    const result = await runMove(
      source,
      target,
      process.env['MOVE_CUSTOMER'] ?? '',
      process.env['MOVE_STOP_AFTER'],
    );
    console.log(JSON.stringify(result));
  } finally {
    await Promise.all([source.end(), target.end()]);
  }
}

if (import.meta.main) await main();
