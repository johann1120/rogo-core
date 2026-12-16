// jsdom 30 implements `<dialog>`'s `open` reflected attribute but not the
// modal behaviour (`showModal`/`close`) `components/ui/dialog.tsx` drives —
// verified directly against the installed jsdom: `showModal`/`close` are
// `undefined`, `.open` already works. Runs for every spec file regardless of
// environment (`vitest.config.ts` has no per-file setup split), so it must
// no-op under `environment: 'node'` where `HTMLDialogElement` doesn't exist.
if (typeof HTMLDialogElement !== 'undefined') {
  if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
    };
  }
  if (typeof HTMLDialogElement.prototype.close !== 'function') {
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  }
}

// jsdom 30 has no Popover API either: `showPopover`/`hidePopover`/
// `togglePopover` and the `toggle` event are missing, and `:popover-open`
// never matches (verified against the installed jsdom). This stands in for
// what `components/ui/popover.tsx` leaves to the browser: the showing state,
// the `toggle` event React's `onToggle` hears, and the two ways the platform
// closes an `auto` popover on its own — Esc, and a click outside it and its
// `source` (light dismiss). Opening one closes the others that are not its
// ancestors. Only installed where jsdom lacks it; no-ops under `node`.
if (typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover !== 'function') {
  const showing: HTMLElement[] = []; // oldest first; the last is the topmost
  const sources = new WeakMap<HTMLElement, HTMLElement>();
  // A showing popover taken out of the document is hidden by the browser.
  const live = () => {
    for (const el of showing.filter((el) => !el.isConnected)) {
      showing.splice(showing.indexOf(el), 1);
    }
    return showing;
  };
  const dispatchToggle = (el: HTMLElement, oldState: string, newState: string) => {
    el.dispatchEvent(Object.assign(new Event('toggle'), { oldState, newState }));
  };
  // The showing popover a node belongs to: inside it, or inside its source.
  const owner = (node: EventTarget | null) =>
    node instanceof Node
      ? live().findLast((el) => el.contains(node) || sources.get(el)?.contains(node) === true)
      : undefined;
  const hideAbove = (keep: HTMLElement | undefined) => {
    for (const el of live().toReversed()) {
      if (el === keep) return;
      el.hidePopover();
    }
  };

  HTMLElement.prototype.showPopover = function showPopover(
    this: HTMLElement,
    options?: { source?: HTMLElement },
  ) {
    if (live().includes(this)) return;
    hideAbove(owner(options?.source ?? this.parentElement));
    showing.push(this);
    if (options?.source !== undefined) sources.set(this, options.source);
    // jsdom's own stylesheet hides `[popover]:not(:popover-open)` and its
    // selector engine never matches `:popover-open`, so without this Testing
    // Library would see every open panel as hidden.
    this.style.setProperty('display', 'block');
    dispatchToggle(this, 'closed', 'open');
  };
  HTMLElement.prototype.hidePopover = function hidePopover(this: HTMLElement) {
    const index = live().indexOf(this);
    if (index === -1) return;
    showing.splice(index, 1);
    sources.delete(this);
    this.style.removeProperty('display');
    dispatchToggle(this, 'open', 'closed');
  };
  HTMLElement.prototype.togglePopover = function togglePopover(this: HTMLElement, force?: boolean) {
    const next = force ?? !live().includes(this);
    if (next) this.showPopover();
    else this.hidePopover();
    return next;
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- kept to be called with `.call(this, …)` below
  const matches = Element.prototype.matches;
  Element.prototype.matches = function patchedMatches(this: Element, selectors: string) {
    return selectors === ':popover-open'
      ? this instanceof HTMLElement && live().includes(this)
      : matches.call(this, selectors);
  };

  // Esc is the default action of the keydown: it runs after the event's
  // listeners, and not at all when one of them prevented it.
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return;
      queueMicrotask(() => {
        if (!event.defaultPrevented) live().at(-1)?.hidePopover();
      });
    },
    true,
  );
  // Light dismiss: a press and release outside every popover above the one
  // (if any) they both landed in.
  let pressed: HTMLElement | undefined;
  document.addEventListener(
    'pointerdown',
    (event) => {
      pressed = owner(event.target);
    },
    true,
  );
  document.addEventListener(
    'pointerup',
    (event) => {
      const released = owner(event.target);
      if (released === pressed) hideAbove(released);
    },
    true,
  );
}
