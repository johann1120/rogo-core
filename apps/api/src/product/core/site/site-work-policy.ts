import type { SiteWorkModeName, SiteWorkPolicy, SiteWorkPolicyBody } from '@rogo/site-api';
import type { SetterAccess } from '../policy/setter-access.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import {
  modeOf,
  type ProductWorkPolicy,
  setterOf,
  WORK_POLICY_MODES,
  type WorkPolicy,
} from '../ports/ProductWorkPolicy.port.js';
import { SiteWriteRefused, type SiteWriter, siteOpId } from './site-writes.js';

export interface SiteWorkPolicyPlace {
  readonly customerId: string;
  readonly productId: string;
}

export interface SiteWorkPoliciesDeps {
  readonly policy: ProductWorkPolicy;
  readonly access: Pick<SetterAccess, 'holds'>;
  readonly receipts: IProductReceipts;
  readonly now?: () => Date;
}

export async function pausedModes(
  policy: WorkPolicy,
  access: Pick<SetterAccess, 'holds'>,
): Promise<SiteWorkModeName[]> {
  const paused: SiteWorkModeName[] = [];
  for (const mode of WORK_POLICY_MODES) {
    if (modeOf(policy, mode) !== 'auto') continue;
    const holds = await access.holds(setterOf(policy, mode), policy.customerId, policy.productId);
    if (!holds) paused.push(mode);
  }
  return paused;
}

export class SiteWorkPolicies {
  constructor(private readonly deps: SiteWorkPoliciesDeps) {}

  async read(place: SiteWorkPolicyPlace): Promise<SiteWorkPolicy> {
    const policy = await this.deps.policy.of(place.customerId, place.productId);
    return {
      version: policy.version,
      accept: policy.accept,
      start: policy.start,
      release: policy.release,
      paused: await pausedModes(policy, this.deps.access),
    };
  }

  async write(
    place: SiteWorkPolicyPlace,
    writer: SiteWriter,
    body: SiteWorkPolicyBody,
  ): Promise<SiteWorkPolicy> {
    const opId = siteOpId(writer, body.opId);
    const receipt = {
      customerId: place.customerId,
      opId,
      by: writer.actor.sub,
      context: {
        act: 'work_policy',
        productId: place.productId,
        version: body.version,
        accept: body.accept,
        start: body.start,
        release: body.release,
      },
    };
    if ((await this.deps.receipts.get(place.customerId, opId)) !== null) {
      await this.deps.receipts.remember(receipt, null);
      return this.read(place);
    }
    const written = await this.deps.policy.set({
      customerId: place.customerId,
      productId: place.productId,
      version: body.version,
      accept: body.accept,
      start: body.start,
      release: body.release,
      by: writer.actor.sub,
      at: (this.deps.now ?? (() => new Date()))(),
    });
    if (written.outcome === 'stale') throw new SiteWriteRefused('INVALID', 'stale_version');
    await this.deps.receipts.remember(receipt, { version: written.policy.version });
    return this.read(place);
  }
}

let implementation: SiteWorkPolicies | undefined;

export function registerSiteWorkPolicies(service: SiteWorkPolicies): void {
  implementation = service;
}

export function getSiteWorkPolicies(): SiteWorkPolicies {
  if (!implementation) throw new Error('SiteWorkPolicies not wired');
  return implementation;
}

export function resetSiteWorkPolicies(): void {
  implementation = undefined;
}
