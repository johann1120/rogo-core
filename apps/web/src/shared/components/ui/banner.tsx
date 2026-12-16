import { cva } from 'class-variance-authority';
import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

export type BannerTone = 'info' | 'warning' | 'destructive' | 'success';

// `box` is a standalone soft box on a page; `strip` is a full-width line across a panel, under its
// header or above its composer (a conversation's "Reconnecting…", 02-base-conversation U1) — a
// bottom rule instead of a border, no radius, small text.
export type BannerVariant = 'box' | 'strip';

// The one definition of the soft `bg-<tone>/10 border-<tone>/30` surface. Tone and shape are
// variants of one cva, so a strip and a box of one tone always agree on their colours.
const bannerVariants = cva('', {
  variants: {
    variant: {
      box: 'rounded border px-3 py-2 text-sm',
      strip: 'border-b px-3 py-1.5 text-xs',
    },
    tone: {
      info: 'border-info/30 bg-info/10 text-info',
      warning: 'border-warning/30 bg-warning/10 text-warning',
      destructive: 'border-destructive/30 bg-destructive/10 text-destructive',
      success: 'border-success/30 bg-success/10 text-success',
    },
  },
  defaultVariants: { variant: 'box' },
});

function Banner({
  tone,
  variant = 'box',
  className,
  children,
  ...props
}: {
  readonly tone: BannerTone;
  readonly variant?: BannerVariant;
  readonly children: ReactNode;
} & Omit<ComponentProps<'div'>, 'children'>) {
  return (
    <div
      data-slot="banner"
      data-variant={variant}
      className={cn(bannerVariants({ variant, tone }), className)}
      {...props}
    >
      {children}
    </div>
  );
}

export { Banner };
