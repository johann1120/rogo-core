// The instance and its image history, from the browser (_plans/deploy-instances.md, 4.1-4.2):
// `GET /api/deployment`. The shell's badge reads it on every navigation and while the page is
// visible; the image-history dialog reads the page and tracks it shows. Read-only.
//
// The browser makes the call, not the web server: the shell must never wait on it, and the
// e2e spec stubs it with `page.route`. The web server's own build identity reaches it as a
// prop (`env.deploySha`) and goes out as `webSha`, so a mixed api/web pair is reported.

import {
  DEPLOYMENT_WEB_SHA_PARAM,
  type DeploymentInfo,
  type DeploymentTracks,
  deploymentInfoSchema,
} from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '@/shared/lib/browserApi';

// Rows per page in the dialog; the badge reads the same first page, so opening the dialog asks
// for what the badge already showed.
export const DEPLOYMENT_PAGE_SIZE = 20;

export interface DeploymentRead {
  readonly page?: number;
  readonly size?: number;
  readonly tracks?: DeploymentTracks;
  // The web server's DEPLOY_SHA; undefined when it has none.
  readonly webSha?: string | undefined;
}

export function deploymentPath(read: DeploymentRead = {}): string {
  const query = new URLSearchParams({
    page: String(read.page ?? 1),
    size: String(read.size ?? DEPLOYMENT_PAGE_SIZE),
    tracks: read.tracks ?? 'own',
  });
  if (read.webSha !== undefined) query.set(DEPLOYMENT_WEB_SHA_PARAM, read.webSha);
  return `/api/deployment?${query.toString()}`;
}

// Parsed, so an answer of another shape is a failed read (shown as "unavailable"), never a
// half-read claim about what runs here.
export async function fetchDeployment(
  api: BrowserApi,
  read: DeploymentRead = {},
  init: RequestInit = {},
): Promise<DeploymentInfo> {
  const envelope = await browserFetch<{ data: unknown }>(api, deploymentPath(read), init);
  return deploymentInfoSchema.parse(envelope.data);
}
