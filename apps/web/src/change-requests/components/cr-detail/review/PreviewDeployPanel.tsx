'use client';

// `preview_deploy` — the repo's configured deploy command, run before the
// integration decision (preview-deploy plan, Phase 1/3). A system handler,
// not a contract: no `@rogo/api-schemas` schema behind it, only the
// `system_result` shape `previewDeployHandler` writes by hand — read
// defensively with `typeof` checks, same posture as VerificationPanel.

import { Verdict } from '../kit/Verdict';
import type { PanelFileProps } from '../panelFileProps';
import { Fold, str } from '../stepPanelKit';

export function PreviewDeployPanel({ record }: PanelFileProps) {
  const output = record?.outputData;
  if (output?.['shape'] !== 'system_result') return null;

  const summary = str(output['summary']);
  if (summary === '') return null;

  const previewUrl = typeof output['previewUrl'] === 'string' ? output['previewUrl'] : null;
  const skipped = typeof output['skipped'] === 'string' ? output['skipped'] : null;
  const outputTail = str(output['outputTail']);

  return (
    <div className="space-y-4" data-testid="preview-deploy-panel">
      {previewUrl === null ? (
        <Verdict tone="muted" verdict={summary} />
      ) : (
        // The server summary already carries the URL (`deployed at <url>`), so
        // with a URL the line is composed here and says it once, as the link.
        <Verdict
          tone="success"
          verdict="Deployed at"
          qualifier={
            <>
              {' '}
              <a
                href={previewUrl}
                target="_blank"
                rel="noreferrer"
                className="text-accent underline"
                data-testid="preview-deploy-link"
              >
                {previewUrl}
              </a>
            </>
          }
        />
      )}
      {skipped !== null && (
        <p className="text-xs text-muted-foreground" data-testid="preview-deploy-skipped">
          {skipped}
        </p>
      )}
      {outputTail !== '' && (
        <Fold title="Deploy output">
          <pre className="overflow-x-auto whitespace-pre-wrap rounded border p-2 font-mono text-xs text-muted-foreground">
            {outputTail}
          </pre>
        </Fold>
      )}
    </div>
  );
}
