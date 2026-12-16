'use client';

// The Providers page (_plans/llm-provider-design/design.md, D2, D3, D5, D6, D15): where a
// routed harness's models are served from. Each provider with its kind, its URL on this box, the
// wire its models speak, whether it takes a key and whether this box holds it; under it, its
// model entries — label, served name (and its wire when not the provider's), family, window,
// the levels it takes, how many agents run each. Add and edit a provider or a model, disable
// and enable either (never delete), and read a provider's history.
//
// The list is the server's; after each change the page is read again.

import type { ModelEntry, ModelRatesResponse, Provider, ProviderKindInfo } from '@rogo/api-schemas';
import { countOf, errorMessage } from '@rogo/api-schemas/primitives';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { hasSettings } from '@/models/lib/modelSettings';
import { changeModelEntry, changeProvider, type EntrySaved } from '@/models/lib/providersClient';
import {
  catalogueUnreadWords,
  kindName,
  levelsWords,
  presetWords,
  presetWrittenWords,
  windowWords,
  wireWords,
} from '@/models/lib/providerWords';
import { AdminPage } from '@/shared/components/admin/AdminPage';
import { Banner, type BannerTone } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { ConfirmDialog } from '@/shared/components/ui/confirm-dialog';
import { PlusIcon, XIcon } from '@/shared/components/ui/icons';
import { Pill } from '@/shared/components/ui/pill';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';
import { ModelEntryDialog } from './ModelEntryDialog';
import { ModelRatesSection } from './ModelRatesSection';
import { ProviderDialog } from './ProviderDialog';
import { ProviderHistoryDialog } from './ProviderHistoryDialog';

export interface ProvidersViewProps {
  readonly providers: readonly Provider[];
  /** Every kind the api knows: its name, default wire and account fields (never restated here). */
  readonly kinds: readonly ProviderKindInfo[];
  /** Every model's API-equivalent rates (CR-14), listed below the providers. */
  readonly modelRates: ModelRatesResponse;
}

interface Notice {
  readonly tone: BannerTone;
  readonly text: string;
}

type Opened =
  | { readonly kind: 'provider'; readonly provider?: Provider | undefined }
  | { readonly kind: 'entry'; readonly provider: Provider; readonly entry?: ModelEntry | undefined }
  | { readonly kind: 'history'; readonly provider: Provider };

interface OpenState {
  // A new key for every opening: a fresh draft each time.
  readonly key: number;
  readonly open: boolean;
  readonly what: Opened;
}

type ToDisable =
  | { readonly kind: 'provider'; readonly provider: Provider }
  | { readonly kind: 'entry'; readonly provider: Provider; readonly entry: ModelEntry };

const PURPOSE =
  'Where a routed harness’s models are served from: each provider’s URL on this box, whether it takes a key, and the models an agent can run on it.';

// D2: accepted while only the operator signs in.
const EXPOSURE =
  'Any signed-in user can change a provider’s URL; the next run then sends that provider’s key and the repository to the new host. Every change is recorded in its history.';

const DISABLED_PILL = 'bg-muted text-muted-foreground';

function Muted({ children }: { readonly children: string }) {
  return <span className="text-muted-foreground">{children}</span>;
}

function KeyLine({ provider }: { readonly provider: Provider }) {
  if (!provider.keyed) return <Muted>not needed</Muted>;
  return (
    <span className={cn(!provider.keySet && 'text-warning')}>
      <code className="font-mono text-xs">{provider.keyEnv}</code>
      {provider.keySet ? ' set' : ' missing on this box'}
    </span>
  );
}

function EntriesTable({
  provider,
  onEdit,
  onToggle,
}: {
  readonly provider: Provider;
  readonly onEdit: (entry: ModelEntry) => void;
  readonly onToggle: (entry: ModelEntry) => void;
}) {
  if (provider.entries.length === 0) {
    return (
      <p className="text-[13px] text-muted-foreground">
        No model on {provider.id} yet. Add one with Add model.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full min-w-[44rem] text-[13px]" aria-label={`Models on ${provider.id}`}>
        <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">
              Label
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Served name
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Family
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Window
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Levels
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Used by
            </th>
            <th scope="col" className="px-3 py-2">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {provider.entries.map((entry) => (
            <tr
              key={entry.id}
              className={cn('border-t align-middle', entry.disabled && 'text-muted-foreground')}
            >
              <td className="px-3 py-2">
                <span className="inline-flex items-center gap-2 font-medium">
                  {entry.label}
                  {entry.disabled ? <Pill className={DISABLED_PILL}>disabled</Pill> : null}
                </span>
                {hasSettings(entry.settings) ? (
                  <div className="text-xs text-muted-foreground">has its own settings</div>
                ) : null}
              </td>
              <td className="px-3 py-2">
                <span className="font-mono text-xs break-all">{entry.servedName}</span>
                {entry.preset === null ? null : (
                  <div
                    className="text-xs text-muted-foreground"
                    title={entry.preset.models.join(' → ')}
                  >
                    {presetWords(entry.preset)}
                  </div>
                )}
                {entry.wire !== null && entry.wire !== provider.wire ? (
                  <div className="text-xs text-muted-foreground">
                    speaks {wireWords(entry.wire)}
                  </div>
                ) : null}
              </td>
              <td className="px-3 py-2">{entry.family ?? <Muted>—</Muted>}</td>
              <td className="px-3 py-2 tabular-nums">
                {entry.contextWindow === null ? <Muted>—</Muted> : windowWords(entry.contextWindow)}
              </td>
              <td className="px-3 py-2">
                {entry.levels.length === 0 ? (
                  <span className="text-muted-foreground" title="None stated: every rung passes">
                    any
                  </span>
                ) : (
                  levelsWords(entry.levels)
                )}
              </td>
              <td className="px-3 py-2 tabular-nums">{countOf(entry.agentCount, 'agent')}</td>
              <td className="px-3 py-1 text-right whitespace-nowrap">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Edit ${entry.label}`}
                  onClick={() => {
                    onEdit(entry);
                  }}
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`${entry.disabled ? 'Enable' : 'Disable'} ${entry.label}`}
                  onClick={() => {
                    onToggle(entry);
                  }}
                >
                  {entry.disabled ? 'Enable' : 'Disable…'}
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProviderSection({
  provider,
  kinds,
  onOpen,
  onToggle,
  onToggleEntry,
}: {
  readonly provider: Provider;
  readonly kinds: readonly ProviderKindInfo[];
  readonly onOpen: (what: Opened) => void;
  readonly onToggle: () => void;
  readonly onToggleEntry: (entry: ModelEntry) => void;
}) {
  const headingId = `provider-${provider.id}`;
  return (
    <section
      aria-labelledby={headingId}
      data-disabled={provider.disabled ? 'true' : 'false'}
      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold">
            <span id={headingId} className="font-mono">
              {provider.id}
            </span>
            <span className="text-xs font-normal text-muted-foreground">
              {kindName(kinds, provider.kind)}
            </span>
            {provider.disabled ? <Pill className={DISABLED_PILL}>disabled</Pill> : null}
          </h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[13px]">
            <dt className="text-muted-foreground">URL</dt>
            <dd className="min-w-0 break-all">
              {provider.baseUrl === null ? (
                <span className="text-warning">no URL on this box</span>
              ) : (
                <code className="font-mono text-xs">{provider.baseUrl}</code>
              )}
            </dd>
            <dt className="text-muted-foreground">Wire</dt>
            <dd>{wireWords(provider.wire)}</dd>
            {provider.account.workspace === undefined ? null : (
              <>
                <dt className="text-muted-foreground">Workspace</dt>
                <dd className="font-mono text-xs break-all">{provider.account.workspace}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Key</dt>
            <dd>
              <KeyLine provider={provider} />
            </dd>
            {hasSettings(provider.settings) ? (
              <>
                <dt className="text-muted-foreground">Settings</dt>
                <dd className="font-mono text-xs break-all">{JSON.stringify(provider.settings)}</dd>
              </>
            ) : null}
          </dl>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Add a model to ${provider.id}`}
            onClick={() => {
              onOpen({ kind: 'entry', provider });
            }}
          >
            <PlusIcon className="size-3.25" />
            Add model
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Edit ${provider.id}`}
            onClick={() => {
              onOpen({ kind: 'provider', provider });
            }}
          >
            Edit
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`History of ${provider.id}`}
            onClick={() => {
              onOpen({ kind: 'history', provider });
            }}
          >
            History
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`${provider.disabled ? 'Enable' : 'Disable'} ${provider.id}`}
            onClick={onToggle}
          >
            {provider.disabled ? 'Enable' : 'Disable…'}
          </Button>
        </div>
      </div>
      <EntriesTable
        provider={provider}
        onEdit={(entry) => {
          onOpen({ kind: 'entry', provider, entry });
        }}
        onToggle={onToggleEntry}
      />
    </section>
  );
}

function confirmWords(target: ToDisable): { title: string; body: string } {
  if (target.kind === 'entry') {
    const { entry } = target;
    return {
      title: `Disable ${entry.label}?`,
      body: `${countOf(entry.agentCount, 'agent')} on it show as disabled, and a step assigned to one fails at once, naming it. Nothing is deleted; enable it again any time.`,
    };
  }
  const { provider } = target;
  const agents = provider.entries.reduce((sum, entry) => sum + entry.agentCount, 0);
  return {
    title: `Disable ${provider.id}?`,
    body: `${countOf(agents, 'agent')} on its models show as disabled, and a step assigned to one fails at once, naming it. Nothing is deleted; enable it again any time.`,
  };
}

export function ProvidersView({ providers, kinds, modelRates }: ProvidersViewProps) {
  const api = useBrowserApi();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [opened, setOpened] = useState<OpenState | null>(null);
  const [confirm, setConfirm] = useState<{ open: boolean; target: ToDisable } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = (): void => {
    startTransition(() => {
      router.refresh();
    });
  };

  const open = (what: Opened): void => {
    setNotice(null);
    setOpened((was) => ({ key: (was?.key ?? 0) + 1, open: true, what }));
  };

  const close = (): void => {
    setOpened((was) => (was === null ? null : { ...was, open: false }));
  };

  const providerSaved = (provider: Provider, added: boolean): void => {
    close();
    if (added && provider.keyed && !provider.keySet) {
      setNotice({
        tone: 'warning',
        text: `${provider.id} added. Its key, ${provider.keyEnv}, is not set on this box: add it to the env file and restart the api and the worker.`,
      });
    } else {
      setNotice({ tone: 'success', text: added ? `${provider.id} added.` : 'Saved.' });
    }
    refresh();
  };

  // A preset's save says what it did on the provider, when the api said (D8); a save that could
  // not read the provider's list of what the model takes says so (plan 5b.3).
  const entrySaved = (saved: EntrySaved, added: boolean): void => {
    close();
    const { entry } = saved;
    const done = added ? `${entry.label} added to ${entry.providerId}.` : 'Saved.';
    const preset = entry.preset === null ? null : presetWrittenWords(saved.presetWritten);
    const unread = catalogueUnreadWords(entry.providerId, saved.catalogueUnread);
    setNotice({
      tone: unread === null ? 'success' : 'warning',
      text: [done, preset, unread].filter((words) => words !== null).join(' '),
    });
    refresh();
  };

  const setDisabled = async (target: ToDisable, disabled: boolean): Promise<void> => {
    const name = target.kind === 'entry' ? target.entry.label : target.provider.id;
    setBusy(true);
    try {
      await (target.kind === 'entry'
        ? changeModelEntry(api, target.entry.id, { disabled })
        : changeProvider(api, target.provider.id, { disabled }));
      setBusy(false);
      setNotice({
        tone: 'success',
        text: disabled ? `${name} disabled.` : `${name} is enabled again.`,
      });
      refresh();
    } catch (error) {
      setBusy(false);
      const why = errorMessage(error, 'the request failed');
      setNotice({
        tone: 'destructive',
        text: `${name} was not ${disabled ? 'disabled' : 'enabled'}: ${why}. Try again.`,
      });
    }
  };

  const toggle = (target: ToDisable): void => {
    setNotice(null);
    const disabled = target.kind === 'entry' ? target.entry.disabled : target.provider.disabled;
    if (disabled) void setDisabled(target, false);
    else setConfirm({ open: true, target });
  };

  const closeConfirm = (): void => {
    setConfirm((was) => (was === null ? null : { ...was, open: false }));
  };

  const what = opened?.what;
  const asked = confirm === null ? null : confirmWords(confirm.target);

  return (
    <AdminPage
      title="Providers"
      purpose={PURPOSE}
      action={
        <Button
          type="button"
          size="sm"
          onClick={() => {
            open({ kind: 'provider' });
          }}
        >
          <PlusIcon className="size-3.25" />
          Add provider
        </Button>
      }
    >
      <div className="flex flex-col gap-6">
        <p className="max-w-[72ch] text-xs text-muted-foreground">{EXPOSURE}</p>

        {notice === null ? null : (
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
              onClick={() => {
                setNotice(null);
              }}
            >
              <XIcon />
            </Button>
          </Banner>
        )}

        {providers.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            No provider yet. Add one with its URL on this box; a keyed one needs its key in the env
            file first.
          </p>
        ) : (
          providers.map((provider) => (
            <ProviderSection
              key={provider.id}
              provider={provider}
              kinds={kinds}
              onOpen={open}
              onToggle={() => {
                toggle({ kind: 'provider', provider });
              }}
              onToggleEntry={(entry) => {
                toggle({ kind: 'entry', provider, entry });
              }}
            />
          ))
        )}

        <ModelRatesSection modelRates={modelRates} />
      </div>

      {opened !== null && what?.kind === 'provider' ? (
        <ProviderDialog
          key={opened.key}
          open={opened.open}
          provider={what.provider}
          kinds={kinds}
          providers={providers}
          onClose={close}
          onSaved={providerSaved}
        />
      ) : null}
      {opened !== null && what?.kind === 'entry' ? (
        <ModelEntryDialog
          key={opened.key}
          open={opened.open}
          provider={what.provider}
          kind={kinds.find((info) => info.kind === what.provider.kind)}
          entry={what.entry}
          onClose={close}
          onSaved={entrySaved}
        />
      ) : null}
      {opened !== null && what?.kind === 'history' ? (
        <ProviderHistoryDialog
          key={opened.key}
          open={opened.open}
          provider={what.provider}
          onClose={close}
        />
      ) : null}
      {confirm === null || asked === null ? null : (
        <ConfirmDialog
          open={confirm.open}
          onClose={closeConfirm}
          title={asked.title}
          actions={[
            { label: 'Cancel', variant: 'outline', onClick: closeConfirm, autoFocus: true },
            {
              label: 'Disable',
              variant: 'destructive',
              disabled: busy,
              onClick: () => {
                closeConfirm();
                void setDisabled(confirm.target, true);
              },
            },
          ]}
        >
          <p className="text-muted-foreground">{asked.body}</p>
        </ConfirmDialog>
      )}
    </AdminPage>
  );
}
