import { type Experiment, experimentsPartSchema } from '@rogo/api-schemas';

import { Disclosure } from '@/shared/components/ui/disclosure';
import { Pill } from '@/shared/components/ui/pill';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import {
  EXPERIMENT_NOT_RUN_CHIP,
  experimentResultChip,
  experimentResultLabel,
} from '@/shared/lib/status';

const PRE =
  'max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-all rounded border bg-muted p-2 font-mono text-xs text-foreground';
const FOLD_SUMMARY = 'text-xs text-muted-foreground';

export function experimentsOf(value: unknown): readonly Experiment[] {
  const parsed = experimentsPartSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

type Result = Experiment['results'][number];

function ResultRow({ result }: { readonly result: Result }) {
  const output = result.output ?? '';
  return (
    <li className="space-y-1" data-testid="experiment-result">
      <div className="flex flex-wrap items-center gap-2">
        <Pill className={experimentResultChip(result.state)}>
          {experimentResultLabel(result.state)}
        </Pill>
        <span className="min-w-0 break-all font-mono text-xs">{result.check}</span>
        <RelativeTime iso={result.at} className="text-xs text-muted-foreground" />
      </div>
      {output !== '' && (
        <Disclosure summary="Output" summaryClassName={FOLD_SUMMARY}>
          <pre className={PRE} data-testid="experiment-output">
            {output}
          </pre>
        </Disclosure>
      )}
    </li>
  );
}

function Trial({ experiment }: { readonly experiment: Experiment }) {
  const { path, results, diff } = experiment;
  return (
    <li className="min-w-0 space-y-1.5 rounded border p-2" data-testid="experiment">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-all font-mono text-xs font-medium">{path}</span>
        {results.length === 0 && <Pill className={EXPERIMENT_NOT_RUN_CHIP}>not run</Pill>}
      </div>
      {results.length > 0 && (
        <ul aria-label={`What was run on ${path}`} className="space-y-1.5">
          {results.map((result, index) => (
            <ResultRow key={`${result.at}-${String(index)}`} result={result} />
          ))}
        </ul>
      )}
      <Disclosure summary="The code" summaryClassName={FOLD_SUMMARY}>
        <pre className={PRE} data-testid="experiment-code">
          {experiment.content}
        </pre>
      </Disclosure>
      {diff !== undefined && diff !== '' && (
        <Disclosure summary="What it changed in the file" summaryClassName={FOLD_SUMMARY}>
          <pre className={PRE} data-testid="experiment-diff">
            {diff}
          </pre>
        </Disclosure>
      )}
    </li>
  );
}

export function ExperimentList({
  experiments,
  label = 'What was tried',
}: {
  readonly experiments: readonly Experiment[];
  readonly label?: string;
}) {
  if (experiments.length === 0) return null;
  return (
    <ul aria-label={label} className="min-w-0 space-y-2">
      {experiments.map((experiment, index) => (
        <Trial
          key={`${experiment.path}-${experiment.at}-${String(index)}`}
          experiment={experiment}
        />
      ))}
    </ul>
  );
}
