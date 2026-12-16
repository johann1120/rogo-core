import { cn } from '@/shared/lib/utils';

/**
 * RogoRails lockup (brand round 2, "solid o + tucked right"): lowercase
 * `rogo` (semibold) with the first o as a solid amber disc, and small
 * letterspaced RAILS tucked under the right edge, clear of the g descender.
 * Always render the full lockup; never `rogo` alone (Rogo.ai collision —
 * see _plans/branding-rogorails.md). Size via font-size (e.g. text-base).
 *
 * MUST render identically to the landing-page copy (rogo-landing/index.html
 * `.wm`) — same font stack, same em ratios, same tracking. The font-family is
 * pinned inline on purpose: inheriting the app's --font-sans (SF Pro) drew the
 * wordmark in a different typeface than landing (Avenir Next). Keep in sync.
 */
const BRAND_FONT = '"Avenir Next", Avenir, Futura, "Segoe UI", system-ui, sans-serif';
const BRAND_MONO = '"SF Mono", ui-monospace, "Cascadia Code", Menlo, Consolas, monospace';

export function Logo({ className }: { readonly className?: string }) {
  return (
    <span
      role="img"
      aria-label="RogoRails"
      style={{ fontFamily: BRAND_FONT, letterSpacing: '-0.02em', lineHeight: 1 }}
      className={cn('relative inline-flex items-baseline font-semibold lowercase', className)}
    >
      <span aria-hidden="true" className="contents">
        r
        <span className="mx-[0.025em] inline-block size-[0.58em] translate-y-[0.03em] rounded-full bg-brand-amber" />
        go
        <span
          style={{ fontFamily: BRAND_MONO, lineHeight: 1 }}
          className="absolute top-full right-[0.06em] -mr-[0.34em] mt-[0.55em] text-[0.27em] font-medium tracking-[0.34em] uppercase text-muted-foreground"
        >
          rails
        </span>
      </span>
    </span>
  );
}
