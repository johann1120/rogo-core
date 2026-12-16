'use client';

import { usePathname } from 'next/navigation';

import { cn } from '@/shared/lib/utils';

import { ADMIN_TABS } from './adminSections';

/** The Admin section's sub-tabs, under the header; the current page is underlined. */
export function AdminTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Admin">
      <div className="flex gap-5 border-b text-sm">
        {ADMIN_TABS.map(({ href, label }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <a
              key={href}
              href={href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                '-mb-px border-b-2 py-2 transition-colors',
                active
                  ? 'border-accent text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {label}
            </a>
          );
        })}
      </div>
    </nav>
  );
}
