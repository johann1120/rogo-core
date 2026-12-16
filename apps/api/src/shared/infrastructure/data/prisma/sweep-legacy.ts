import { Prisma } from '@prisma/client';

// The table identifiers are fixed SQL fragments, never derived from caller input. Everything
// after the exact namespace prefix remains a bound value, including colons in legacy keys.
const SETTINGS = new Map<string, Prisma.Sql>([
  ['run_insights.run_record_settings', Prisma.sql`run_insights.run_record_settings`],
  ['run_insights.run_audit_settings', Prisma.sql`run_insights.run_audit_settings`],
  ['run_insights.bot_hook_settings', Prisma.sql`run_insights.bot_hook_settings`],
  ['run_insights.run_retrospective_settings', Prisma.sql`run_insights.run_retrospective_settings`],
  ['work_tracking.target_chat_settings', Prisma.sql`work_tracking.target_chat_settings`],
  ['work_tracking.attachment_settings', Prisma.sql`work_tracking.attachment_settings`],
]);
const LEASES = new Map<string, Prisma.Sql>([
  ['platform.leases', Prisma.sql`platform.leases`],
  ['work_tracking.leases', Prisma.sql`work_tracking.leases`],
]);

export interface LegacySweepTarget {
  table: Prisma.Sql;
  key: string;
  settings: boolean;
}

export function legacySweepTarget(key: string, settingsOnly = false): LegacySweepTarget | null {
  const split = key.indexOf(':');
  if (split === -1) return null;
  const namespace = key.slice(0, split);
  const settings = SETTINGS.get(namespace);
  if (settings !== undefined) return { table: settings, key: key.slice(split + 1), settings: true };
  const lease = settingsOnly ? undefined : LEASES.get(namespace);
  return lease === undefined ? null : { table: lease, key: key.slice(split + 1), settings: false };
}
