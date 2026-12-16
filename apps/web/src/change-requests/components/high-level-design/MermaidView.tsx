'use client';

// A Mermaid diagram, drawn. Mermaid is loaded with `import()` the first time
// a diagram renders, never with the page.
//
// - Themed from the app's own tokens. They are `oklch()` (app/globals.css) and
//   Mermaid's colour parser reads only hex, rgb and hsl, so each token is
//   resolved by the browser (`getComputedStyle`) and converted to `rgb()`
//   through a 1×1 canvas. Where that cannot run, Mermaid's neutral theme.
// - The source's own styling is stripped (`classDef`, `style`, `linkStyle`
//   lines and `%%{init}%%` directives): every diagram speaks one visual
//   language, whatever the model wrote.
// - `securityLevel: 'strict'`: labels are sanitised and clicks are disabled.
// - A source Mermaid cannot draw shows as its text, with the reason.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useId, useState } from 'react';

import { Disclosure } from '@/shared/components/ui/disclosure';
import { cn } from '@/shared/lib/utils';

type Mermaid = typeof import('mermaid')['default'];

let mermaid: Promise<Mermaid> | null = null;

function loadMermaid(): Promise<Mermaid> {
  mermaid ??= import('mermaid').then((m) => m.default);
  return mermaid;
}

const STYLING_LINE = /^\s*(classDef|style|linkStyle)\s/;
const DIRECTIVE_LINE = /^\s*%%\{.*\}%%\s*$/;

/** The source without its own styling: `classDef`, `style`, `linkStyle`, `%%{init}%%`. */
export function stripMermaidStyling(source: string): string {
  return source
    .split('\n')
    .filter((line) => !STYLING_LINE.test(line) && !DIRECTIVE_LINE.test(line))
    .join('\n')
    .trim();
}

// ── Theme ───────────────────────────────────────────────────────────────────

function toRgb(colour: string): { r: number; g: number; b: number } | null {
  if (colour === '') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = canvas.getContext('2d', { willReadFrequently: true });
  } catch {
    return null;
  }
  if (context === null) return null;
  // An unparseable colour leaves the transparent fill in place: alpha 0.
  context.fillStyle = 'transparent';
  context.fillStyle = colour;
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
  return a === 0 ? null : { r, g, b };
}

const TOKENS = [
  'background',
  'foreground',
  'card',
  'muted',
  'muted-foreground',
  'border',
  'accent',
] as const;
type Token = (typeof TOKENS)[number];

/**
 * The app's tokens as Mermaid `base` theme variables, in `rgb()`; null when
 * they cannot be read (no DOM, no canvas, no stylesheet).
 */
export function mermaidThemeVariables(): Record<string, string | boolean> | null {
  if (typeof document === 'undefined') return null;
  const style = getComputedStyle(document.documentElement);
  const rgb = new Map<Token, { r: number; g: number; b: number }>();
  for (const token of TOKENS) {
    const value = toRgb(style.getPropertyValue(`--${token}`).trim());
    if (value === null) return null;
    rgb.set(token, value);
  }
  const css = (token: Token) => {
    const { r, g, b } = rgb.get(token) ?? { r: 0, g: 0, b: 0 };
    return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
  };
  const bg = rgb.get('background') ?? { r: 255, g: 255, b: 255 };
  const dark = (bg.r * 299 + bg.g * 587 + bg.b * 114) / 1000 < 128;
  const fontFamily = getComputedStyle(document.body).fontFamily;
  return {
    darkMode: dark,
    fontFamily,
    fontSize: '13px',
    background: css('card'),
    primaryColor: css('muted'),
    primaryTextColor: css('foreground'),
    primaryBorderColor: css('muted-foreground'),
    secondaryColor: css('muted'),
    secondaryTextColor: css('foreground'),
    secondaryBorderColor: css('border'),
    tertiaryColor: css('card'),
    tertiaryTextColor: css('foreground'),
    tertiaryBorderColor: css('border'),
    mainBkg: css('muted'),
    nodeBorder: css('muted-foreground'),
    textColor: css('foreground'),
    titleColor: css('foreground'),
    lineColor: css('muted-foreground'),
    clusterBkg: css('background'),
    clusterBorder: css('border'),
    edgeLabelBackground: css('card'),
    noteBkgColor: css('muted'),
    noteTextColor: css('foreground'),
    noteBorderColor: css('border'),
    actorBkg: css('muted'),
    actorBorder: css('muted-foreground'),
    actorTextColor: css('foreground'),
    actorLineColor: css('border'),
    signalColor: css('foreground'),
    signalTextColor: css('foreground'),
    labelBoxBkgColor: css('muted'),
    labelBoxBorderColor: css('border'),
    labelTextColor: css('foreground'),
    loopTextColor: css('foreground'),
    activationBkgColor: css('card'),
    activationBorderColor: css('accent'),
    sequenceNumberColor: css('card'),
  };
}

// ── The view ────────────────────────────────────────────────────────────────

type Drawn =
  | { readonly source: string; readonly svg: string }
  | { readonly source: string; readonly error: string };

export function MermaidView({
  source,
  label = 'Diagram',
  className,
}: {
  readonly source: string;
  /** What the diagram shows, for assistive tech. */
  readonly label?: string;
  readonly className?: string;
}) {
  const cleaned = stripMermaidStyling(source);
  // Mermaid uses the id for the SVG's element ids: letters, digits, dashes.
  const id = `hld-mermaid-${useId().replaceAll(/[^a-zA-Z0-9-]/g, '')}`;
  const [drawn, setDrawn] = useState<Drawn | null>(null);

  useEffect(() => {
    let live = true;
    loadMermaid()
      .then(async (api) => {
        const themeVariables = mermaidThemeVariables();
        api.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          ...(themeVariables === null ? { theme: 'neutral' } : { theme: 'base', themeVariables }),
        });
        const { svg } = await api.render(id, cleaned);
        if (live) setDrawn({ source: cleaned, svg });
      })
      .catch((error: unknown) => {
        if (live) {
          setDrawn({
            source: cleaned,
            error: errorMessage(error),
          });
        }
      });
    return () => {
      live = false;
    };
  }, [cleaned, id]);

  // A result for an earlier source is not this one's.
  const current = drawn?.source === cleaned ? drawn : null;

  if (current !== null && 'error' in current) {
    return (
      <div data-testid="mermaid-fallback" className={cn('flex flex-col gap-1', className)}>
        <p className="truncate text-xs text-muted-foreground" title={current.error}>
          {`This diagram could not be drawn; its source is shown instead. ${current.error}`}
        </p>
        <pre className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs leading-5">
          {source}
        </pre>
      </div>
    );
  }
  if (current === null) {
    return (
      <p
        aria-busy="true"
        className={cn('rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground', className)}
      >
        Drawing the diagram…
      </p>
    );
  }
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <div
        role="img"
        aria-label={label}
        data-testid="mermaid-diagram"
        className="overflow-x-auto rounded-md border bg-card p-3 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
        // Mermaid's own output, drawn with `securityLevel: 'strict'` (labels sanitised).
        // biome-ignore lint/security/noDangerouslySetInnerHtml: Mermaid's sanitised SVG
        dangerouslySetInnerHTML={{ __html: current.svg }}
      />
      <Disclosure summary="Source" summaryClassName="text-xs text-muted-foreground">
        <pre className="mt-1 overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs leading-5">
          {source}
        </pre>
      </Disclosure>
    </div>
  );
}
