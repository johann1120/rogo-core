const PREFIX = 'site:';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SiteSubject {
  siteId: string;
  personId: string;
}

export function siteSubject(siteId: string, personId: string): string {
  return `${PREFIX}${siteId}:${personId}`;
}

export function parseSiteSubject(sub: string): SiteSubject | null {
  if (!sub.startsWith(PREFIX)) return null;
  const [siteId, personId, ...rest] = sub.slice(PREFIX.length).split(':');
  if (!siteId || !personId || rest.length > 0 || !UUID.test(siteId) || !UUID.test(personId))
    return null;
  return { siteId, personId };
}

export function isSiteSubject(sub: string): boolean {
  return sub.startsWith(PREFIX);
}
