'use client';

// The one rendering of what can be done with a thing that waits (_docs/features/next-actions.md,
// _plans/next-actions.md 2.1): a subject's offers, in offer order — keep-first, so the primary
// offer leads and anything that drops work comes last. A command is a button sent through
// `onAct`; a navigation offer is a link (an external one opens the person's editor). An offer that
// drops work says so under it, with its preview; one that asks to be confirmed asks first; one
// that needs input opens the form registered for its kind; a refusal is shown where the button was
// pressed.
//
// The forms are registered by kind (`OfferFormsProvider`), never imported here: a page that shows
// an offer needing input supplies its form, so this component never learns a domain.

import type { ActionOffer, ActResult, CommandOffer, NavigateOffer } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import { Button } from '@/shared/components/ui/button';
import { ConfirmDialog } from '@/shared/components/ui/confirm-dialog';
import { cn } from '@/shared/lib/utils';

// A form for one kind's input: it starts from the offer's `args.initial` and submits the args.
// Registered as a render function (`(props) => <OverrideReasonForm {...props} />`), so the form is
// a component of the page that registers it.
export interface OfferFormProps {
  readonly offer: CommandOffer;
  readonly pending: boolean;
  readonly onSubmit: (args: Record<string, unknown>) => void;
  readonly onCancel: () => void;
}
export type OfferForm = (props: OfferFormProps) => ReactNode;
export type OfferForms = Readonly<Record<string, OfferForm>>;

const OfferFormsContext = createContext<OfferForms>({});

export function OfferFormsProvider({
  forms,
  children,
}: {
  readonly forms: OfferForms;
  readonly children: ReactNode;
}) {
  const outer = useContext(OfferFormsContext);
  return (
    <OfferFormsContext.Provider value={{ ...outer, ...forms }}>
      {children}
    </OfferFormsContext.Provider>
  );
}

function formOf(forms: OfferForms, name: string): OfferForm | undefined {
  return new Map(Object.entries(forms)).get(name);
}

export function OfferedActions({
  offers,
  onAct,
  onDone,
  asked = null,
  className,
}: {
  readonly offers: readonly ActionOffer[];
  // Sends one command with its input; answers what the api answered.
  readonly onAct: (offer: CommandOffer, args?: Record<string, unknown>) => Promise<ActResult>;
  // After a command was done: the page reads its subject again.
  readonly onDone?: (offer: CommandOffer, result: Extract<ActResult, { status: 'done' }>) => void;
  // The kind the page was opened on (`?act=override`): its form opens, or — one that sends at once
  // — it is marked and focused, never sent.
  readonly asked?: string | null;
  readonly className?: string;
}) {
  const forms = useContext(OfferFormsContext);
  const refusalId = useId();
  const [pending, setPending] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ kind: string; reason: string } | null>(null);
  const [confirming, setConfirming] = useState<CommandOffer | null>(null);
  const [filling, setFilling] = useState<CommandOffer | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const [handledAsk, setHandledAsk] = useState(false);
  const markedRef = useRef<HTMLButtonElement>(null);
  // The asked kind is handled once, the first render its command is among the offers: set while
  // rendering (React re-renders at once), never from an effect.
  if (!handledAsk && asked != null) {
    const offer = offers.find((o) => o.kind === asked);
    if (offer?.mode === 'command') {
      setHandledAsk(true);
      if (offer.args === undefined) setMarked(offer.kind);
      else setFilling(offer);
    }
  }
  useEffect(() => {
    if (marked !== null) markedRef.current?.focus();
  }, [marked]);

  if (offers.length === 0 && refused === null) return null;

  const send = async (offer: CommandOffer, args?: Record<string, unknown>): Promise<void> => {
    setPending(offer.kind);
    setRefused(null);
    try {
      const result = await onAct(offer, args);
      if (result.status === 'refused') {
        setRefused({ kind: offer.kind, reason: result.reason });
        return;
      }
      setFilling(null);
      onDone?.(offer, result);
    } catch (error) {
      setRefused({
        kind: offer.kind,
        reason: errorMessage(error, 'It could not be sent.').trim() || 'It could not be sent.',
      });
    } finally {
      setPending(null);
    }
  };

  const press = (offer: CommandOffer): void => {
    if (offer.args !== undefined) {
      setFilling(offer);
      return;
    }
    if (offer.confirm !== undefined) {
      setConfirming(offer);
      return;
    }
    void send(offer);
  };

  const form = filling?.args === undefined ? undefined : formOf(forms, filling.args.form);

  return (
    <div
      className={cn('flex flex-col gap-2', className)}
      data-slot="offered-actions"
      data-testid="offered-actions"
    >
      <ul className="flex flex-wrap items-start gap-2">
        {offers.map((offer) => (
          <li key={offer.kind} className="flex max-w-full flex-col gap-1">
            {offer.mode === 'navigate' ? (
              <NavigateButton offer={offer} />
            ) : (
              <Button
                type="button"
                size="sm"
                variant={offer.primary ? 'outline' : 'ghost'}
                ref={marked === offer.kind ? markedRef : undefined}
                className={cn(
                  marked === offer.kind &&
                    'ring-2 ring-accent ring-offset-1 ring-offset-background',
                )}
                title={offer.meaning}
                disabled={pending !== null}
                aria-describedby={
                  [
                    offer.consequence.drops === null ? null : `drops-${offer.kind}`,
                    refused?.kind === offer.kind ? refusalId : null,
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                onClick={() => {
                  press(offer);
                }}
                data-kind={offer.kind}
              >
                {pending === offer.kind ? `${offer.label}…` : offer.label}
              </Button>
            )}
            {offer.consequence.drops !== null && <DropsLine offer={offer} />}
            {refused?.kind === offer.kind && (
              <p id={refusalId} role="alert" className="max-w-[40ch] text-xs text-destructive">
                {refused.reason}
              </p>
            )}
          </li>
        ))}
      </ul>
      {/* A refusal whose offer the fresh offers no longer hold stays said, under them. */}
      {refused !== null && !offers.some((offer) => offer.kind === refused.kind) && (
        <p id={refusalId} role="alert" className="max-w-[40ch] text-xs text-destructive">
          {refused.reason}
        </p>
      )}
      {filling !== null &&
        form?.({
          offer: filling,
          pending: pending !== null,
          onSubmit: (args) => void send(filling, args),
          onCancel: () => {
            setFilling(null);
          },
        })}
      {filling !== null && form === undefined && (
        <p role="alert" className="text-xs text-destructive">
          {filling.label} needs a form this page does not have.
        </p>
      )}
      {confirming !== null && (
        <ConfirmDialog
          open
          onClose={() => {
            setConfirming(null);
          }}
          title={confirming.label}
          actions={[
            {
              label: 'Keep it as it is',
              autoFocus: true,
              variant: 'outline',
              onClick: () => {
                setConfirming(null);
              },
            },
            {
              label: confirming.label,
              variant: confirming.consequence.drops === null ? 'default' : 'destructive',
              onClick: () => {
                const offer = confirming;
                setConfirming(null);
                void send(offer);
              },
            },
          ]}
        >
          <p>{confirming.confirm}</p>
          <p className="text-muted-foreground">{confirming.consequence.keeps}</p>
          {confirming.consequence.drops !== null && (
            <p className="text-destructive">{confirming.consequence.drops}</p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}

function NavigateButton({ offer }: { readonly offer: NavigateOffer }) {
  return (
    <Button asChild size="sm" variant={offer.primary ? 'outline' : 'ghost'} data-kind={offer.kind}>
      <a
        href={offer.href}
        title={offer.meaning}
        {...(offer.external ? { target: '_blank', rel: 'noreferrer' } : {})}
      >
        {offer.label}
      </a>
    </Button>
  );
}

function DropsLine({ offer }: { readonly offer: ActionOffer }) {
  const { drops, preview } = offer.consequence;
  return (
    <p id={`drops-${offer.kind}`} className="max-w-[40ch] text-xs text-warning">
      {drops}
      {preview !== undefined && (
        <>
          {' — '}
          <a className="underline underline-offset-2" href={preview.href}>
            {preview.label}
          </a>
        </>
      )}
    </p>
  );
}
