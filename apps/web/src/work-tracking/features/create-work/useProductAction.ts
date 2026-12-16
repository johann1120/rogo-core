'use client';
import { useRef } from 'react';
import { browserFetch, useBrowserApi } from '@/shared/lib/browserApi';

export function useProductAction() {
  const api = useBrowserApi();
  const pending = useRef<{ key: string; opId: string } | null>(null);
  async function act<T>(
    path: string,
    payload: Record<string, unknown>,
    method = 'POST',
  ): Promise<T> {
    const key = JSON.stringify([path, method, payload]);
    if (pending.current?.key !== key) pending.current = { key, opId: crypto.randomUUID() };
    const operation = pending.current;

    const reply = await browserFetch<{ data: T }>(api, path, {
      method,
      body: JSON.stringify({ ...payload, opId: operation.opId }),
    });
    if (pending.current === operation) pending.current = null;
    return reply.data;
  }
  return { act };
}
