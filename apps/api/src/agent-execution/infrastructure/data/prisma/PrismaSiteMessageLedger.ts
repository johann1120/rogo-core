import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  SiteMessageEntry,
  SiteMessageLedger,
} from '../../../core/ports/SiteMessageLedger.port.js';

const dayOf = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

export class PrismaSiteMessageLedger implements SiteMessageLedger {
  constructor(private readonly db: Pick<PrismaClient, 'siteConversationMessage'>) {}

  async digestOf(conversationId: string, clientId: string): Promise<string | null> {
    const row = await this.db.siteConversationMessage.findUnique({
      where: { conversationId_clientId: { conversationId, clientId } },
      select: { digest: true },
    });
    return row ? (row.digest ?? '') : null;
  }

  async add(entry: SiteMessageEntry): Promise<boolean> {
    try {
      await this.db.siteConversationMessage.create({
        data: { ...entry, day: dayOf(entry.day) },
      });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        return false;
      throw error;
    }
  }

  async remove(conversationId: string, clientId: string): Promise<void> {
    await this.db.siteConversationMessage.deleteMany({ where: { conversationId, clientId } });
  }

  countOfPerson(personSub: string, day: string): Promise<number> {
    return this.db.siteConversationMessage.count({ where: { personSub, day: dayOf(day) } });
  }

  countOfCustomer(customerId: string, day: string): Promise<number> {
    return this.db.siteConversationMessage.count({ where: { customerId, day: dayOf(day) } });
  }
}
