import { describe, expect, it } from 'vitest';
import { LEVEL_REGISTRY } from '../../../src/change-requests/core/levels/registry.js';
import {
  pairRoleOf,
  roundSessionModeOf,
  sessionSettingOf,
} from '../../../src/change-requests/core/levels/session-continuity.js';
import { SETTINGS } from '../../../src/platform/core/domain/settings/index.js';

const ROLES = ['doer', 'reviewer'] as const;

describe('Fresh or Resume, per role of each review pair', () => {
  it('every declared level has both choices, registered, fresh by default and frozen per change request', () => {
    expect(
      LEVEL_REGISTRY.levels.map((level) => level.id).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['architect', 'detailed_design', 'developer', 'planner']);
    for (const level of LEVEL_REGISTRY.levels) {
      for (const role of ROLES) {
        const setting = sessionSettingOf(level.id, role);
        expect(setting, `${level.id} ${role}`).toMatchObject({
          key: `review-and-ship.sessions.${level.id}.${role}`,
          kind: 'enum',
          default: 'fresh',
          options: ['fresh', 'resume'],
          scopes: ['global', 'customer', 'repository'],
          effect: 'change_request',
        });
        expect(SETTINGS.some((declared) => declared.key === setting?.key)).toBe(true);
      }
    }
  });

  it('names the pair and the role of a doer and of each of its reviewers, and of nothing else', () => {
    for (const level of LEVEL_REGISTRY.levels) {
      expect(pairRoleOf(level.doer)).toEqual({ levelId: level.id, role: 'doer' });
      for (const reviewer of new Set(Object.values(level.reviewers).flat())) {
        expect(pairRoleOf(reviewer)).toEqual({ levelId: level.id, role: 'reviewer' });
      }
    }
    expect(pairRoleOf('local_verification')).toBeNull();
    expect(roundSessionModeOf({ anything: 'resume' }, 'local_verification')).toBe('fresh');
  });

  it.each([
    ['fresh', 'fresh'],
    ['fresh', 'resume'],
    ['resume', 'fresh'],
    ['resume', 'resume'],
  ] as const)('doer %s with reviewer %s: each role reads its own choice', (doer, reviewer) => {
    const frozen = {
      'review-and-ship.sessions.developer.doer': doer,
      'review-and-ship.sessions.developer.reviewer': reviewer,
    };
    expect(roundSessionModeOf(frozen, 'developer')).toBe(doer);
    for (const type of ['code_review_l1', 'code_review_l2', 'code_review_l3']) {
      expect(roundSessionModeOf(frozen, type)).toBe(reviewer);
    }
    expect(roundSessionModeOf(frozen, 'release_planner')).toBe('fresh');
  });

  it('a change request with no snapshot, or one frozen before the setting, is fresh on both', () => {
    expect(roundSessionModeOf(null, 'developer')).toBe('fresh');
    expect(roundSessionModeOf({}, 'code_review_l2')).toBe('fresh');
    expect(
      roundSessionModeOf({ 'review-and-ship.sessions.developer.doer': 'x' }, 'developer'),
    ).toBe('fresh');
  });
});
