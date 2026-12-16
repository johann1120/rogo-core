'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

/**
 * Header nav link with accent underline on the active route. `match` names the
 * routes it stands for when that is more than its own `href` (Admin's pages).
 */
export function NavLink({
  href,
  match = [href],
  children,
}: {
  readonly href: string;
  readonly match?: readonly string[];
  readonly children: ReactNode;
}) {
  const pathname = usePathname();
  const active = match.some((path) => pathname === path || pathname.startsWith(`${path}/`));
  return (
    <a
      href={href}
      className={cn(
        'border-b-2 pb-0.5 transition-colors',
        active
          ? 'border-accent text-foreground'
          : 'border-transparent text-muted-foreground hover:text-foreground',
      )}
    >
      {children}
    </a>
  );
}
