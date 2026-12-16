import { SITE_STREAM_CONTENT_TYPE, type SiteStreamFrame, siteStreamLine } from '@rogo/site-api';
import type { Request, Response } from 'express';
import { getLogger } from '../../../logger.js';
import { resolveSitePlace } from '../../../organization/core/grants/site-place.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { getSiteCallers } from '../../../organization/core/ports/SiteCallers.port.js';
import type { Permission } from '../../../shared/core/domain/permission.js';
import { siteCredentialsOf } from './site-caller.js';

export const SITE_STREAM_HEARTBEAT_MS = 20_000;

export type SiteStreamCheck = () => Promise<boolean>;

export interface SiteStream {
  send(frame: SiteStreamFrame): void;
  end(): void;
}

export interface SiteStreamOptions {
  check: SiteStreamCheck;
  cursor: () => string;
  closed: () => void;
}

export function siteStreamCheck(req: Request, permission: Permission): SiteStreamCheck {
  const credentials = siteCredentialsOf(req);
  const asked = { productId: req.params['productId'], project: req.query['project'] };
  return async () => {
    const callers = getSiteCallers();
    const caller = await callers.resolve(credentials);
    const view = await callers.grantsOf(caller.actor.sub);
    const answer = await resolveSitePlace(
      view,
      caller.actor.site,
      asked,
      permission,
      getOrgDirectory(),
    );
    return answer.status === 200;
  };
}

export class SiteStreams {
  private readonly open = new Set<SiteStream>();

  constructor(private readonly heartbeatMs: number = SITE_STREAM_HEARTBEAT_MS) {}

  get count(): number {
    return this.open.size;
  }

  start(res: Response, options: SiteStreamOptions): SiteStream {
    let ended = false;
    res.status(200).set({
      'content-type': SITE_STREAM_CONTENT_TYPE,
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders();
    const stream: SiteStream = {
      send: (frame) => {
        if (!ended) res.write(siteStreamLine(frame));
      },
      end: () => {
        if (ended) return;
        ended = true;
        clearInterval(timer);
        this.open.delete(stream);
        options.closed();
        res.end();
      },
    };
    const beat = () => {
      options.check().then(
        (holds) => {
          if (holds) stream.send({ kind: 'heartbeat', cursor: options.cursor() });
          else stream.end();
        },
        (error: unknown) => {
          getLogger().info({ err: error }, 'site_stream.ended_on_check');
          stream.end();
        },
      );
    };
    const timer = setInterval(beat, this.heartbeatMs);
    timer.unref();
    this.open.add(stream);
    res.on('close', () => {
      stream.end();
    });
    return stream;
  }

  closeAll(): void {
    for (const stream of this.open) stream.end();
  }
}

let streams = new SiteStreams();

export function getSiteStreams(): SiteStreams {
  return streams;
}

export function registerSiteStreams(next: SiteStreams): void {
  streams.closeAll();
  streams = next;
}

export function resetSiteStreams(): void {
  registerSiteStreams(new SiteStreams());
}
