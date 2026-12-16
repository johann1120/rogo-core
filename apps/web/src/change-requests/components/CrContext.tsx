'use client';

// `crId`/`apiUrl`/`accessToken` provided once per CR page, for NEW code to
// read via `useCr()` instead of taking all three as props. The 13 existing
// files that already drill these through are not rewired — this only spares
// code written from here on.

import { createContext, type ReactNode, useContext, useMemo } from 'react';

interface CrContextValue {
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
}

const CrContext = createContext<CrContextValue | null>(null);

export function CrProvider({
  crId,
  apiUrl,
  accessToken,
  children,
}: CrContextValue & { readonly children: ReactNode }) {
  const value = useMemo(() => ({ crId, apiUrl, accessToken }), [crId, apiUrl, accessToken]);
  return <CrContext.Provider value={value}>{children}</CrContext.Provider>;
}

export function useCr(): CrContextValue {
  const ctx = useContext(CrContext);
  if (ctx === null) throw new Error('useCr() called outside a <CrProvider>');
  return ctx;
}
