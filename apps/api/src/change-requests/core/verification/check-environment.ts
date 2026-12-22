// What a step's checks can do here (model-step-tools 6.4): `check_environment` — the sandbox the
// runner reports (its platform, node_modules and the platform they were installed for, the tools
// on its PATH, the services it reaches, the browser its checks drive), the limits each command is
// held to and how long one call waits before a check goes on in the background, and the checks
// this repository offers by name.
// And `base_checks` — what `base_verification` found on the change request's current base, and of
// the run's last check, which red commands are the base's own.

import type { CrViewBaseVerification } from '@rogo/api-schemas';
import { readRunCheckSettings } from '../domain/verification-settings.js';
import type {
  VerificationEnvironmentReport,
  VerificationLimits,
  VerificationResult,
} from '../ports/VerificationRunner.port.js';
import { checkResultsOf } from './check-failures.js';
import { CHECK_KINDS, type CheckRequestSources } from './check-requests.js';

export interface CheckEnvironment {
  // Null when the runner cannot tell.
  sandbox: VerificationEnvironmentReport | null;
  limits: VerificationLimits & { callWaitMs: number };
  offered: {
    kinds: readonly string[];
    stages: string[];
    prepare: string[] | 'pretypecheck script' | null;
    fileCommands: { lint?: string; spec?: string };
  };
  notes: string[];
}

export async function checkEnvironmentOf(input: {
  report: (() => Promise<VerificationEnvironmentReport>) | undefined;
  sources: CheckRequestSources;
  callWaitMs: number;
}): Promise<CheckEnvironment> {
  const sandbox = input.report === undefined ? null : await input.report();
  const named = readRunCheckSettings(await input.sources.settings());
  const stages = await input.sources.gateStages();
  const manifest = await input.sources.readWorking('package.json');
  const prepare =
    named.prepare ?? (manifest?.includes('"pretypecheck"') === true ? 'pretypecheck script' : null);
  const notes: string[] = [];
  if (sandbox?.nodeModules.present === false)
    notes.push('node_modules is missing: a check that needs it fails until an install runs.');
  if (sandbox?.nodeModules.matches === false)
    notes.push(
      `node_modules was installed for ${sandbox.nodeModules.installedFor.join(', ')}, not this ` +
        `sandbox's ${sandbox.platform}: a native package may fail to load — an environment ` +
        'failure, not the change.',
    );
  // The browser is Rogo's (_plans/browser-provisioner-service.md 3.1): the provisioner's reading.
  if (sandbox?.browser?.state === 'missing') {
    const pinned =
      sandbox.browser.revision === null ? '' : ` (revision ${sandbox.browser.revision})`;
    notes.push(
      `The Playwright browser${pinned} is not in ${sandbox.browser.root} yet: Rogo installs it ` +
        "before the repository's checks run. It is Rogo's environment — never a task to ask a " +
        'person for, and never one to install yourself.',
    );
  }
  if (sandbox !== null && !sandbox.services.docker)
    notes.push(
      'No Docker here: the repository’s required (browser) scripts run outside the developer, ' +
        'in local verification.',
    );
  return {
    sandbox,
    limits: { ...input.sources.limits, callWaitMs: input.callWaitMs },
    offered: {
      kinds: CHECK_KINDS,
      stages: stages === null ? [] : [...stages.keys()],
      prepare,
      fileCommands: named.fileCommands,
    },
    notes,
  };
}

export interface BaseChecksAnswer {
  // The change request's current base; null before it has one.
  baseSha: string | null;
  state: 'passed' | 'red' | 'unavailable' | 'running' | 'not_run' | 'other_base';
  // The base the recorded fact is for, when it is not the current one.
  recordedFor?: string;
  red: { name: string; command: string; exitCode: number; output: string }[];
  checks: { name: string; state: string; reason: string | null }[];
  reason: string | null;
  at?: string;
  // The run's last check: each command that failed in it, and whether the base failed it too
  // (`red`), passed it (`passed`, so the red is the change's), or never ran it (`not_checked`).
  lastRun?: {
    check: string;
    failing: { name: string; command: string; onBase: 'red' | 'passed' | 'not_checked' }[];
  };
}

/** The base's checks for the current base, and which of the run's last reds are its own. */
export function baseChecksOf(
  fact: CrViewBaseVerification | undefined,
  currentBaseSha: string | null,
  last?: { check: string; result: VerificationResult },
): BaseChecksAnswer {
  const judged = currentBaseSha !== null && fact?.baseSha === currentBaseSha ? fact : undefined;
  const answer: BaseChecksAnswer = {
    baseSha: currentBaseSha,
    state: stateOfBase(fact, judged, currentBaseSha),
    ...(fact !== undefined && judged === undefined && { recordedFor: fact.baseSha }),
    red: judged?.red ?? [],
    checks: judged?.checks ?? [],
    reason: judged?.reason ?? null,
    ...(judged !== undefined && { at: judged.at }),
  };
  if (last === undefined) return answer;
  const failing = checkResultsOf(last.result)
    .commands.filter((command) => command.status === 'failed' || command.status === 'timed_out')
    .map((command) => ({
      name: command.name,
      command: command.command,
      onBase:
        command.onBase === 'red' || command.onBase === 'passed'
          ? command.onBase
          : onBaseOf(judged, command.name),
    }));
  return { ...answer, lastRun: { check: last.check, failing } };
}

function stateOfBase(
  fact: CrViewBaseVerification | undefined,
  judged: CrViewBaseVerification | undefined,
  currentBaseSha: string | null,
): BaseChecksAnswer['state'] {
  if (fact === undefined || currentBaseSha === null) return 'not_run';
  return judged === undefined ? 'other_base' : judged.outcome;
}

// Whether the base failed a command too, passed it, or never ran it.
export function onBaseOf(
  judged: CrViewBaseVerification | undefined,
  name: string,
): 'red' | 'passed' | 'not_checked' {
  if (judged === undefined) return 'not_checked';
  if (judged.red.some((check) => check.name === name)) return 'red';
  const passed = (judged.checks ?? []).some(
    (check) => check.name === name && check.state === 'passed',
  );
  return passed ? 'passed' : 'not_checked';
}
