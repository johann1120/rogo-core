'use client';

import {
  DEFAULT_PREFERENCES,
  type PersonPreference,
  PREFERENCE_KEYS,
  type PreferenceKey,
  type PreferenceValue,
  preferenceValueAfter,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { type BrowserApi, browserFetch, useBrowserApi } from '../lib/browserApi';
import { readStoredString, writeStoredString } from './useStoredString';

type SetValue<K extends PreferenceKey> =
  | PreferenceValue<K>
  | ((current: PreferenceValue<K>) => PreferenceValue<K>);
interface PreferenceState<K extends PreferenceKey> {
  value: PreferenceValue<K>;
  loading: boolean;
  error: string | null;
}
interface Pending<K extends PreferenceKey> {
  value: PreferenceValue<K>;
  generation: number;
  opId: string;
  baseVersion: number | null;
}

export function preferenceCacheKey(
  api: Pick<BrowserApi, 'apiUrl' | 'personSub'>,
  key: PreferenceKey,
): string | null {
  if (api.personSub === undefined || api.personSub.length === 0) return null;
  return `rogo.preferences:${encodeURIComponent(api.apiUrl)}:${encodeURIComponent(api.personSub)}:${key}`;
}
function empty<K extends PreferenceKey>(key: K): PersonPreference<K> {
  return {
    key,
    // eslint-disable-next-line security/detect-object-injection -- key is a closed PreferenceKey.
    value: structuredClone(DEFAULT_PREFERENCES[key]) as PreferenceValue<K>,
    version: 0,
    updatedAt: null,
  };
}
function preferenceOf<K extends PreferenceKey>(key: K, value: unknown): PersonPreference<K> {
  return z
    .object({
      key: z.literal(key),
      // eslint-disable-next-line security/detect-object-injection -- key is a closed PreferenceKey.
      value: PREFERENCE_KEYS[key],
      version: z.number().int().min(0),
      updatedAt: z.iso.datetime().nullable(),
    })
    .parse(value) as PersonPreference<K>;
}
function cached<K extends PreferenceKey>(cacheKey: string | null, key: K): PersonPreference<K> {
  if (cacheKey === null) return empty(key);
  try {
    const stored = readStoredString(cacheKey);
    return stored === null ? empty(key) : preferenceOf(key, JSON.parse(stored));
  } catch {
    return empty(key);
  }
}

// Each mounted preference owns one request queue. React subscribes to a stable
// snapshot; network completion cannot replace a newer local edit or another person.
class PreferenceController<K extends PreferenceKey> {
  private readonly cacheKey: string | null;
  private readonly defaults: PreferenceState<K>;
  private state: PreferenceState<K>;
  private version: number;
  private generation = 0;
  private connection = 0;
  private pending: Pending<K> | null = null;
  private writing = false;
  private readonly listeners = new Set<() => void>();
  constructor(
    private readonly api: BrowserApi,
    private readonly key: K,
  ) {
    this.cacheKey = preferenceCacheKey(api, key);
    const initial = cached(this.cacheKey, key);
    this.version = initial.version;
    this.state = { value: initial.value, loading: true, error: null };
    this.defaults = { value: empty(key).value, loading: true, error: null };
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = (): PreferenceState<K> => this.state;
  serverSnapshot = (): PreferenceState<K> => this.defaults;
  connect = (): (() => void) => {
    const connection = ++this.connection;
    const generation = this.generation;
    const abort = new AbortController();
    void this.load(connection, generation, abort.signal);
    return () => {
      ++this.connection;
      abort.abort();
    };
  };
  setValue = (next: SetValue<K>): void => {
    const raw = typeof next === 'function' ? next(this.state.value) : next;
    const value = preferenceValueAfter(this.key, this.state.value, raw);
    this.generation += 1;
    this.pending = {
      value,
      generation: this.generation,
      opId: crypto.randomUUID(),
      baseVersion: null,
    };
    this.publish({ ...this.state, value, error: null });
    this.cache(value);
    void this.flush();
  };
  private publish(next: PreferenceState<K>): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
  private cache(value: PreferenceValue<K>, updatedAt: string | null = null): void {
    if (this.cacheKey !== null)
      writeStoredString(
        this.cacheKey,
        JSON.stringify({ key: this.key, value, version: this.version, updatedAt }),
      );
  }
  private async load(connection: number, generation: number, signal: AbortSignal): Promise<void> {
    try {
      const envelope = await browserFetch<{ data: unknown }>(
        this.api,
        `/api/me/preferences/${encodeURIComponent(this.key)}`,
        { signal },
      );
      if (connection !== this.connection) return;
      const server = preferenceOf(this.key, envelope.data);
      this.version =
        generation === this.generation ? server.version : Math.max(this.version, server.version);
      let value = this.state.value;
      if (this.key === 'product.seen')
        value = preferenceValueAfter(this.key, server.value, this.state.value);
      else if (generation === this.generation) value = server.value;
      this.publish({
        value,
        loading: false,
        error: generation === this.generation ? null : this.state.error,
      });
      this.cache(value, server.updatedAt);
    } catch (error) {
      if (connection === this.connection)
        this.publish({
          ...this.state,
          loading: false,
          error:
            generation === this.generation
              ? errorMessage(error, 'Preferences unavailable')
              : this.state.error,
        });
    }
  }
  private async flush(): Promise<void> {
    if (this.writing || this.pending === null) return;
    const pending = this.pending;
    this.pending = null;
    this.writing = true;
    pending.baseVersion ??= this.version;
    try {
      const envelope = await browserFetch<{ data: unknown }>(
        this.api,
        `/api/me/preferences/${encodeURIComponent(this.key)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            value: pending.value,
            opId: pending.opId,
            baseVersion: pending.baseVersion,
          }),
        },
      );
      const server = preferenceOf(this.key, envelope.data);
      this.version = Math.max(this.version, server.version);
      const value =
        pending.generation === this.generation
          ? server.value
          : preferenceValueAfter(this.key, server.value, this.state.value);
      this.publish({ value, loading: false, error: null });
      this.cache(value, server.updatedAt);
    } catch (error) {
      // A lost reply may already be committed. Preserve the exact operation for
      // a retry; a newer queued setting supersedes it with its own operation.
      this.pending ??= pending;
      this.publish({
        ...this.state,
        loading: false,
        error: errorMessage(error, 'Preferences unavailable'),
      });
      this.writing = false;
      if (this.pending.generation > pending.generation) void this.flush();
      return;
    }
    this.writing = false;
    void this.flush();
  }
}

export function usePreference<K extends PreferenceKey>(key: K) {
  const api = useBrowserApi();
  const controller = useMemo(() => new PreferenceController(api, key), [api, key]);
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
    controller.serverSnapshot,
  );
  useEffect(() => controller.connect(), [controller]);
  return { ...state, setValue: controller.setValue };
}
