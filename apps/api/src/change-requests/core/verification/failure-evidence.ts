import type { CrViewBaseVerification } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { crLogger } from '../../../logger.js';
import { commandKey } from '../../../shared/core/domain/command-key.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import {
  compareVerificationInputs,
  describeDrift,
  type VerificationDrift,
} from '../domain/check-fingerprint.js';
import { settledByRepeat, wantsBase, wantsRepeat } from '../domain/verification-policy.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrStore } from '../ports/CrStore.port.js';
import type {
  IVerificationRunner,
  VerificationBaseEvidence,
  VerificationCheck,
  VerificationEvidence,
  VerificationRepeat,
  VerificationResult,
  VerifyOptions,
} from '../ports/VerificationRunner.port.js';
import { baseVerificationFactOf, recordedForCurrentBase } from './base-verification.js';
import { onBaseOf } from './check-environment.js';
import { failingTestsOf, plainOutput, testFileOf } from './check-failures.js';
import { comparisonInput, keepCheckedRun, type TakenFingerprint } from './check-fingerprint.js';

export interface BaseCheckout {
  path: string;
  remove(): Promise<void>;
}

export interface BaseEvidenceSource {
  baseSha(): Promise<string | null>;
  recorded(): Promise<CrViewBaseVerification | null>;
  open(baseSha: string): Promise<BaseCheckout>;
}

export interface FailureEvidenceInput {
  result: VerificationResult;
  runner: Pick<IVerificationRunner, 'verify'>;
  worktreePath: string;
  options: VerifyOptions;
  before: TakenFingerprint | null;
  startedAt?: number;
  fingerprint: () => Promise<TakenFingerprint | null>;
  changedFiles: () => Promise<string[]>;
  want: { base?: BaseEvidenceSource };
}

export async function changedFilesOfChangeRequest(changeRequestId: string): Promise<string[]> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr?.baseSha == null) throw new Error('the change request has no base commit');
  const rows = await getGitService().changedFiles(cr.repositoryId, cr.id, cr.baseSha, null);
  return rows.map((row) => row.path);
}

export function baseEvidenceOfChangeRequest(input: {
  changeRequestId: string;
  repositoryId: string;
  checksKey: string;
}): BaseEvidenceSource {
  const { changeRequestId, repositoryId } = input;
  return {
    baseSha: async () => {
      const cr = await getChangeRequestService().findById(changeRequestId);
      return cr?.baseSha ?? null;
    },
    recorded: () =>
      recordedForCurrentBase(changeRequestId, input.checksKey, {
        store: getCrStore(),
        changeRequests: getChangeRequestService(),
      }),
    open: async (baseSha) => {
      const checkout = await getGitService().openBaseCheckout(
        repositoryId,
        changeRequestId,
        baseSha,
      );
      return {
        path: checkout.path,
        remove: () => getGitService().removeBaseCheckout(repositoryId, changeRequestId),
      };
    },
  };
}

type Gathered<T> = { found: T } | { missing: string };

const STOPPED = 'the run was stopped before the evidence was gathered';

function stopped(options: VerifyOptions): boolean {
  return options.signal?.aborted === true;
}

export async function gatherFailureEvidence(
  input: FailureEvidenceInput,
): Promise<VerificationResult> {
  const { before, result, startedAt, options } = input;
  if (result.verificationDrift) return result;
  const observe = async () => {
    if (before === null) return;
    const after = await input.fingerprint();
    const drift = compareVerificationInputs(
      comparisonInput(before),
      after && comparisonInput(after),
    );
    return { after, drift };
  };
  const observation = await observe();
  if (observation?.drift) return unstable(input, observation.drift);
  if (!result.checks.some((check) => wantsRepeat(check))) {
    if (observation && startedAt !== undefined && options.changeRequestId && !stopped(options))
      await keepCheckedRun({
        changeRequestId: options.changeRequestId,
        before,
        after: observation.after,
        result,
        startedAt,
      });
    return result;
  }
  const base = new BaseRuns(input);
  try {
    const checks: VerificationCheck[] = [];
    for (const check of result.checks) {
      if (!wantsRepeat(check)) {
        checks.push(check);
        continue;
      }
      const repeat = await runAgain(check, input);
      const repeated = await observe();
      if (repeated?.drift) return unstable(input, repeated.drift);
      checks.push(await evidenced(named(check), input, repeat, base));
    }
    return { ...result, checks };
  } finally {
    await base.close();
  }
}

function unstable(input: FailureEvidenceInput, drift: VerificationDrift): VerificationResult {
  if (input.options.changeRequestId)
    crLogger(input.options.changeRequestId).warn({ drift }, 'verification.inputs_changed');
  const missing = describeDrift(drift);
  const checks = input.result.checks.map((check) =>
    wantsRepeat(check) ? { ...named(check), evidence: { missing } } : check,
  );
  return { ...input.result, checks, verificationDrift: drift };
}

function named<T extends VerificationRepeat>(check: T): T {
  if (check.ok || check.failingTests !== undefined) return check;
  const failingTests = failingTestsOf(plainOutput(check.outputTail));
  return failingTests.length === 0 ? check : { ...check, failingTests };
}

async function evidenced(
  check: VerificationCheck,
  input: FailureEvidenceInput,
  repeat: Awaited<ReturnType<typeof runAgain>>,
  base: BaseRuns,
): Promise<VerificationCheck> {
  if ('missing' in repeat) return { ...check, evidence: { missing: repeat.missing } };
  if (repeat.found.ok) return await afterPass(check, repeat.found, input);
  const judged: VerificationCheck = { ...check, evidence: { repeat: repeat.found } };
  if (input.want.base === undefined || !wantsBase(judged)) return judged;
  return { ...judged, evidence: { ...judged.evidence, ...(await base.evidenceFor(judged)) } };
}

async function afterPass(
  check: VerificationCheck,
  repeat: VerificationRepeat,
  input: FailureEvidenceInput,
): Promise<VerificationCheck> {
  const testFiles = [
    ...new Set(
      (check.failingTests ?? []).flatMap((test) => {
        const file = testFileOf(test);
        return file === null ? [] : [file];
      }),
    ),
  ];
  let changedFiles: string[];
  try {
    changedFiles = testFiles.length === 0 ? [] : await input.changedFiles();
  } catch (error) {
    return {
      ...check,
      evidence: {
        missing: `it passed on its second run, and the files this change request changed could not be read: ${errorMessage(error)}`,
      },
    };
  }
  const judged: VerificationCheck = { ...check, evidence: { repeat, changedFiles, testFiles } };
  const settled = settledByRepeat(judged);
  if (settled.flaky !== undefined && input.options.changeRequestId !== undefined)
    crLogger(input.options.changeRequestId).warn(
      {
        command: settled.command,
        exitCode: settled.flaky.exitCode,
        failingTests: settled.flaky.failingTests,
      },
      'verification.flaky',
    );
  return settled;
}

function oneCommandOptions(check: VerificationCheck, options: VerifyOptions): VerifyOptions {
  const script = (options.requiredScripts ?? []).find(
    (entry) => entry.name === check.name || commandKey(entry.command) === commandKey(check.command),
  );
  return {
    commands: [check.command],
    ...(options.limits !== undefined && { limits: options.limits }),
    ...(options.signal !== undefined && { signal: options.signal }),
    ...(options.changeRequestId !== undefined && { changeRequestId: options.changeRequestId }),
    ...(script !== undefined && {
      requiredScripts: [script],
      ...(options.runOwner !== undefined && { runOwner: options.runOwner }),
    }),
  };
}

function checkOf(
  result: VerificationResult,
  check: VerificationCheck,
): Gathered<VerificationRepeat> {
  const same = result.checks.find(
    (entry) => commandKey(entry.command) === commandKey(check.command),
  );
  const found = same ?? result.checks.find((entry) => !entry.ok);
  if (found === undefined)
    return { missing: `it ran nothing: ${result.skipped ?? 'no check was reported'}` };
  const repeat: VerificationRepeat = {
    ...found,
    name: same === undefined ? found.name : check.name,
  };
  return { found: named(repeat) };
}

async function runAgain(
  check: VerificationCheck,
  input: FailureEvidenceInput,
): Promise<Gathered<VerificationRepeat>> {
  if (stopped(input.options)) return { missing: STOPPED };
  const one = oneCommandOptions(check, input.options);
  const options: VerifyOptions = {
    ...one,
    install: false,
    ...(input.options.baseCommit !== undefined && { baseCommit: input.options.baseCommit }),
    ...(one.requiredScripts !== undefined &&
      input.options.specManifest !== undefined && { specManifest: input.options.specManifest }),
  };
  try {
    const result = await input.runner.verify(input.worktreePath, options);
    if (stopped(input.options)) return { missing: STOPPED };
    const found = checkOf(result, check);
    return 'missing' in found ? { missing: `the second run: ${found.missing}` } : found;
  } catch (error) {
    if (stopped(input.options)) return { missing: STOPPED };
    return { missing: `the second run could not run: ${errorMessage(error)}` };
  }
}

class BaseRuns {
  private checkout: { baseSha: string; opened: BaseCheckout } | undefined;

  constructor(private readonly input: FailureEvidenceInput) {}

  async evidenceFor(
    check: VerificationCheck,
  ): Promise<Pick<VerificationEvidence, 'base' | 'missing'>> {
    const source = this.input.want.base;
    if (source === undefined) return {};
    let base: VerificationBaseEvidence;
    let baseSha: string | null;
    try {
      baseSha = await source.baseSha();
      if (baseSha === null)
        return { base: { state: 'unavailable', reason: 'the change request has no base commit' } };
      base =
        recordedEvidence(await source.recorded(), baseSha, check) ??
        (await this.run(source, baseSha, check));
      if ((await source.baseSha()) !== baseSha)
        return { missing: 'the base moved while it was being checked' };
    } catch (error) {
      if (stopped(this.input.options)) return { missing: STOPPED };
      return { base: { state: 'unavailable', reason: errorMessage(error) } };
    }
    return { base };
  }

  private async run(
    source: BaseEvidenceSource,
    baseSha: string,
    check: VerificationCheck,
  ): Promise<VerificationBaseEvidence> {
    if (this.checkout?.baseSha !== baseSha) {
      await this.close();
      this.checkout = { baseSha, opened: await source.open(baseSha) };
    }
    const started = Date.now();
    const result = await this.input.runner.verify(this.checkout.opened.path, {
      ...oneCommandOptions(check, this.input.options),
      baseCommit: baseSha,
    });
    if (stopped(this.input.options)) throw new Error(STOPPED);
    const ran = result.checks.map((entry) =>
      commandKey(entry.command) === commandKey(check.command)
        ? { ...entry, name: check.name }
        : entry,
    );
    const fact = baseVerificationFactOf(
      { ...result, checks: ran },
      baseSha,
      Date.now() - started,
      new Date(),
    );
    const own = (fact.checks ?? []).find((entry) => entry.name === check.name);
    return (
      evidenceOfFact(fact, baseSha, check, 'run') ?? {
        state: 'unavailable',
        reason:
          own?.reason ??
          fact.reason ??
          result.skipped ??
          (fact.red.length > 0
            ? `the base failed ${fact.red.map((entry) => entry.name).join(', ')} before the command ran`
            : 'the base run gave no result for the command'),
      }
    );
  }

  async close(): Promise<void> {
    const checkout = this.checkout;
    this.checkout = undefined;
    if (checkout === undefined) return;
    try {
      await checkout.opened.remove();
    } catch (error) {
      if (this.input.options.changeRequestId !== undefined)
        crLogger(this.input.options.changeRequestId).warn(
          { err: error },
          'verification.base_checkout_not_removed',
        );
    }
  }
}

function recordedEvidence(
  fact: CrViewBaseVerification | null,
  baseSha: string,
  check: VerificationCheck,
): VerificationBaseEvidence | null {
  return fact?.baseSha === baseSha ? evidenceOfFact(fact, baseSha, check, 'recorded') : null;
}

function evidenceOfFact(
  fact: CrViewBaseVerification,
  baseSha: string,
  check: VerificationCheck,
  source: 'recorded' | 'run',
): VerificationBaseEvidence | null {
  const on = onBaseOf(fact, check.name);
  if (on === 'passed') return { state: 'passed', baseSha, source };
  if (on !== 'red') return null;
  const red = fact.red.find((entry) => entry.name === check.name);
  return {
    state: 'red',
    baseSha,
    source,
    failingTests: red?.failingTests ?? failingTestsOf(plainOutput(red?.output ?? '')),
  };
}
