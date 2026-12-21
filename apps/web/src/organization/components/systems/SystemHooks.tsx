'use client';

// A System's hooks on the Systems page (_plans/cr-retro/improvement-bot.md, 2.5): the URLs its bot
// listens on, the events each is sent, and how its deliveries went — the last one, and what is
// failing. Add a hook (its secret shown once, to give the bot), send a test, re-send the last day's
// events, switch one off or on, remove one. The list is the server's; after each change the page is
// read again.

import {
  type BotHookDeliveryWire,
  type BotHookWire,
  type HookedEventType,
  hookedEventTypeSchema,
  type System,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useId, useState } from 'react';
import {
  addHook,
  changeHook,
  redeliverHook,
  removeHook,
  testHook,
} from '@/organization/lib/systemHooksClient';
import { Banner, type BannerTone } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { ConfirmDialog } from '@/shared/components/ui/confirm-dialog';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { XIcon } from '@/shared/components/ui/icons';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

// Every type a bot may hook, in a few words. A Record over the schema's type, so a type added there
// fails the typecheck here until it is named.
const HOOK_EVENT_LABELS: Readonly<Record<HookedEventType, string>> = {
  'cr.run_record.sealed': 'Run recorded',
  'cr.run_audit.audited': 'Audit written',
  'cr.retrospective.finished': 'Retrospective finished',
  'cr.retrospective.answered': 'Follow-up answered',
  'cr.finding.decided': 'Finding decided',
  'run_analysis.answered': 'Question answered',
  'cr.signal.needs_you': 'Needs you',
  'cr.signal.stuck': 'Stuck',
  'cr.signal.failed': 'Failed',
  'cr.signal.stranded': 'Stranded',
  'cr.signal.ready': 'Ready',
  'cr.signal.ended': 'Ended',
  'cr.signal.finished': 'Finished',
  'work.signal.ready_to_close': 'Work ready to close',
  'work.signal.plan_moved': 'Plan moved a started CR',
  'work.signal.stale': 'Work gone quiet',
  'work.signal.proposal_decided': 'Proposal decided',
  'work.signal.proposal_created': 'Proposal made',
};

// The checkbox list: the schema's types, in its order (_plans/change-request-agent-interface.md,
// 5.6).
export const HOOK_EVENTS: readonly { type: HookedEventType; label: string }[] =
  hookedEventTypeSchema.options.map((type) => ({
    type,
    // eslint-disable-next-line security/detect-object-injection -- keyed by the schema's own enum
    label: HOOK_EVENT_LABELS[type],
  }));

// A change request's and a work item's signals (_plans/work-tracking-agent-interface.md, 4.5).
const SIGNAL_EVENTS: readonly HookedEventType[] = hookedEventTypeSchema.options.filter(
  (type) => type.startsWith('cr.signal.') || type.startsWith('work.signal.'),
);

// What a new hook starts with: a customer's System its runs and retrospectives; the operations
// System, which hears every customer, the change request and work item signals.
function defaultEvents(system: System): readonly HookedEventType[] {
  if (system.customerId === null) return SIGNAL_EVENTS;
  return ['cr.run_record.sealed', 'cr.retrospective.finished'];
}

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SystemHooksProps {
  readonly system: System;
  /** Its hooks; null when they could not be read. */
  readonly hooks: readonly BotHookWire[] | null;
  /** Read the page again. */
  readonly onChanged: () => void;
}

interface Notice {
  readonly tone: BannerTone;
  readonly text: string;
  /** A new hook's secret, shown this once. */
  readonly secret?: string;
}

function labelOf(type: string): string {
  const parsed = hookedEventTypeSchema.safeParse(type);
  return parsed.success ? HOOK_EVENT_LABELS[parsed.data] : type;
}

/** How a delivery went, in a few words. */
export function deliveryWords(delivery: BotHookDeliveryWire): {
  tone: 'success' | 'destructive' | 'warning' | 'muted';
  text: string;
  at: string | null;
} {
  const what = labelOf(delivery.type);
  if (delivery.deliveredAt !== null) {
    return { tone: 'success', text: `${what} delivered`, at: delivery.deliveredAt };
  }
  if (delivery.givenUpAt !== null) {
    return {
      tone: 'destructive',
      text: `${what} given up: ${delivery.lastError ?? 'no answer'}`,
      at: delivery.givenUpAt,
    };
  }
  if (delivery.attempts > 0) {
    return {
      tone: 'warning',
      text: `${what} failing (${delivery.lastError ?? 'no answer'}), tried ${String(delivery.attempts)}×`,
      at: delivery.lastAttemptAt,
    };
  }
  return { tone: 'muted', text: `${what} queued`, at: delivery.createdAt };
}

const TONE_TEXT = {
  success: 'text-success',
  destructive: 'text-destructive',
  warning: 'text-warning',
  muted: 'text-muted-foreground',
} as const;

function AddHookForm({
  system,
  onAdded,
  onCancel,
}: {
  readonly system: System;
  readonly onAdded: (secret: string) => void;
  readonly onCancel: () => void;
}) {
  const api = useBrowserApi();
  const urlId = useId();
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<readonly HookedEventType[]>(() => defaultEvents(system));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toggleEvent = (type: HookedEventType, checked: boolean): void => {
    setEvents((was) => (checked ? [...was, type] : was.filter((t) => t !== type)));
  };

  const submit = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const created = await addHook(api, system.id, { url: url.trim(), events: [...events] });
      onAdded(created.secret);
    } catch (error) {
      setProblem(errorMessage(error, 'the request failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      aria-label={`Add a hook to ${system.name}`}
      className="flex flex-col gap-3 rounded-md border bg-background p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field>
        <Label htmlFor={urlId}>URL</Label>
        <Input
          id={urlId}
          value={url}
          placeholder="https://bot.example/hooks/rogo"
          aria-invalid={problem === null ? undefined : true}
          onChange={(event) => {
            setUrl(event.target.value);
          }}
        />
        {problem === null ? (
          <FieldHint>Rogo posts each event here, signed with the hook’s secret.</FieldHint>
        ) : (
          <FieldHint tone="error">{problem}</FieldHint>
        )}
      </Field>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-[13px] font-medium">Events</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {HOOK_EVENTS.map(({ type, label }) => (
            <Checkbox
              key={type}
              label={label}
              checked={events.includes(type)}
              onCheckedChange={(checked) => {
                toggleEvent(type, checked);
              }}
            />
          ))}
        </div>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || url.trim() === '' || events.length === 0}>
          Add hook
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function HookRow({
  system,
  hook,
  onNotice,
  onRemove,
  onChanged,
}: {
  readonly system: System;
  readonly hook: BotHookWire;
  readonly onNotice: (notice: Notice) => void;
  readonly onRemove: () => void;
  readonly onChanged: () => void;
}) {
  const api = useBrowserApi();
  const [busy, setBusy] = useState(false);
  const [last] = hook.recent;
  const failing = hook.recent.filter((d) => d.deliveredAt === null && d.attempts > 0);

  const run = async (what: string, act: () => Promise<string>): Promise<void> => {
    setBusy(true);
    try {
      onNotice({ tone: 'success', text: await act() });
      onChanged();
    } catch (error) {
      const why = errorMessage(error, 'the request failed');
      onNotice({ tone: 'destructive', text: `${what}: ${why}.` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      data-active={hook.active ? 'true' : 'false'}
      className={cn(
        'flex flex-col gap-1.5 border-t p-3 first:border-t-0',
        !hook.active && 'text-muted-foreground',
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs break-all">{hook.url}</span>
        <span className="text-xs text-muted-foreground">{hook.active ? 'On' : 'Off'}</span>
        <span className="ml-auto flex gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !hook.active}
            onClick={() => {
              void run('The test failed', async () => {
                const ping = await testHook(api, system.id, hook.id);
                return ping.deliveredAt === null
                  ? `The test reached nothing: ${ping.lastError ?? 'no answer'}.`
                  : `The test was delivered (HTTP ${String(ping.lastStatus)}).`;
              });
            }}
          >
            Test
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !hook.active}
            onClick={() => {
              void run('Nothing was re-sent', async () => {
                const since = new Date(Date.now() - DAY_MS).toISOString();
                const { queued, truncated } = await redeliverHook(api, system.id, hook.id, {
                  since,
                });
                const more = truncated ? ' There were more: ask again later for the rest.' : '';
                return `${String(queued)} event${queued === 1 ? '' : 's'} of the last day queued again.${more}`;
              });
            }}
          >
            Re-send last day
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              void run('Not changed', async () => {
                await changeHook(api, system.id, hook.id, { active: !hook.active });
                return hook.active ? 'Hook switched off.' : 'Hook switched on.';
              });
            }}
          >
            {hook.active ? 'Switch off' : 'Switch on'}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onRemove}>
            Remove
          </Button>
        </span>
      </div>
      <div className="text-xs text-muted-foreground">
        {hook.events.map((type) => labelOf(type)).join(' · ')}
      </div>
      {last === undefined ? (
        <div className="text-xs text-muted-foreground">Nothing sent yet.</div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-2 text-xs">
          <span className={TONE_TEXT[deliveryWords(last).tone]}>{deliveryWords(last).text}</span>
          <RelativeTime iso={deliveryWords(last).at} className="text-muted-foreground" />
          {failing.length > 1 ? (
            <span className="text-warning">
              {String(failing.length)} of the last deliveries failing
            </span>
          ) : null}
        </div>
      )}
    </li>
  );
}

export function SystemHooks({ system, hooks, onChanged }: SystemHooksProps) {
  const api = useBrowserApi();
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [removing, setRemoving] = useState<BotHookWire | null>(null);

  const remove = async (hook: BotHookWire): Promise<void> => {
    setRemoving(null);
    try {
      await removeHook(api, system.id, hook.id);
      setNotice({ tone: 'success', text: 'Hook removed, with its deliveries.' });
      onChanged();
    } catch (error) {
      const why = errorMessage(error, 'the request failed');
      setNotice({ tone: 'destructive', text: `Not removed: ${why}.` });
    }
  };

  return (
    <section
      aria-label={`Hooks of ${system.name}`}
      className="flex flex-col gap-2 rounded-lg border bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <h3 className="text-[14px] font-semibold">{system.name}</h3>
        {system.customerId === null ? (
          <span className="text-xs text-muted-foreground">every customer’s events</span>
        ) : null}
        {adding ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto"
            disabled={!system.active}
            onClick={() => {
              setNotice(null);
              setAdding(true);
            }}
          >
            Add hook
          </Button>
        )}
      </div>
      {notice === null ? null : (
        <Banner
          tone={notice.tone}
          role={notice.tone === 'destructive' ? 'alert' : 'status'}
          className="flex items-start gap-2 rounded-md py-1.5 text-[13px]"
        >
          <span className="flex flex-1 flex-col gap-1">
            <span>{notice.text}</span>
            {notice.secret === undefined ? null : (
              <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs break-all text-foreground">
                {notice.secret}
              </code>
            )}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Dismiss"
            className="size-6 text-current"
            onClick={() => {
              setNotice(null);
            }}
          >
            <XIcon />
          </Button>
        </Banner>
      )}
      {adding ? (
        <AddHookForm
          system={system}
          onCancel={() => {
            setAdding(false);
          }}
          onAdded={(secret) => {
            setAdding(false);
            setNotice({
              tone: 'success',
              text: 'Hook added. Give the bot this secret now: it is not shown again.',
              secret,
            });
            onChanged();
          }}
        />
      ) : null}
      {hooks === null ? (
        <p className="text-xs text-destructive">Its hooks could not be read.</p>
      ) : null}
      {hooks?.length === 0 ? (
        <p className="text-xs text-muted-foreground">No hooks: its bot hears of nothing.</p>
      ) : null}
      {hooks === null || hooks.length === 0 ? null : (
        <ul className="rounded-md border">
          {hooks.map((hook) => (
            <HookRow
              key={hook.id}
              system={system}
              hook={hook}
              onNotice={setNotice}
              onChanged={onChanged}
              onRemove={() => {
                setRemoving(hook);
              }}
            />
          ))}
        </ul>
      )}
      {removing === null ? null : (
        <ConfirmDialog
          open
          onClose={() => {
            setRemoving(null);
          }}
          title="Remove this hook?"
          actions={[
            {
              label: 'Cancel',
              variant: 'outline',
              onClick: () => {
                setRemoving(null);
              },
              autoFocus: true,
            },
            {
              label: 'Remove',
              variant: 'destructive',
              onClick: () => {
                void remove(removing);
              },
            },
          ]}
        >
          <p className="text-muted-foreground">
            {removing.url} hears of nothing from now on; its deliveries go with it.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
