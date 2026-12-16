// An Epic's waves, one line each: which change requests run side by side, in
// order, and why. Fed by a `ResolveWaveMember` (view-model.ts), so it draws a
// stored plan (change request ids), a proposal and a rework draft (`C` keys)
// alike. The high-level design draws its waves with it; the plan's other wave
// drawings (`PlanWaves`, `WaveLine`, `EpicPlanView`'s) keep their own extras
// (badges, notes, dropped rows) and may move onto it later.

import { cn } from '@/shared/lib/utils';

import type { HldWave } from './view-model';

export function WaveStrip({
  waves,
  className,
}: {
  readonly waves: readonly HldWave[];
  readonly className?: string;
}) {
  if (waves.length === 0) return null;
  return (
    <ol aria-label="Waves" className={cn('flex flex-col gap-1 text-[13px]', className)}>
      {waves.map((wave, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a wave is its place in the plan
        <li key={index} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="w-14 shrink-0 text-muted-foreground">{`Wave ${String(index + 1)}`}</span>
          {wave.members.length === 0 ? (
            <span className="shrink-0 text-muted-foreground">—</span>
          ) : (
            <span className="flex shrink-0 flex-wrap gap-1">
              {wave.members.map((member) => (
                <span
                  key={member.label}
                  title={member.title}
                  className="inline-flex max-w-64 items-baseline gap-1 rounded-sm border px-1.5 py-0.5"
                >
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {member.label}
                  </span>
                  <span className="truncate">{member.title}</span>
                </span>
              ))}
            </span>
          )}
          {wave.why === '' ? null : (
            <span className="min-w-0 flex-1 truncate text-muted-foreground" title={wave.why}>
              {wave.why}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}
