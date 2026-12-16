'use client';

// "If the subscription runs out" on the agent form (_plans/subscription-fallback/design.md, D4,
// R2–R3): the links a headless run moves to, in order, when its own plan is used up, down or
// cooling off — each another subscription's model at its own effort, up to two. Families may
// differ: crossing vendors is the point.

import type {
  ExecutionProfileDto,
  HarnessCapabilitiesDto,
  SubscriptionLink,
} from '@rogo/api-schemas';
import { effortWord } from '@/agent-execution/lib/agents';
import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { XIcon } from '@/shared/components/ui/icons';
import { Label } from '@/shared/components/ui/label';
import { Select } from '@/shared/components/ui/select';

import { linkEfforts, linkFor } from './subscriptionChain';

const HINT =
  'Used, in order, when the subscription is used up, down or at its threshold. The run starts again on the next one.';

function profileWords(
  profile: ExecutionProfileDto | undefined,
  harnesses: readonly HarnessCapabilitiesDto[],
  fallback: string,
): string {
  if (profile === undefined) return fallback;
  const harness = harnesses.find((h) => h.id === profile.harness)?.displayName ?? profile.harness;
  return `${harness} · ${profile.model ?? profile.id}`;
}

export function SubscriptionChainField({
  links,
  choices,
  profiles,
  harnesses,
  onChange,
}: {
  readonly links: readonly SubscriptionLink[];
  readonly choices: readonly ExecutionProfileDto[];
  readonly profiles: readonly ExecutionProfileDto[];
  readonly harnesses: readonly HarnessCapabilitiesDto[];
  readonly onChange: (links: SubscriptionLink[]) => void;
}) {
  const placeholder =
    choices.length === 0 ? 'No other subscription to add' : 'Add a subscription to fall back to…';
  return (
    <Field>
      <Label htmlFor="new-agent-subscription-fallback">If the subscription runs out</Label>
      {links.length === 0 ? null : (
        <ol aria-label="Subscription fallbacks, in order" className="flex flex-col gap-1">
          {links.map((link, index) => {
            const profile = profiles.find((p) => p.id === link.profile);
            const words = profileWords(profile, harnesses, link.profile);
            const effortId = `new-agent-subscription-effort-${String(index)}`;
            return (
              <li
                key={link.profile}
                className="flex items-center gap-2 rounded-md border px-2 py-0.5 text-[13px]"
              >
                <span className="w-5 tabular-nums text-muted-foreground">{index + 1}.</span>
                <span className="min-w-0 flex-1 truncate">{words}</span>
                <Label htmlFor={effortId} className="sr-only">
                  {`Effort for ${words}`}
                </Label>
                <Select
                  id={effortId}
                  className="h-7 w-28"
                  value={link.effort}
                  onChange={(event) => {
                    onChange(
                      links.map((l, i) =>
                        i === index ? { ...l, effort: event.target.value as typeof l.effort } : l,
                      ),
                    );
                  }}
                >
                  {linkEfforts(profile, harnesses).map((effort) => (
                    <option key={effort} value={effort}>
                      {effortWord(effort)}
                    </option>
                  ))}
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground"
                  aria-label={`Remove ${words}`}
                  onClick={() => {
                    onChange(links.filter((_, i) => i !== index));
                  }}
                >
                  <XIcon className="size-3.5" />
                </Button>
              </li>
            );
          })}
        </ol>
      )}
      <Select
        id="new-agent-subscription-fallback"
        value=""
        disabled={choices.length === 0}
        aria-describedby="new-agent-subscription-fallback-hint"
        onChange={(event) => {
          const profile = choices.find((p) => p.id === event.target.value);
          const link = profile === undefined ? null : linkFor(profile);
          if (link !== null) onChange([...links, link]);
        }}
      >
        <option value="">{placeholder}</option>
        {choices.map((p) => (
          <option key={p.id} value={p.id}>
            {profileWords(p, harnesses, p.id)}
          </option>
        ))}
      </Select>
      <FieldHint id="new-agent-subscription-fallback-hint">{HINT}</FieldHint>
    </Field>
  );
}
