'use client';

// Pages own their menu controls. The shell supplies only the destination, so a portal
// preserves the page's state/context and removes its controls when that page unmounts.
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';

interface MenuTarget {
  readonly target: HTMLDivElement | null;
  readonly setTarget: (node: HTMLDivElement | null) => void;
}
const PageMenuContext = createContext<MenuTarget | null>(null);

export function PageMenuProvider({ children }: { readonly children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const value = useMemo(() => ({ target, setTarget }), [target]);
  return <PageMenuContext.Provider value={value}>{children}</PageMenuContext.Provider>;
}
function usePageMenu() {
  const context = useContext(PageMenuContext);
  if (context === null) throw new Error('Page menu requires PageMenuProvider');
  return context;
}
export function PageMenuSlot() {
  const { setTarget } = usePageMenu();
  return (
    <div ref={setTarget} data-slot="page-menu" className="flex items-center gap-3 empty:hidden" />
  );
}
export function PageMenu({ children }: { readonly children: ReactNode }) {
  const { target } = usePageMenu();
  return target === null ? null : createPortal(children, target);
}
