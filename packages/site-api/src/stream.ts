import { type SiteApiOptions, sitePath, siteReplyError } from './client.js';
import { SiteApiError } from './errors.js';
import { type SiteEvent, siteStreamFrameSchema } from './events.js';
import { SITE_ROUTES } from './routes.js';

export interface SiteEventStreamInput {
  productId: string;
  project?: string;
  after?: string;
  signal: AbortSignal;
  onEvent: (event: SiteEvent, cursor: string) => void;
  onReread: (cursor?: string) => void;
  onHeartbeat?: (cursor: string) => void;
  onError?: (error: unknown) => void;
  retryMs?: number;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const RETRY_MS = 2000;
const ENDED: ReadonlySet<number> = new Set([401, 403, 404]);

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });
}

function framesOf(buffer: string): { frames: string[]; rest: string } {
  const parts = buffer.split('\n\n');
  const rest = parts.pop() ?? '';
  return { frames: parts, rest };
}

function dataOf(frame: string): string | null {
  const lines = frame
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart());
  return lines.length > 0 ? lines.join('\n') : null;
}

class Reader {
  cursor: string | undefined;
  private first = true;

  constructor(
    private readonly options: SiteApiOptions,
    private readonly input: SiteEventStreamInput,
  ) {
    this.cursor = input.after;
  }

  private take(frame: string): void {
    const data = dataOf(frame);
    if (data === null) return;
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch (error) {
      this.input.onError?.(error);
      return;
    }
    const parsed = siteStreamFrameSchema.safeParse(raw);
    if (!parsed.success) return;
    this.cursor = parsed.data.cursor;
    if (parsed.data.kind === 'event') this.input.onEvent(parsed.data.event, this.cursor);
    if (parsed.data.kind === 'reread') this.input.onReread(this.cursor);
    if (parsed.data.kind === 'heartbeat') this.input.onHeartbeat?.(this.cursor);
  }

  async once(): Promise<'ended' | 'again'> {
    const send = this.options.fetch ?? fetch;
    const route = SITE_ROUTES.events;
    const reply = await send(
      new URL(
        sitePath(route, {
          params: { productId: this.input.productId },
          query: { project: this.input.project, after: this.cursor },
        }),
        this.options.baseUrl,
      ),
      {
        method: route.method,
        headers: { ...(await this.options.headers()), accept: 'text/event-stream' },
        signal: this.input.signal,
      },
    );
    if (!reply.ok) {
      const error = await siteReplyError(reply);
      this.input.onError?.(error);
      return ENDED.has(reply.status) ? 'ended' : 'again';
    }
    if (!reply.body) throw new SiteApiError('UNAVAILABLE', 'Not available right now.', 0, null);
    if (!this.first && this.cursor === undefined) this.input.onReread();
    this.first = false;
    const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return 'again';
      const cut = framesOf(buffer + value);
      buffer = cut.rest;
      for (const frame of cut.frames) {
        if (this.input.signal.aborted) return 'ended';
        this.take(frame);
      }
    }
  }
}

export async function readSiteEvents(
  options: SiteApiOptions,
  input: SiteEventStreamInput,
): Promise<void> {
  const reader = new Reader(options, input);
  const wait = input.wait ?? pause;
  const stopped = () => input.signal.aborted;
  while (!stopped()) {
    try {
      if ((await reader.once()) === 'ended') return;
    } catch (error) {
      if (stopped()) return;
      input.onError?.(error);
    }
    if (stopped()) return;
    await wait(input.retryMs ?? RETRY_MS, input.signal);
  }
}
