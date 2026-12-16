'use client';

// The Systems page (_plans/initiatives-and-epics/detailed-design-stage4.md, 11 "The page"):
// the machines that file work items for one customer, each with its Auth0 client id, its
// customer, whether it is active and how many work items it filed; Rogo's own, the Dispatcher,
// listed as a built-in row that files nothing and is not edited. Add, edit, deactivate (after
// asking) and activate again; a system is never deleted, so what it filed keeps its name. Under
// the list: what to set up in Auth0.
//
// The list is the server's; after each change the page is read again.

import type { BotHookWire, System, TenantClient } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { SystemHooks } from '@/organization/components/systems/SystemHooks';
import { changeSystem } from '@/organization/lib/systemsClient';
import { AdminPage } from '@/shared/components/admin/AdminPage';
import { Banner, type BannerTone } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { ConfirmDialog } from '@/shared/components/ui/confirm-dialog';
import { MoreIcon, PlusIcon, XIcon } from '@/shared/components/ui/icons';
import { Menu, type MenuEntry } from '@/shared/components/ui/menu';
import { Popover } from '@/shared/components/ui/popover';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';
import { SystemIcon } from '@/work-tracking/components/work-items/SystemMark';
import { ALL_STATUSES } from '@/work-tracking/features/work-items/pageData';

import { SystemDialog, type SystemSaved } from './SystemDialog';

export interface SystemsViewProps {
  readonly systems: readonly System[];
  /** Every client with its customers: the customer column's names and the form's choices. */
  readonly clients: readonly TenantClient[];
  /** How many work items each system filed, by its id; one missing could not be counted. */
  readonly filed: Readonly<Record<string, number>>;
  /** The customer in the header: a new system's, and the one whose work items a count opens. */
  readonly customerId: string | null;
  /** Each registered system's hooks, by its id; null where they could not be read. */
  readonly hooks?: Readonly<Record<string, readonly BotHookWire[] | null>>;
}

interface Notice {
  readonly tone: BannerTone;
  readonly text: string;
}

const PURPOSE =
  'Machines that file work items for one customer: a postmortem tool, an alert. A system reaches only what a system may call, for its own customer, and nothing live. Work items it files carry its name.';

/** The Work Items list of what a system filed, every status. */
export function filedHref(systemId: string): string {
  const params = new URLSearchParams({ by: systemId, status: ALL_STATUSES.join(',') });
  return `/work-items?${params.toString()}`;
}

// Rogo's own last, under the systems a person registered (the api lists it first).
function ordered(systems: readonly System[]): System[] {
  return [...systems.filter((s) => !s.builtIn), ...systems.filter((s) => s.builtIn)];
}

function Muted({ children }: { readonly children: string }) {
  return <span className="text-muted-foreground">{children}</span>;
}

// Rogo's built-in one files for every customer; an operations System for none (it reads Rogo-wide
// facts only, and proposes work items into the customer it names); a registered system for its
// one, named.
function CustomerCell({
  system,
  name,
  proposalsTo,
}: {
  readonly system: System;
  readonly name: string | null;
  // An operations System's proposals customer, named.
  readonly proposalsTo: string | null;
}) {
  if (system.builtIn) return <Muted>every customer</Muted>;
  if (system.customerId === null) {
    return (
      <span className="flex flex-col">
        <Muted>Rogo operations</Muted>
        {(system.proposesForCustomerId ?? null) === null ? null : (
          <span className="text-xs text-muted-foreground">
            {`Proposals go to ${proposalsTo ?? 'a customer no longer in Org'}`}
          </span>
        )}
      </span>
    );
  }
  return name === null ? <Muted>a customer no longer in Org</Muted> : <span>{name}</span>;
}

function ActiveCell({ system }: { readonly system: System }) {
  let word = 'Inactive';
  if (system.builtIn) word = 'Built in';
  else if (system.active) word = 'Active';
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span
        aria-hidden="true"
        className={cn(
          'size-1.75 shrink-0 rounded-full',
          system.active ? 'bg-success' : 'bg-muted-foreground/55',
        )}
      />
      {word}
    </span>
  );
}

function FiledCell({
  system,
  count,
  here,
  customerName,
}: {
  readonly system: System;
  readonly count: number | undefined;
  /** Whether its customer is the one in the header, whose list a link opens. */
  readonly here: boolean;
  readonly customerName: string | null;
}) {
  if (system.builtIn || count === undefined) return <Muted>—</Muted>;
  if (count === 0 || !here) {
    const elsewhere =
      count > 0 && customerName !== null
        ? `Pick ${customerName} in the header to list them.`
        : undefined;
    return <span title={elsewhere}>{String(count)}</span>;
  }
  return (
    <Link
      href={filedHref(system.id)}
      aria-label={`${String(count)} work ${count === 1 ? 'item' : 'items'} filed by ${system.name}`}
      className="rounded-sm underline decoration-foreground/35 underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      {String(count)}
    </Link>
  );
}

function RowMenu({
  system,
  onEdit,
  onToggle,
}: {
  readonly system: System;
  readonly onEdit: () => void;
  readonly onToggle: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const items: readonly MenuEntry[] = [
    { id: 'edit', label: 'Edit' },
    { kind: 'separator', id: 'sep' },
    system.active
      ? { id: 'toggle', label: 'Deactivate…', danger: true }
      : { id: 'toggle', label: 'Activate' },
  ];
  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Actions for ${system.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className="size-7 text-muted-foreground hover:text-foreground"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        <MoreIcon className="size-3.75" />
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={triggerRef} align="end" width={200}>
        <Menu
          aria-label={`Actions for ${system.name}`}
          items={items}
          onSelect={(id) => {
            setOpen(false);
            if (id === 'edit') onEdit();
            else onToggle();
          }}
        />
      </Popover>
    </>
  );
}

function SetUpInAuth0() {
  return (
    <section
      aria-labelledby="systems-auth0"
      className="flex max-w-[62rem] flex-col gap-2 rounded-lg border bg-card p-4"
    >
      <h2 id="systems-auth0" className="text-[15px] font-semibold">
        What to set up in Auth0
      </h2>
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[13px] leading-5 marker:text-muted-foreground">
        <li>
          Create an application of the type <span className="font-medium">Machine to Machine</span>,
          one per system.
        </li>
        <li>
          Authorise it for the Rogo API, with the audience the api is configured with (
          <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">AUTH0_AUDIENCE</code>
          ). It needs no scopes: Rogo decides what a system may call.
        </li>
        <li>
          Copy its <span className="font-medium">Client ID</span> into Add system here, with the one
          customer it files for.
        </li>
        <li>
          The system asks Auth0 for a token with its client credentials, then calls{' '}
          <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">
            POST /api/work-items
          </code>{' '}
          with its{' '}
          <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">customerId</code>. The
          token’s subject reads{' '}
          <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">
            &lt;client id&gt;@clients
          </code>
          .
        </li>
      </ol>
      <p className="max-w-[72ch] text-xs leading-[1.1rem] text-muted-foreground">
        A system may file a Request, a Bug or Tech debt, list and read its customer’s work items,
        read the choices a form needs and the functional areas of its customer, and read and act on
        its customer’s runs through the bots’ toolset. Everything else refuses it, and so does every
        socket.
      </p>
    </section>
  );
}

interface FormState {
  // A new key for every opening: a fresh draft each time.
  readonly key: number;
  readonly open: boolean;
  readonly system?: System | undefined;
}

interface ConfirmState {
  readonly open: boolean;
  readonly system: System;
}

export function SystemsView({ systems, clients, filed, customerId, hooks = {} }: SystemsViewProps) {
  const api = useBrowserApi();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [form, setForm] = useState<FormState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  const customerNames = new Map(
    clients.flatMap((client) =>
      client.customers.map((customer): [string, string] => [customer.id, customer.name]),
    ),
  );
  const rows = ordered(systems);
  const registered = rows.filter((system) => !system.builtIn);
  // Every registered System has hooks: a customer's for its own customer's events, the operations
  // System for every customer's (_plans/change-request-agent-interface.md, 5.6).
  const hooked = registered;
  const operationsHooked = hooked.some((system) => system.customerId === null);

  const refresh = (): void => {
    startTransition(() => {
      router.refresh();
    });
  };

  const openForm = (system?: System): void => {
    setNotice(null);
    setForm((was) => ({ key: (was?.key ?? 0) + 1, open: true, system }));
  };

  const closeForm = (): void => {
    setForm((was) => (was === null ? null : { ...was, open: false }));
  };

  const saved = (result: SystemSaved): void => {
    closeForm();
    const { system } = result;
    let notice: Notice = { tone: 'success', text: 'Saved.' };
    if (result.kind === 'added' && result.stillActive !== undefined) {
      notice = {
        tone: 'destructive',
        text: `${system.name} added, but it is still active: ${result.stillActive}. Deactivate it from its actions.`,
      };
    } else if (result.kind === 'added') {
      notice = {
        tone: 'success',
        text: system.active
          ? `${system.name} added. Its tokens are accepted from now on.`
          : `${system.name} added, inactive: its tokens are refused until you activate it.`,
      };
    }
    setNotice(notice);
    refresh();
  };

  const setActive = async (system: System, active: boolean): Promise<void> => {
    setBusy(true);
    try {
      await changeSystem(api, system.id, { active });
      setBusy(false);
      setNotice({
        tone: 'success',
        text: active
          ? `${system.name} is active again.`
          : `${system.name} deactivated. Its tokens are refused; what it filed stays.`,
      });
      refresh();
    } catch (error) {
      setBusy(false);
      const why = errorMessage(error, 'the request failed');
      setNotice({
        tone: 'destructive',
        text: `${system.name} was not ${active ? 'activated' : 'deactivated'}: ${why}. Try again.`,
      });
    }
  };

  const toggle = (system: System): void => {
    setNotice(null);
    if (system.active) setConfirm({ open: true, system });
    else void setActive(system, true);
  };

  const closeConfirm = (): void => {
    setConfirm((was) => (was === null ? null : { ...was, open: false }));
  };

  return (
    <AdminPage
      title="Systems"
      purpose={PURPOSE}
      action={
        <Button
          type="button"
          size="sm"
          onClick={() => {
            openForm();
          }}
        >
          <PlusIcon className="size-3.25" />
          Add system
        </Button>
      }
    >
      <div className="flex flex-col gap-6">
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

        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[44rem] text-[13px]">
            <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  Name
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Auth0 client id
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Customer
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Active
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Work items filed
                </th>
                <th scope="col" className="px-3 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((system) => {
                const customerName =
                  system.customerId === null
                    ? null
                    : (customerNames.get(system.customerId) ?? null);
                return (
                  <tr
                    key={system.id}
                    data-active={system.active ? 'true' : 'false'}
                    className={cn(
                      'border-t align-middle',
                      !system.active && 'text-muted-foreground',
                    )}
                  >
                    <td className="px-3 py-2">
                      <span className="inline-flex items-center gap-2 font-medium">
                        <SystemIcon className="text-muted-foreground" />
                        {system.name}
                      </span>
                      {system.builtIn ? (
                        <div className="text-xs text-muted-foreground">
                          Rogo’s own; files nothing
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      {system.auth0ClientId === null ? (
                        <Muted>none</Muted>
                      ) : (
                        <span className="font-mono text-xs break-all text-muted-foreground">
                          {system.auth0ClientId}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <CustomerCell
                        system={system}
                        name={customerName}
                        proposalsTo={customerNames.get(system.proposesForCustomerId ?? '') ?? null}
                      />
                    </td>
                    <td className="px-3 py-2">
                      <ActiveCell system={system} />
                    </td>
                    <td className="px-3 py-2 tabular-nums">
                      <FiledCell
                        system={system}
                        count={filed[system.id]}
                        here={system.customerId !== null && system.customerId === customerId}
                        customerName={customerName}
                      />
                    </td>
                    <td className="px-3 py-1 text-right">
                      {system.builtIn ? null : (
                        <RowMenu
                          system={system}
                          onEdit={() => {
                            openForm(system);
                          }}
                          onToggle={() => {
                            toggle(system);
                          }}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
              {registered.length === 0 ? (
                <tr className="border-t">
                  <td colSpan={6} className="px-3 py-3 text-muted-foreground">
                    No system files work items yet. Set one up in Auth0 as below, then add it here
                    with its client id.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        {hooked.length === 0 ? null : (
          <section aria-labelledby="systems-hooks" className="flex max-w-[62rem] flex-col gap-3">
            <div className="flex flex-col gap-1">
              <h2 id="systems-hooks" className="text-[15px] font-semibold">
                Hooks
              </h2>
              <p className="max-w-[72ch] text-xs leading-[1.1rem] text-muted-foreground">
                Where a system’s bot hears that a run was recorded, an audit written, a
                retrospective finished or a question answered — for its own customer only. Each
                delivery is signed with the hook’s secret and carries ids and links, never the
                record; the bot reads the rest through its tools.
              </p>
              {operationsHooked ? (
                <p className="max-w-[72ch] text-xs leading-[1.1rem] text-muted-foreground">
                  The operations System is the exception: it receives every customer’s events of its
                  types, a change request’s signals among them.
                </p>
              ) : null}
            </div>
            {hooked.map((system) => (
              <SystemHooks
                key={system.id}
                system={system}
                hooks={hooks[system.id] ?? null}
                onChanged={refresh}
              />
            ))}
          </section>
        )}

        <SetUpInAuth0 />
      </div>

      {form === null ? null : (
        <SystemDialog
          key={form.key}
          open={form.open}
          system={form.system}
          systems={systems}
          clients={clients}
          customerId={customerId}
          onClose={closeForm}
          onSaved={saved}
        />
      )}
      {confirm === null ? null : (
        <ConfirmDialog
          open={confirm.open}
          onClose={closeConfirm}
          title={`Deactivate ${confirm.system.name}?`}
          actions={[
            { label: 'Cancel', variant: 'outline', onClick: closeConfirm, autoFocus: true },
            {
              label: 'Deactivate',
              variant: 'destructive',
              disabled: busy,
              onClick: () => {
                closeConfirm();
                void setActive(confirm.system, false);
              },
            },
          ]}
        >
          <p className="text-muted-foreground">
            Its tokens are refused from now on. The work items it filed stay, marked with its name.
          </p>
        </ConfirmDialog>
      )}
    </AdminPage>
  );
}
