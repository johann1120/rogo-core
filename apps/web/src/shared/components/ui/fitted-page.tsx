/**
 * FittedPage must be main's direct child; put its floor on it as a min-height.
 * The stretching region has a 0px basis so its content stays out of main's
 * intrinsic height. data-slot="fitted-page" and data-fitted-region are the
 * markers read by the e2e helper and the browser check.
 *
 * Rollback: revert layout.tsx, fitted-page.tsx, DashboardPage.tsx, AreasView.tsx,
 * test/e2e/_helpers/pageHeight.ts and test/e2e/layout/page-height.spec.ts together,
 * then run `rogo-deploy rollback shyfox/rogo`. There is no data to restore.
 * If the remaining-pages phase has shipped, revert it first.
 */
import type { ComponentProps } from 'react';

import { cn } from '@/shared/lib/utils';

export const FILL_REMAINING = 'min-h-32 grow basis-0';
export const REGION_MARK = { 'data-fitted-region': '' };

export function FittedPage({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div data-slot="fitted-page" className={cn('flex h-full flex-col', className)} {...props} />
  );
}
