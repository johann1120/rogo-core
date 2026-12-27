// Which agent works which activity when nobody has said otherwise — the
// policy in CLAUDE.md, "Harnesses and session modes".
//
// It lives here, not in `prisma/seed.ts`, because TWO callers apply it and a
// second copy would drift: the seed fills the global rows in dev and test
// (`_plans/database-bootstrap.md` group 3), and the Execution page's "apply
// the default policy" action fills the ones a `down` system is missing
// (`_plans/system-processing-status.md` Phase 2). The seed still owns WHAT AN
// AGENT IS — these are the ids of the rows it creates, and it creates them
// from these constants so the two cannot disagree.
//
// Pure: no database, no `process.env`. The caller reads the environment and
// passes the answer in.

import { isSubscriptionHarness } from '../../../models/core/domain/subscriptions/subscription.js';
import { declaredHarnessIds, harnessCapabilities } from '../domain/execution-profile.js';

// The catalog agents — `_plans/database-bootstrap.md` group 2, seeded in every
// environment including production. Fixed uuids so re-seeding is idempotent
// and so `activity_records.agent_id` keeps pointing at the same identity.
export const CATALOG_AGENT_IDS = {
  nullAgent: '00000000-0000-4000-8000-000000000010',
  system: '00000000-0000-4000-8000-000000000012',
  interactive: '00000000-0000-4000-8000-000000000030',
  human: '00000000-0000-4000-8000-000000000031',
  // Qwen3.8 on ml01's Ollama. ml01 is gone; the row stays registered because
  // history references it, but it is nobody's default any more.
  dsh: '00000000-0000-4000-8000-000000000037',
  // The defaults are named by ROLE, not by provider
  // (_plans/llm-provider-design/design.md, D12): which model and provider a
  // role runs is the agent row's business, and changes there without a rename
  // here. The ids stay fixed, because history points at them.
  //
  // The headless producing default — today Qwen3.8 on Splash on mac01
  // (_plans/splash-on-mac01.md).
  headlessProducer: '00000000-0000-4000-8000-000000000045',
  userSession: '00000000-0000-4000-8000-000000000040',
  userSessionReview: '00000000-0000-4000-8000-000000000041',
  intake: '00000000-0000-4000-8000-000000000042',
  // The headless reviewing default — today DeepSeek V4 Flash on OpenRouter,
  // a different family from the producer, as an L3 review needs.
  headlessReviewer: '00000000-0000-4000-8000-000000000044',
  // The Claude ⇄ GPT pairs on the operator's subscriptions, each agent the
  // other's fallback (claude-gpt-assignments-everywhere.md,
  // four-subscription-pairs.md): Opus ⇄ GPT-6.1 Sol and Sonnet ⇄ GPT-6.1 Sol, Sol at medium
  // effort in both (review-panels Decisions). Nobody's global default: an environment assigns
  // them per repository with ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS (`subscription-chain-policy.ts`).
  claudeChain: '00000000-0000-4000-8000-000000000048',
  gptChain: '00000000-0000-4000-8000-000000000049',
  sonnetChain: '00000000-0000-4000-8000-000000000046',
  // Sonnet's partner since 2026-10-07 (the operator's pick, from the models bot's proposal
  // `models/fast-tier-fallback-sol-low`: GPT-6.1 Sol low scores 65.36/70 at 3:30 a prompt on the
  // LLM Coding Leaderboard, GPT-6 Luna high 53.04 at 3:51). At medium effort since 2026-10-10,
  // like every Sol agent (review-panels Decisions); the key keeps its name, and the row stays
  // apart from `gptChain` so the code-review panel's Sol member is not the developer's row.
  solLowChain: '00000000-0000-4000-8000-00000000004c',
  // GPT-6 Luna high, the partner before it: registered, assigned nowhere, because history
  // references it.
  lunaChain: '00000000-0000-4000-8000-00000000004b',
  // A conversation about runs (_plans/cr-retro/run-analysis-service.md, 7.1): Claude Code on
  // Opus 5.5, hosted, on the subscription.
  runConversation: '00000000-0000-4000-8000-00000000004a',
  // The assistant beside a form (_plans/target-chat-and-attachments.md, 3.3): Claude Code on
  // Sonnet 5.5 at medium effort, hosted, on the subscription.
  targetChat: '00000000-0000-4000-8000-00000000004d',
  gptFast: '00000000-0000-4000-8000-00000000004e',
} as const;

// Deterministic code, no model behind it. `phase_planner` joined in
// pipeline-efficiency #3: it renders the release plan's phase slice. A stack seeded
// before that keeps its old row, since the seed only fills gaps — migration
// `20260925190000_phase_planner_on_the_system_agent` moves it.
export const SYSTEM_ACTIVITIES: readonly string[] = [
  'phase_planner',
  'local_verification',
  'base_verification',
  'preview_deploy',
  'phase_committer',
  'phase_closer',
  'cr_closer',
];

// Every reviewing activity, at every level.
export const REVIEWER_ACTIVITIES: ReadonlySet<string> = new Set([
  'design_review_l1',
  'design_review_l2',
  'design_review_l3',
  // The detailed design's review (_plans/mvp-rework/07-design-split.md).
  'detailed_design_review_l1',
  'detailed_design_review_l2',
  'detailed_design_review_l3',
  'plan_review_l1',
  'plan_review_l2',
  'plan_review_l3',
  'code_review_l1',
  'code_review_l2',
  'code_review_l3',
  'cr_reviewer',
  // Judges the RUNNING preview, not the diff (preview-deploy plan, Phase 2).
  // Hermetic default stays Null; on the rig it is a PERSON in the UI — a model
  // that approved CR-8's preview in three minutes without a site to look at is
  // what this step exists to prevent.
  'integration_review',
]);

export const HEADLESS_ACTIVITIES: ReadonlySet<string> = new Set([
  // Both triages are real headless activities now — a real key used to leave
  // them on the Null agent, which quietly made every routing verdict canned.
  'design_triage',
  'planning_triage',
  'solution_architect',
  // The second half of the design (_plans/mvp-rework/07-design-split.md).
  'detailed_design',
  'test_determination',
  'release_planner',
  'developer',
  ...REVIEWER_ACTIVITIES,
]);

export const DEFAULT_HARNESS_VAR = 'ROGO_DEFAULT_HARNESS';

// The harnesses that can be the DEFAULT for unattended steps, read off the
// capability declaration rather than spelled here — so the refusal below names
// what is actually on offer. Claude Code runs headless too, but only where an
// assignment names it. The RETURN type stays `'dsh' | null` on purpose: the
// default pair (producing on ml01's Qwen, reviewing on OpenRouter's DeepSeek —
// two providers, two families, agent ROWS with fixed ids) is dsh's, and a
// second headless harness brings its own rows and generalises this then
// (code-harness-architecture DD5).
// A subscription harness (Claude Code, Codex) is never a default: it spends the
// operator's own plan, so it runs only where an assignment names it.
function headlessHarnessIds(): string[] {
  return declaredHarnessIds().filter((id) => {
    const caps = harnessCapabilities(id);
    return !isSubscriptionHarness(caps) && caps.modes.includes('headless');
  });
}

// `ROGO_DEFAULT_HARNESS`, validated. `'claude_code'` is rejected by name so a
// rig carrying the old value fails loudly rather than silently dropping its
// whole pipeline onto Null. Claude Code can run headless (on the subscription),
// but not as the DEFAULT: the default pair is dsh's rows, and a headless
// Claude agent works a step through a per-scope assignment.
//
// It used to be sniffed from the environment (a Claude credential present →
// Claude; `DSH_HOME` present → dsh). Both sniffs were wrong in the same way:
// the base compose sets `DSH_HOME` for EVERY stack, so the e2e stack — whose
// suites replay cassettes and can reach no model — flipped its whole pipeline
// onto a harness it cannot run, and every live-workflow spec stalled to its
// timeout. A default that decides where real work runs is not something to
// infer from which files happen to be mounted.
export function readDefaultHarness(raw: string | undefined): 'dsh' | null {
  if (raw === undefined || raw === '') return null;
  if (raw === 'dsh') return raw;
  const offered = headlessHarnessIds()
    .map((id) => `'${id}'`)
    .join(', ');
  if (raw === 'claude_code') {
    throw new Error(
      `${DEFAULT_HARNESS_VAR}='claude_code' is no longer a default harness: the default headless ` +
        `pair is dsh's. To run a step headless on Claude Code, assign a headless Claude agent to it ` +
        `per scope. Use ${offered}.`,
    );
  }
  throw new Error(
    `${DEFAULT_HARNESS_VAR}='${raw}' is not a default harness; use ${offered}, or leave it unset for the hermetic Null pipeline.`,
  );
}

export interface HeadlessDefault {
  agentId: string;
  label: string;
}

export interface GlobalDefaultPolicy {
  // A default harness is named, so this is a real rig: the person-worked
  // defaults come with the flag — the intake runs in a hosted session, the
  // escalated architect parks for a person in their own editor, and someone
  // tries the preview in the UI. No person sits on an L3 review by default
  // (review-panels Decisions): those fall to the headless reviewer like L1 and
  // L2. The intake and the architect are Claude Code profiles; a rig without a
  // Claude credential fails the hosted intake at session start, loudly, with
  // the credential named — never silently on Null.
  realRig: boolean;
  headless: HeadlessDefault | null;
  defaultAgentFor: (activityType: string) => string;
  // The one step whose MODE follows the triage's routing
  // (five-signal-design-triage Phase 3): an ESCALATED design — one that moves a
  // contract, closes a one-way door, or lands in an area declaring
  // `rigor: full` — is a person's work in their own editor. The level-3 row
  // beats the every-level row only when the CR's triage resolved L3, which is
  // exactly those signals. Empty off the rig.
  levelledDefaults: readonly { activityType: string; agentId: string; assuranceLevel: 1 | 2 | 3 }[];
}

// The steps on Opus 5.5 ⇄ GPT-6.3 Astra's Opus side on the rig (operator directive, 2026-10-19): the
// designs, the developer and the hosted conversations. Every other step that runs a model is on
// the Sol side; a person tries the preview. Off the rig each falls through to the Null agent.
const ON_OPUS: ReadonlySet<string> = new Set([
  'solution_architect',
  'detailed_design',
  'developer',
  'cr_intake',
  'run_conversation',
  'target_chat',
  'assist',
]);

export const FAST_STEPS: ReadonlySet<string> = new Set([
  'design_triage',
  'planning_triage',
  'ask_judge',
  'ask',
]);

// The steps a person talks to: a session Rogo hosts, on Opus 5.5's hosted agent.
const HOSTED_CONVERSATIONS: ReadonlySet<string> = new Set([
  'cr_intake',
  'run_conversation',
  'target_chat',
  'assist',
]);

// The steps the rig puts on an agent though they are not headless pipeline steps.
const RIG_MODEL_STEPS: ReadonlySet<string> = new Set([
  ...ON_OPUS,
  'run_analysis',
  'merge_resolution',
  'ask_judge',
  // Rogo's direct questions (dispatcher-keeps-work-moving 1.2): the agent assigned here answers.
  'ask',
]);

export function globalDefaultPolicy(
  defaultHarness: 'dsh' | null,
  askModel?: string,
): GlobalDefaultPolicy {
  const realRig = defaultHarness !== null;
  const headless: HeadlessDefault | null =
    defaultHarness === 'dsh'
      ? {
          agentId: CATALOG_AGENT_IDS.gptChain,
          label: `Opus 5.5 ⇄ GPT-6.3 Astra, both at medium (${DEFAULT_HARNESS_VAR}=dsh)`,
        }
      : null;

  const defaultAgentFor = (activityType: string): string => {
    if (SYSTEM_ACTIVITIES.includes(activityType)) return CATALOG_AGENT_IDS.system;
    if (askModel?.trim() === 'agent/ask' && activityType === 'ask')
      return CATALOG_AGENT_IDS.gptChain;
    if (activityType === 'claim_verifier') return CATALOG_AGENT_IDS.gptChain;
    if (activityType === 'intake_needs') return CATALOG_AGENT_IDS.claudeChain;
    if (realRig && FAST_STEPS.has(activityType)) return CATALOG_AGENT_IDS.gptFast;
    if (!realRig) return CATALOG_AGENT_IDS.nullAgent;
    // Someone tries the deployed preview and says whether it works. A model
    // cannot, and the one that pretended to approved CR-8 in three minutes.
    if (activityType === 'integration_review') return CATALOG_AGENT_IDS.human;
    if (!RIG_MODEL_STEPS.has(activityType) && !HEADLESS_ACTIVITIES.has(activityType)) {
      return CATALOG_AGENT_IDS.nullAgent;
    }
    // The hosted conversations run on Opus 5.5 in a hosted session, which a headless agent cannot.
    if (HOSTED_CONVERSATIONS.has(activityType)) return CATALOG_AGENT_IDS.runConversation;
    return ON_OPUS.has(activityType) ? CATALOG_AGENT_IDS.claudeChain : CATALOG_AGENT_IDS.gptChain;
  };

  return {
    realRig,
    headless,
    defaultAgentFor,
    levelledDefaults: [],
  };
}
