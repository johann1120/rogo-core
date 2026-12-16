import type { PrismaClient } from '@prisma/client';

import {
  describeUnassigned,
  unassignedGlobalActivityTypes,
} from '../../../../agent-execution/core/assignments/global-coverage.js';
import {
  mapActivityAgent,
  WITH_PANEL_MEMBERS,
} from '../../../../shared/infrastructure/data/prisma/mappers.js';
import type { ReadinessOutcome } from '../../../core/domain/system-status.js';
import type { IReadinessCheck } from '../../../core/ports/ReadinessCheck.port.js';

// The one BLOCKING readiness check (`_plans/system-processing-status.md`
// Phase 2): an activity nobody is assigned to at the bottom of the scope chain
// stalls the change request that reaches it, silently, in a log nobody reads.
//
// The rule is `core/assignments/global-coverage.ts`; this is only the row read.
export class PrismaGlobalAssignmentsCheck implements IReadinessCheck {
  readonly id = 'assignments.global';
  readonly title = 'Every activity has a global assignment';
  readonly blocking = true;

  constructor(private readonly prisma: PrismaClient) {}

  async run(): Promise<ReadinessOutcome> {
    const rows = await this.prisma.activityAgent.findMany({
      where: { scopeLevel: 'global', scopeId: null },
      include: WITH_PANEL_MEMBERS,
    });
    const unassigned = unassignedGlobalActivityTypes(rows.map((row) => mapActivityAgent(row)));
    if (unassigned.length === 0) return { passed: true };
    return {
      passed: false,
      detail: describeUnassigned(unassigned),
      // The Execution page AT GLOBAL SCOPE — where "apply the default policy"
      // writes every missing row in one action.
      fix: { label: 'Activities (global)', href: '/activities?scope=global' },
    };
  }
}
