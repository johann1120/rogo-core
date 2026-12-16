import { type Grants, GrantView } from '../ports/Grants.port.js';

export class EveryoneGrants implements Grants {
  read(_sub: string): Promise<GrantView> {
    return Promise.resolve(new GrantView([{ role: 'super_admin', place: { kind: 'everything' } }]));
  }
}
