import type { Experiment } from '@rogo/api-schemas';

const FENCE = '````';

export function renderExperiments(title: string, experiments: readonly Experiment[]): string {
  const parts = [
    `# ${title}`,
    'What was tried in a workspace of its own while this was written, and what each run showed. None of it is delivered code.',
  ];
  for (const [index, experiment] of experiments.entries()) {
    const kind = experiment.diff === undefined ? 'New file' : 'Trial change';
    const shown =
      experiment.diff === undefined
        ? `${FENCE}\n${experiment.content.trimEnd()}\n${FENCE}`
        : `${FENCE}diff\n${experiment.diff.trimEnd()}\n${FENCE}`;
    parts.push(
      `## Experiment ${String(index + 1)} — ${experiment.path}`,
      `${kind}, ${experiment.at}.`,
      shown,
      ...(experiment.results.length === 0
        ? ['Never run.']
        : experiment.results.map(
            (result) =>
              `**${result.check}: ${result.state}**${
                result.output === undefined
                  ? ''
                  : `\n\n${FENCE}\n${result.output.trimEnd()}\n${FENCE}`
              }`,
          )),
    );
  }
  return parts.join('\n\n');
}
