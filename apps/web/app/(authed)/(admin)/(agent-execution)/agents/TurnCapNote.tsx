import Link from 'next/link';
import { turnCapWords } from '@/agent-execution/lib/agents';
import { settingFieldId } from '../../(platform)/settings/settingsModel';

// A line under the agent's model: the turn cap its runs are held to at global scope, linked to the
// setting it comes from on /settings (_plans/agent-run-caps-as-settings.md, 3.3). The row owns no
// cap — the operator changes it there. Nothing when the agent has none.
export function TurnCapNote({
  maxTurns,
  setting,
}: {
  readonly maxTurns: number | null;
  readonly setting: string | null;
}) {
  const words = turnCapWords(maxTurns, setting);
  if (words === null || setting === null) return null;
  const href = `/settings#${settingFieldId(setting, { level: 'global', id: null })}`;
  return (
    <div className="text-xs text-muted-foreground">
      <Link href={href} className="underline underline-offset-2" title={`Setting ${setting}`}>
        {words}
      </Link>
    </div>
  );
}
