import type { PrismaClient } from '@prisma/client';
import { getLogger } from '../../../../logger.js';
import type { AssuranceLevel } from '../../../core/domain/assurance-level.js';
import { isAssuranceLevel } from '../../../core/domain/assurance-level.js';
import type { IAssurancePinResolver } from '../../../core/ports/AssurancePinResolver.port.js';

// Walks change_request → repository → none in one query. Most specific wins,
// the same precedence idea as `activity_agents` — a pin on the CR beats a pin
// on the repo it belongs to.
//
// A stored value outside {1,2,3} is treated as NOT pinned at that scope and
// logged: a stray row must degrade to the derived rule, never fail a gate or
// smuggle a fourth level into the domain. The walk continues past it, so a
// junk CR-scope pin still lets a valid repository pin apply.
export class PrismaAssurancePinResolver implements IAssurancePinResolver {
  constructor(private readonly prisma: PrismaClient) {}

  async resolve(changeRequestId: string): Promise<AssuranceLevel | null> {
    const cr = await this.prisma.changeRequest.findUnique({
      where: { id: changeRequestId },
      select: {
        assuranceLevelPin: true,
        repository: { select: { id: true, assuranceLevelPin: true } },
      },
    });
    if (!cr) throw new Error(`ChangeRequest ${changeRequestId} not found`);

    const scopes: { level: 'change_request' | 'repository'; id: string; pin: number | null }[] = [
      { level: 'change_request', id: changeRequestId, pin: cr.assuranceLevelPin },
      { level: 'repository', id: cr.repository.id, pin: cr.repository.assuranceLevelPin },
    ];

    for (const scope of scopes) {
      if (scope.pin === null) continue;
      if (isAssuranceLevel(scope.pin)) return scope.pin;
      getLogger().warn(
        { scopeLevel: scope.level, scopeId: scope.id, pin: scope.pin, changeRequestId },
        'Ignoring out-of-range assurance level pin; treating scope as unpinned',
      );
    }

    return null;
  }
}
