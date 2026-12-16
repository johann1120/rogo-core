// A suite's config as its `ScenarioSource` reads it (`apps/api/scripts/design-bench.json` for the
// design suite): the fixed scenarios, where their seeds are cut and where a run stops, the model
// profiles a run may choose (0.4) and the budgets its verdict is judged on (2.1). Validated once,
// when it is loaded: a bad entry refuses the run before anything is spent.

import { z } from 'zod';
import { canonicalJson, shortDigest } from '../../../../shared/core/domain/content-digest.js';
import { type BenchProfile, DEFAULT_PROFILE } from './domain.js';

// A model profile (`--models <name>`): the agents a run's steps are pinned to at the change
// request's scope. Precedence in the `cr-test` child, highest first: a scripted verdict's human
// agent; `agents` (this profile, per activity, `--agent`); the scenario's own `agents`; the role
// pair `producer`/`reviewer` (`--producer`/`--reviewer`, in place of the scenario's `headless`) for
// a step that would not run headless or is named in `repin`.
const modelProfileSchema = z
  .object({
    producer: z.string().min(1),
    reviewer: z.string().min(1),
    repin: z.array(z.string().min(1)).default([]),
    agents: z.record(z.string().min(1), z.string().min(1)).default({}),
  })
  .strict();

// One budget rule as the config names it: the rule's id and its parameters (checked by the rule).
const budgetEntrySchema = z.object({ rule: z.string().min(1) }).catchall(z.unknown());
export type BudgetEntry = z.infer<typeof budgetEntrySchema>;

const scenarioSchema = z
  .object({
    scenario: z.string().regex(/^[^/\s]+\/[^/\s]+$/, '<repo>/<name>'),
    expectedDepth: z.string().min(1),
  })
  .strict();

const suiteConfigSchema = z
  .object({
    description: z.string().optional(),
    suite: z.string().min(1).default('design'),
    seedBoundary: z.string().min(1),
    stopAfter: z.string().min(1),
    // Activities the seed's run wakes from the null agent (`cr-test --repin`): the intake must run
    // on a real model, or the seed's requirements are the inert agent's placeholder.
    wake: z.array(z.string().min(1)),
    models: z.record(z.string().min(1), modelProfileSchema).default({}),
    scenarios: z.array(scenarioSchema).min(1),
    budgets: z.array(budgetEntrySchema).default([]),
    // Which earlier run the relative rules are judged against (`reference.ts`): `newest-green`
    // (the default) picks the newest earlier green run with the same comparison key unless
    // `--reference` names one; `explicit` (plan-review-on-the-shared-doer-reviewer-base 7.1) picks
    // none by itself — only `--reference <run-id>`, by its exact id, whatever its verdict. Not in
    // the config's version: it picks the reference, it does not change what a run measures.
    reference: z.enum(['newest-green', 'explicit']).default('newest-green'),
  })
  .strict();
export type SuiteConfig = z.infer<typeof suiteConfigSchema>;

/** The config, validated; throws naming every bad entry. */
export function parseSuiteConfig(raw: unknown): SuiteConfig {
  const parsed = suiteConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new Error(`the bench config is not valid — ${issues.join('; ')}`);
  }
  return parsed.data;
}

/** The profile `--models <name>` names, or the default one; throws on a name the config lacks. */
export function profileNamed(config: SuiteConfig, name?: string): BenchProfile {
  if (name === undefined || name === DEFAULT_PROFILE.name) return DEFAULT_PROFILE;
  const profile = Object.entries(config.models).find(([key]) => key === name)?.[1];
  if (profile === undefined) {
    const known = Object.keys(config.models).join(', ') || 'none';
    throw new Error(`no model profile ${name} in the bench config (it has: ${known})`);
  }
  return { name, ...profile };
}

/**
 * The config's version: a digest of what changes what a run measures or how it is judged — the
 * suite, its seed boundary and stop point, the woken steps, the scenarios and the budgets. The
 * description and the profiles are not in it: a run's own profile joins its comparison key apart
 * (2.3), so adding a profile does not break another profile's line of references.
 */
export function configVersionOf(config: SuiteConfig): string {
  const { suite, seedBoundary, stopAfter, wake, scenarios, budgets } = config;
  return shortDigest(
    canonicalJson({ suite, seedBoundary, stopAfter, wake, scenarios, budgets }),
    16,
  );
}
