import {
  SITE_CONVERSATION_DEFAULTS,
  type SiteConversationSettings,
  type SiteLastPlace,
  siteConversationSettingsSchema,
  siteLastPlaceSchema,
  WORK_LIST_DEFAULTS,
  type WorkListSettings,
  workListSettingsSchema,
} from '@rogo/site-api';
import { getSiteSettingsStore, type SiteSettingsStore } from '../ports/SiteSettingsStore.port.js';

export interface SiteSettingsPlace {
  productId: string;
  projectId: string | null;
}

const LAST_PLACE = 'last-place';
const WORK_LIST = 'work-list';
const CONVERSATION = 'conversation';

function placeScope({ productId, projectId }: SiteSettingsPlace): string {
  return projectId === null ? `product:${productId}` : `project:${projectId}`;
}

function workListValue(settings: WorkListSettings): WorkListSettings {
  const { grouping } = settings;
  if (!grouping) return settings;
  return { ...settings, groupBy: grouping === 'area' ? 'area' : 'none' };
}

export class SiteSettings {
  constructor(private readonly store: () => SiteSettingsStore = getSiteSettingsStore) {}

  async lastPlace(personId: string, customerId: string): Promise<SiteLastPlace | null> {
    const held = await this.store().get({
      personId,
      scope: `customer:${customerId}`,
      key: LAST_PLACE,
    });
    const parsed = siteLastPlaceSchema.safeParse(held);
    return parsed.success ? parsed.data : null;
  }

  async rememberPlace(personId: string, customerId: string, place: SiteLastPlace): Promise<void> {
    await this.store().put(
      { personId, scope: `customer:${customerId}`, key: LAST_PLACE },
      { productId: place.productId, projectId: place.projectId },
    );
  }

  async conversation(personId: string, customerId: string): Promise<SiteConversationSettings> {
    const held = await this.store().get({
      personId,
      scope: `customer:${customerId}`,
      key: CONVERSATION,
    });
    const parsed = siteConversationSettingsSchema.safeParse(held);
    return parsed.success ? parsed.data : structuredClone(SITE_CONVERSATION_DEFAULTS);
  }

  async saveConversation(
    personId: string,
    customerId: string,
    settings: SiteConversationSettings,
  ): Promise<SiteConversationSettings> {
    const value = siteConversationSettingsSchema.parse(settings);
    await this.store().put({ personId, scope: `customer:${customerId}`, key: CONVERSATION }, value);
    return value;
  }

  async workList(personId: string, place: SiteSettingsPlace): Promise<WorkListSettings> {
    const held = await this.store().get({ personId, scope: placeScope(place), key: WORK_LIST });
    const parsed = workListSettingsSchema.safeParse(held);
    return parsed.success ? workListValue(parsed.data) : { ...WORK_LIST_DEFAULTS };
  }

  async saveWorkList(
    personId: string,
    place: SiteSettingsPlace,
    settings: WorkListSettings,
  ): Promise<WorkListSettings> {
    const value = workListValue(workListSettingsSchema.parse(settings));
    await this.store().put({ personId, scope: placeScope(place), key: WORK_LIST }, value);
    return value;
  }
}
