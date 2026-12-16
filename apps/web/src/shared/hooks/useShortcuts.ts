'use client';

// A screen's keyboard shortcuts: `'mod+s'`, `'mod+enter'`, `'c'`, `'/'`,
// `'j'`, `'escape'`, `'arrowup'`… mapped to handlers, on ONE `document`
// listener that is installed once and reads the latest handlers through
// `useEffectEvent` — so a handler closing over this render's state is never
// stale, and the listener is not torn down and re-added on every render.
//
// A combo is modifiers then the key, joined by `+`: `mod` is ⌘ on macOS and
// Ctrl elsewhere; `ctrl`, `meta`, `alt` and `shift` mean just those. The key
// is `KeyboardEvent.key` lower-cased (`space` for the space bar). A symbol
// such as `?` is matched as typed, whatever Shift it took.
//
// A key the person is typing is theirs, not the screen's: a combo with no
// ⌘/Ctrl/Alt does not fire while focus is in an input, a textarea, a select
// or a contenteditable — Escape excepted, whose handler decides (it gets the
// event; `isEditableTarget` is exported for it). Enter and Space do not fire
// on a focused control either, where they already press it. Nothing fires for
// an event something else already handled (`defaultPrevented`), nor while a
// modal dialog holds focus — those keys are the dialog's.
//
// A handler that returns `false` lets the event through; otherwise it is
// `preventDefault`ed. A combo mapped to `undefined` is not registered, which
// is how a caller switches one off (`'mod+s': dirty ? save : undefined`).

import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';

// Anything but `false` means "handled".
export type ShortcutHandler = (event: KeyboardEvent) => unknown;
export type ShortcutMap = Readonly<Record<string, ShortcutHandler | undefined>>;

interface Combo {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const PRESSABLE =
  'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"]';

export function isMacPlatform(): boolean {
  if (!('navigator' in globalThis)) return false;
  return /Mac|iPhone|iPad|iPod/.test(globalThis.navigator.userAgent);
}

export function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(EDITABLE) !== null;
}

function parseCombo(combo: string, mac: boolean): Combo {
  const parts = combo.toLowerCase().split('+');
  const key = parts.at(-1) ?? '';
  const mods = new Set(parts.slice(0, -1));
  return {
    key,
    ctrl: mods.has('ctrl') || (mods.has('mod') && !mac),
    meta: mods.has('meta') || (mods.has('mod') && mac),
    alt: mods.has('alt'),
    shift: mods.has('shift'),
  };
}

function eventKey(event: KeyboardEvent): string {
  return event.key === ' ' ? 'space' : event.key.toLowerCase();
}

// A single character that is not a letter (`?`, `/`, `[`) is what Shift
// produced, so Shift is part of the key rather than a modifier to compare.
function shiftIsPartOfKey(key: string): boolean {
  return key.length === 1 && key.toLowerCase() === key.toUpperCase();
}

function matches(combo: Combo, event: KeyboardEvent, key: string): boolean {
  return (
    combo.key === key &&
    combo.ctrl === event.ctrlKey &&
    combo.meta === event.metaKey &&
    combo.alt === event.altKey &&
    (shiftIsPartOfKey(key) || combo.shift === event.shiftKey)
  );
}

// Whether the element the key went to keeps this key for itself.
function targetOwnsKey(combo: Combo, target: EventTarget | null): boolean {
  if (combo.ctrl || combo.meta || combo.alt || combo.key === 'escape') return false;
  if (isEditableTarget(target)) return true;
  if (combo.key !== 'enter' && combo.key !== 'space') return false;
  return target instanceof Element && target.closest(PRESSABLE) !== null;
}

function runShortcuts(shortcuts: ShortcutMap, event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing) return;
  const target = event.target;
  if (target instanceof Element && target.closest('dialog[open]') !== null) return;

  const mac = isMacPlatform();
  const key = eventKey(event);
  for (const [combo, handler] of Object.entries(shortcuts)) {
    if (handler === undefined) continue;
    const parsed = parseCombo(combo, mac);
    if (!matches(parsed, event, key) || targetOwnsKey(parsed, target)) continue;
    if (handler(event) !== false) event.preventDefault();
    return;
  }
}

export function useShortcuts(shortcuts: ShortcutMap): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    runShortcuts(shortcuts, event);
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent): void => {
      onKeyDown(event);
    };
    document.addEventListener('keydown', listener);
    return () => {
      document.removeEventListener('keydown', listener);
    };
  }, []);
}

// The platform's name for `mod` in a key hint: ⌘ on macOS, Ctrl elsewhere.
// The server cannot know the platform, so it (and hydration) says ⌘ and the
// client corrects it — `useSyncExternalStore`'s server snapshot, not an effect.
function unsubscribe(): void {
  // the platform does not change under a page — nothing to unsubscribe
}

function subscribe(): () => void {
  return unsubscribe;
}

function getModKeyLabel(): string {
  return isMacPlatform() ? '⌘' : 'Ctrl';
}

function getServerModKeyLabel(): string {
  return '⌘';
}

export function useModKeyLabel(): string {
  return useSyncExternalStore(subscribe, getModKeyLabel, getServerModKeyLabel);
}
