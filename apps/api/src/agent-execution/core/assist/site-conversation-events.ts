import type { Logger } from 'pino';
import { askSiteOf } from '../../../shared/core/domain/ask-access.js';
import { parseSiteSubject } from '../../../shared/core/domain/site-subject.js';
import type { PlaceEvents } from '../../../shared/core/ports/PlaceEvents.port.js';
import type { IAgentSessionLog } from '../ports/AgentSessionLog.port.js';
import type { ConversationStore } from '../ports/ConversationStore.port.js';
import type { SessionEvent } from '../ports/session-tools.js';
import { ASSIST_FEATURE, ASSIST_PURPOSE } from './feature.js';
import { siteEventsOf } from './site-filter.js';

interface Target {
  customerId: string;
  productId: string;
  personId: string;
}

export interface SiteConversationAnnouncerDeps {
  store: () => ConversationStore | undefined;
  events: () => PlaceEvents;
  logger: Pick<Logger, 'warn'>;
}

const PREFIX = `${ASSIST_FEATURE}:`;
const KNOWN_MAX = 2000;

function productOf(ref: unknown): string | null {
  if (ref === null || typeof ref !== 'object') return null;
  const value = new Map<string, unknown>(Object.entries(ref)).get('siteProductId');
  return typeof value === 'string' && value !== '' ? value : null;
}

export class SiteConversationAnnouncer {
  private readonly known = new Map<string, Target | null>();

  constructor(private readonly deps: SiteConversationAnnouncerDeps) {}

  private async targetOf(id: string): Promise<Target | null> {
    const held = this.known.get(id);
    if (held !== undefined) return held;
    const row = await this.deps.store()?.get(id);
    const personId = row?.openedBy ? parseSiteSubject(row.openedBy)?.personId : undefined;
    const productId = productOf(row?.ref);
    const target =
      row?.purpose === ASSIST_PURPOSE &&
      row.customerId !== null &&
      askSiteOf(row.ref) !== null &&
      personId !== undefined &&
      productId !== null
        ? { customerId: row.customerId, productId, personId }
        : null;
    if (this.known.size >= KNOWN_MAX) this.known.clear();
    this.known.set(id, target);
    return target;
  }

  async stored(event: SessionEvent): Promise<void> {
    if (!event.ticketId.startsWith(PREFIX) || siteEventsOf([event]).length === 0) return;
    const id = event.ticketId.slice(PREFIX.length);
    const target = await this.targetOf(id);
    if (target === null) return;
    this.deps.events().raise({
      customerId: target.customerId,
      productId: target.productId,
      projectIds: null,
      personId: target.personId,
      event: { type: 'conversation.event', id, seq: event.seq },
    });
  }

  over(log: IAgentSessionLog): IAgentSessionLog {
    return {
      append: async (ticketId, draft) => {
        const stored = await log.append(ticketId, draft);
        try {
          await this.stored(stored);
        } catch (error) {
          this.deps.logger.warn({ ticketId, err: error }, 'site.conversation_event.unannounced');
        }
        return stored;
      },
      readSince: (ticketId, since, limit) => log.readSince(ticketId, since, limit),
      readLatest: (ticketId, limit) => log.readLatest(ticketId, limit),
    };
  }
}
