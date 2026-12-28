'use client';

// The Subscriptions page (_plans/subscription-fallback/design.md, D11): the operator's own plans
// on the harnesses that reach their vendor themselves, as this environment holds them. Per
// subscription: its state (available, cooling down until, exhausted until, needs login,
// disabled), what is left of each usage window and when it resets, its settings — enabled, how
// many runs at once, the percent left a step stops at — and the slots runs hold on it now. Clear
// a cooldown before its time; read the usage now.
//
// The list is the server's; after each change the page is read again.

import {
  MAX_SUBSCRIPTION_CONCURRENT,
  type PlanFigures,
  type Subscription,
  type UpdateSubscriptionBody,
  type UsageWindowWire,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState, useTransition } from 'react';
import { changeSubscription, clearCooldown, refreshUsage } from '@/models/lib/subscriptionsClient';
import {
  checkSettings,
  concurrencyWarning,
  draftOf,
  leaseKindWords,
  percentLeft,
  type SettingsDraft,
  slotLeases,
  stateLabel,
  statusWhy,
  subscriptionStatus,
  windowLabel,
} from '@/models/lib/subscriptionWords';
import { AdminPage } from '@/shared/components/admin/AdminPage';
import { Banner, type BannerTone } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { XIcon } from '@/shared/components/ui/icons';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { LocalTime } from '@/shared/components/ui/local-time';
import { Pill } from '@/shared/components/ui/pill';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { useNowSeconds } from '@/shared/hooks/useNow';
import { BrowserApiError, useBrowserApi } from '@/shared/lib/browserApi';
import { subscriptionStateChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { PlanMonthFigures } from './PlanMonthFigures';

export interface SubscriptionsViewProps {
  readonly subscriptions: readonly Subscription[];
  // This month on the plans (tokens-and-cost-everywhere 6.5): the figures, or why they could not
  // be read. Absent: the month is not shown.
  readonly month?: { readonly figures: PlanFigures } | { readonly error: unknown };
}

interface Notice {
  readonly tone: BannerTone;
  readonly text: string;
}

const PURPOSE =
  'Your own plans on the harnesses that reach their vendor themselves. Headless steps run on them; each environment counts its own runs and keeps its own settings.';

const SUBHEAD = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';

// A 409 is the api saying why not (no login yet, no way to ask, every slot held), not a fault.
function failureNotice(error: unknown, prefix?: string): Notice {
  const why = errorMessage(error, 'the request failed');
  const tone: BannerTone =
    error instanceof BrowserApiError && error.status === 409 ? 'warning' : 'destructive';
  return { tone, text: prefix === undefined ? why : `${prefix}: ${why}` };
}

function NoticeBanner({
  notice,
  onDismiss,
}: {
  readonly notice: Notice;
  readonly onDismiss: () => void;
}) {
  return (
    <Banner
      tone={notice.tone}
      role={notice.tone === 'destructive' ? 'alert' : 'status'}
      className="flex items-center gap-2 rounded-md py-1.5 text-[13px]"
    >
      <span className="flex-1">{notice.text}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Dismiss"
        className="size-6 text-current"
        onClick={onDismiss}
      >
        <XIcon />
      </Button>
    </Banner>
  );
}

function StatusLine({
  subscription,
  nowMs,
}: {
  readonly subscription: Subscription;
  readonly nowMs: number | null;
}) {
  const status = subscriptionStatus(subscription, nowMs);
  const { state, cooldown } = status;
  const label = stateLabel(state);
  const timed = (state === 'exhausted' || state === 'cooling_down') && cooldown !== null;
  const why = statusWhy(status);
  return (
    <div className="flex flex-col items-start gap-1">
      <Pill className={subscriptionStateChip(state)} data-state={state}>
        {timed ? (
          <>
            {cooldown.model === null ? label : `${cooldown.model} ${label.toLowerCase()}`} until{' '}
            <LocalTime iso={cooldown.until} style="stamp" />
          </>
        ) : (
          label
        )}
      </Pill>
      {why === null ? null : <p className="text-xs text-muted-foreground">{why}</p>}
    </div>
  );
}

function WindowLine({
  usageWindow,
  stopAt,
  nowMs,
}: {
  readonly usageWindow: UsageWindowWire;
  readonly stopAt: number;
  readonly nowMs: number | null;
}) {
  const left = percentLeft(usageWindow);
  let resets: ReactNode = null;
  if (usageWindow.resetsAt !== null) {
    const passed = nowMs !== null && Date.parse(usageWindow.resetsAt) <= nowMs;
    resets = passed ? (
      ' · reset since this read'
    ) : (
      <>
        {' · resets '}
        <LocalTime iso={usageWindow.resetsAt} style="stamp" />
      </>
    );
  }
  return (
    <li>
      {windowLabel(usageWindow)}:{' '}
      <span className={cn('tabular-nums', left <= stopAt && 'font-medium text-warning')}>
        {left} % left
      </span>
      {resets}
    </li>
  );
}

function UsageBlock({
  subscription,
  nowMs,
}: {
  readonly subscription: Subscription;
  readonly nowMs: number | null;
}) {
  const { usage, minPercentLeft, displayName } = subscription;
  if (usage === null) {
    return <p className="text-[13px] text-muted-foreground">Usage not read yet.</p>;
  }
  return (
    <>
      {usage.windows.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No usage window was reported.</p>
      ) : (
        <ul className="flex flex-col gap-0.5 text-[13px]" aria-label={`Usage of ${displayName}`}>
          {usage.windows.map((usageWindow) => (
            <WindowLine
              key={`${usageWindow.name}:${usageWindow.model ?? ''}`}
              usageWindow={usageWindow}
              stopAt={minPercentLeft}
              nowMs={nowMs}
            />
          ))}
        </ul>
      )}
      {usage.overage === true ? (
        <p className="text-[13px] font-medium text-warning">Paid overage in use</p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        read <RelativeTime iso={usage.observedAt} /> · from{' '}
        <span className="font-mono">{usage.source}</span>
      </p>
    </>
  );
}

function SettingsForm({
  subscription,
  busy,
  onSave,
}: {
  readonly subscription: Subscription;
  readonly busy: boolean;
  readonly onSave: (body: UpdateSubscriptionBody) => void;
}) {
  const [draft, setDraft] = useState<SettingsDraft>(() => draftOf(subscription));
  const { harness, displayName } = subscription;
  const { body, problems } = checkSettings(subscription, draft);
  const changed = Object.keys(body).length > 0;
  const invalid =
    problems.maxConcurrent !== undefined ||
    problems.minPercentLeft !== undefined ||
    problems.maxAnalysis !== undefined ||
    problems.maxQuestions !== undefined ||
    problems.planPrice !== undefined;
  const typedMax = Number(draft.maxConcurrent);
  const warning = concurrencyWarning(
    subscription,
    Number.isInteger(typedMax) ? typedMax : subscription.maxConcurrent,
  );
  const ids = `subscription-${harness}`;

  return (
    <form
      className="flex flex-col gap-3"
      aria-label={`Settings of ${displayName}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !invalid) onSave(body);
      }}
    >
      <h3 className={SUBHEAD}>Settings</h3>
      <Field>
        <Checkbox
          id={`${ids}-enabled`}
          label="Enabled"
          checked={draft.enabled}
          disabled={busy}
          aria-describedby={`${ids}-enabled-hint`}
          onCheckedChange={(enabled) => {
            setDraft((was) => ({ ...was, enabled }));
          }}
        />
        <FieldHint id={`${ids}-enabled-hint`}>
          When off, a step skips it and tries its next link.
        </FieldHint>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <Label htmlFor={`${ids}-max`}>Max concurrent</Label>
          <Input
            id={`${ids}-max`}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_SUBSCRIPTION_CONCURRENT}
            step={1}
            value={draft.maxConcurrent}
            disabled={busy}
            aria-invalid={problems.maxConcurrent === undefined ? undefined : true}
            aria-describedby={`${ids}-max-hint`}
            onChange={(event) => {
              const maxConcurrent = event.target.value;
              setDraft((was) => ({ ...was, maxConcurrent }));
            }}
          />
          <FieldHint
            id={`${ids}-max-hint`}
            tone={problems.maxConcurrent === undefined ? 'muted' : 'error'}
          >
            {problems.maxConcurrent ?? 'Runs it takes at once in this environment.'}
          </FieldHint>
        </Field>
        <Field>
          <Label htmlFor={`${ids}-min`}>Stop at % left</Label>
          <Input
            id={`${ids}-min`}
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            step={1}
            value={draft.minPercentLeft}
            disabled={busy}
            aria-invalid={problems.minPercentLeft === undefined ? undefined : true}
            aria-describedby={`${ids}-min-hint`}
            onChange={(event) => {
              const minPercentLeft = event.target.value;
              setDraft((was) => ({ ...was, minPercentLeft }));
            }}
          />
          <FieldHint
            id={`${ids}-min-hint`}
            tone={problems.minPercentLeft === undefined ? 'muted' : 'error'}
          >
            {problems.minPercentLeft ?? 'At or below this, a step skips it, its last link too.'}
          </FieldHint>
        </Field>
        <Field>
          <Label htmlFor={`${ids}-analyses`}>Max analyses</Label>
          <Input
            id={`${ids}-analyses`}
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_SUBSCRIPTION_CONCURRENT}
            step={1}
            value={draft.maxAnalysis}
            disabled={busy}
            aria-invalid={problems.maxAnalysis === undefined ? undefined : true}
            aria-describedby={`${ids}-analyses-hint`}
            onChange={(event) => {
              const maxAnalysis = event.target.value;
              setDraft((was) => ({ ...was, maxAnalysis }));
            }}
          />
          <FieldHint
            id={`${ids}-analyses-hint`}
            tone={problems.maxAnalysis === undefined ? 'muted' : 'error'}
          >
            {problems.maxAnalysis ?? 'Run analyses it takes at once, besides its steps.'}
          </FieldHint>
        </Field>
        <Field>
          <Label htmlFor={`${ids}-questions`}>Max questions</Label>
          <Input
            id={`${ids}-questions`}
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_SUBSCRIPTION_CONCURRENT}
            step={1}
            value={draft.maxQuestions}
            disabled={busy}
            aria-invalid={problems.maxQuestions === undefined ? undefined : true}
            aria-describedby={`${ids}-questions-hint`}
            onChange={(event) => {
              const maxQuestions = event.target.value;
              setDraft((was) => ({ ...was, maxQuestions }));
            }}
          />
          <FieldHint
            id={`${ids}-questions-hint`}
            tone={problems.maxQuestions === undefined ? 'muted' : 'error'}
          >
            {problems.maxQuestions ?? 'Repository questions it can run at once.'}
          </FieldHint>
        </Field>
        <Field>
          <Label htmlFor={`${ids}-price`}>Monthly price (USD)</Label>
          <Input
            id={`${ids}-price`}
            type="text"
            inputMode="decimal"
            placeholder="none"
            value={draft.planPrice}
            disabled={busy}
            aria-invalid={problems.planPrice === undefined ? undefined : true}
            aria-describedby={`${ids}-price-hint`}
            onChange={(event) => {
              const planPrice = event.target.value;
              setDraft((was) => ({ ...was, planPrice }));
            }}
          />
          <FieldHint
            id={`${ids}-price-hint`}
            tone={problems.planPrice === undefined ? 'muted' : 'error'}
          >
            {problems.planPrice ??
              'What the plan costs a month; its value this month divides by it.'}
          </FieldHint>
        </Field>
      </div>
      {warning === null ? null : (
        <Banner tone="warning" className="text-xs">
          {warning}
        </Banner>
      )}
      <div>
        <Button
          type="submit"
          size="sm"
          disabled={!changed || invalid || busy}
          aria-label={`Save ${displayName} settings`}
        >
          Save
        </Button>
      </div>
    </form>
  );
}

function Leases({ subscription }: { readonly subscription: Subscription }) {
  const { leases, maxConcurrent, maxAnalysis, maxQuestions, displayName } = subscription;
  const slots = slotLeases(leases).length;
  const questions = leases.filter((lease) => lease.kind === 'question').length;
  const analyses = leases.filter((lease) => lease.kind === 'analysis').length;
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className={SUBHEAD}>
        Slots{' '}
        <span className="font-normal normal-case tracking-normal">
          · {slots} of {maxConcurrent} in use
        </span>{' '}
        {analyses > 0 ? (
          <span className="font-normal normal-case tracking-normal">
            · {analyses} of {maxAnalysis} run analyses
          </span>
        ) : null}
        {questions > 0 ? (
          <span className="font-normal normal-case tracking-normal">
            · {questions} of {maxQuestions} repository questions
          </span>
        ) : null}
      </h3>
      {leases.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No run holds a slot.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table
            className="w-full min-w-[36rem] text-[13px]"
            aria-label={`Slots held on ${displayName}`}
          >
            <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  Kind
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Holder
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Acquired
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Expires
                </th>
              </tr>
            </thead>
            <tbody>
              {leases.map((lease) => (
                <tr key={lease.id} className="border-t align-middle">
                  <td className="px-3 py-2">{leaseKindWords(lease.kind)}</td>
                  <td className="px-3 py-2">
                    <span className="font-mono text-xs break-all">{lease.holder}</span>
                  </td>
                  <td className="px-3 py-2">
                    <RelativeTime iso={lease.acquiredAt} />
                  </td>
                  <td className="px-3 py-2 tabular-nums">
                    <LocalTime iso={lease.expiresAt} style="stamp" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SubscriptionCard({
  subscription,
  nowMs,
}: {
  readonly subscription: Subscription;
  readonly nowMs: number | null;
}) {
  const api = useBrowserApi();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const { harness, displayName } = subscription;
  const headingId = `subscription-${harness}-name`;
  const { cooldown } = subscriptionStatus(subscription, nowMs);

  const act = async (
    call: () => Promise<Subscription>,
    done: string,
    failed?: string,
  ): Promise<void> => {
    setBusy(true);
    setNotice(null);
    try {
      await call();
      setBusy(false);
      setNotice({ tone: 'success', text: done });
      startTransition(() => {
        router.refresh();
      });
    } catch (error) {
      setBusy(false);
      setNotice(failureNotice(error, failed));
    }
  };

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-lg border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2 id={headingId} className="text-[15px] font-semibold">
            {displayName}
          </h2>
          <StatusLine subscription={subscription} nowMs={nowMs} />
        </div>
        <div className="flex flex-wrap gap-2">
          {cooldown === null ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              aria-label={`Clear cooldown on ${displayName}`}
              onClick={() => {
                void act(() => clearCooldown(api, harness), 'Cooldown cleared.');
              }}
            >
              Clear cooldown
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            aria-label={`Refresh usage of ${displayName}`}
            onClick={() => {
              void act(() => refreshUsage(api, harness), 'Usage read.');
            }}
          >
            Refresh usage
          </Button>
        </div>
      </div>

      {notice === null ? null : (
        <NoticeBanner
          notice={notice}
          onDismiss={() => {
            setNotice(null);
          }}
        />
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <h3 className={SUBHEAD}>Usage</h3>
          <UsageBlock subscription={subscription} nowMs={nowMs} />
        </div>
        <SettingsForm
          // A fresh draft once the page is read again with what was saved.
          key={`${String(subscription.enabled)}:${String(subscription.maxConcurrent)}:${String(subscription.minPercentLeft)}:${String(subscription.maxAnalysis)}:${String(subscription.maxQuestions)}:${String(subscription.planPriceUsdMonthly)}`}
          subscription={subscription}
          busy={busy}
          onSave={(body) => {
            void act(() => changeSubscription(api, harness, body), 'Saved.', 'Not saved');
          }}
        />
      </div>

      <Leases subscription={subscription} />
    </section>
  );
}

export function SubscriptionsView({ subscriptions, month }: SubscriptionsViewProps) {
  // A cooldown whose time has passed reads as over; checked every 15 s.
  const nowSeconds = useNowSeconds(true, 15);
  const nowMs = nowSeconds === null ? null : nowSeconds * 1000;
  return (
    <AdminPage title="Subscriptions" purpose={PURPOSE}>
      <div className="flex flex-col gap-6">
        {month === undefined ? null : (
          <PlanMonthFigures
            figures={'figures' in month ? month.figures : null}
            error={'error' in month ? month.error : undefined}
            subscriptions={subscriptions}
          />
        )}
        {subscriptions.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            No subscription in this environment. The seed makes one per subscription harness.
          </p>
        ) : (
          subscriptions.map((subscription) => (
            <SubscriptionCard
              key={subscription.harness}
              subscription={subscription}
              nowMs={nowMs}
            />
          ))
        )}
      </div>
    </AdminPage>
  );
}
