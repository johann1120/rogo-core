import { readFileSync } from 'node:fs';
import type { RequestListener } from 'node:http';
import { createServer, type Server } from 'node:https';

export interface SiteListenerConfig {
  ROGO_GRANTS: 'everyone' | 'stored';
  SITE_PORT?: number | undefined;
  SITE_HOST: string;
  SITE_TLS_CERT_FILE?: string | undefined;
  SITE_TLS_KEY_FILE?: string | undefined;
  SITE_TLS_CA_FILE?: string | undefined;
}

export interface SiteListenerTls {
  port: number;
  host: string;
  cert: string | Buffer;
  key: string | Buffer;
  ca: string | Buffer;
}

export function siteListenerTls(config: SiteListenerConfig): SiteListenerTls | null {
  const { SITE_PORT, SITE_TLS_CERT_FILE, SITE_TLS_KEY_FILE, SITE_TLS_CA_FILE } = config;
  if (
    config.ROGO_GRANTS !== 'stored' ||
    SITE_PORT === undefined ||
    SITE_TLS_CERT_FILE === undefined ||
    SITE_TLS_KEY_FILE === undefined ||
    SITE_TLS_CA_FILE === undefined
  )
    return null;
  return {
    port: SITE_PORT,
    host: config.SITE_HOST,
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the file SITE_TLS_CERT_FILE names.
    cert: readFileSync(SITE_TLS_CERT_FILE),
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the file SITE_TLS_KEY_FILE names.
    key: readFileSync(SITE_TLS_KEY_FILE),
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the file SITE_TLS_CA_FILE names.
    ca: readFileSync(SITE_TLS_CA_FILE),
  };
}

export function createSiteServer(tls: SiteListenerTls, app: RequestListener): Server {
  return createServer(
    {
      cert: tls.cert,
      key: tls.key,
      ca: tls.ca,
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    },
    app,
  );
}

export function startSiteListener(
  config: SiteListenerConfig,
  app: () => RequestListener,
  listening: (port: number, host: string) => void,
): (() => void) | null {
  const tls = siteListenerTls(config);
  if (!tls) return null;
  const server = createSiteServer(tls, app());
  server.listen(tls.port, tls.host, () => {
    listening(tls.port, tls.host);
  });
  return () => {
    server.close();
    server.closeAllConnections();
  };
}
