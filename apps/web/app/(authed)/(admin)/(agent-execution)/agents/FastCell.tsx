'use client';

import type { Agent } from '@rogo/api-schemas';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FastUse } from '@/agent-execution/lib/agents';
import { Checkbox } from '@/shared/components/ui/checkbox';

import { setAgentFastAction } from './actions';

export function FastCell({
  agent,
  use,
}: {
  readonly agent: Pick<Agent, 'id' | 'fast'>;
  readonly use: FastUse;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (use === 'none') return <span className="text-muted-foreground">—</span>;

  async function handleChange(next: boolean): Promise<void> {
    setSaving(true);
    setError(null);
    let result: { error: string | null };
    try {
      result = await setAgentFastAction(agent.id, next);
    } catch (error_) {
      setSaving(false);
      throw error_;
    }
    setSaving(false);
    if (result.error === null) router.refresh();
    else setError(result.error);
  }

  return (
    <span className="flex flex-col gap-1">
      <Checkbox
        aria-label={`Fast for ${agent.id}`}
        checked={agent.fast ?? false}
        disabled={saving}
        onCheckedChange={(next) => void handleChange(next)}
        label={use === 'fallback' ? 'Fallback only' : undefined}
      />
      {error !== null && <span className="text-destructive">{error}</span>}
    </span>
  );
}
