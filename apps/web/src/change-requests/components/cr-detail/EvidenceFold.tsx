// What a failure was decided on — a judge's reply, a subprocess's output —
// folded behind one line (_plans/run-logging/run-logging-and-error-handling.md
// 2.11): the api keeps it bounded (4 KB) and secret-scrubbed, and the page
// shows it as it was, in a monospace block, closed by default. The problem
// banner and a judge's `not_checked` entry draw it the same way.

import { Disclosure } from '@/shared/components/ui/disclosure';

export function EvidenceFold({
  evidence,
  summary = 'Evidence',
  testId,
}: {
  readonly evidence: string;
  readonly summary?: string;
  readonly testId: string;
}) {
  if (evidence.trim() === '') return null;
  return (
    <Disclosure
      summary={summary}
      summaryClassName="w-fit text-xs text-muted-foreground hover:text-foreground"
      data-testid={testId}
    >
      <pre
        className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded border bg-muted p-2 font-mono text-xs text-foreground"
        data-testid={`${testId}-text`}
      >
        {evidence}
      </pre>
    </Disclosure>
  );
}
