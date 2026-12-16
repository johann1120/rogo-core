// A trusted head precedes every byte of the mockup. The browser ignores the nested document
// wrappers in the supplied HTML; no parser in the app ever loads its images or executes it.

export const MOCKUP_HEIGHT_MESSAGE = 'rogo:mockup-height';
export const MOCKUP_MIN_HEIGHT = 120;
export const MOCKUP_MAX_HEIGHT = 1600;

const TOKENS = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'border',
  'input',
  'ring',
  'radius',
  'success',
  'success-foreground',
  'warning',
  'warning-foreground',
  'destructive',
  'destructive-foreground',
  'info',
  'info-foreground',
  'agent',
] as const;

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

const RESIZE_SCRIPT = `(() => {
  let queued = false;
  const report = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const body = document.body;
      if (body) parent.postMessage({type: '${MOCKUP_HEIGHT_MESSAGE}', height: Math.ceil(Math.max(body.scrollHeight, body.getBoundingClientRect().height))}, '*');
    });
  };
  document.addEventListener('DOMContentLoaded', () => {
    new ResizeObserver(report).observe(document.body);
    new MutationObserver(report).observe(document.body, {subtree: true, childList: true, attributes: true, characterData: true});
    report();
  }, {once: true});
})();`;

export function mockupTokens(): string {
  const style = getComputedStyle(document.documentElement);
  const tokens = TOKENS.map(
    (token) => `--${token}:${style.getPropertyValue('--' + token).trim()};`,
  ).join('');
  // CSS custom properties can carry arbitrary text; none may close the trusted style element.
  return `:root{${tokens}color-scheme:${style.colorScheme || 'light'};}html{overflow-x:hidden;}body{margin:0;color:var(--foreground);background:var(--background);font-family:ui-sans-serif,system-ui,sans-serif;}`.replaceAll(
    '<',
    String.raw`\3c `,
  );
}

export function mockupDocument(html: string, tokens: string): string {
  const body = html.replace(/^\s*<!doctype[^>]*>/i, '');
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"><style data-rogo-tokens>${tokens}</style><script>${RESIZE_SCRIPT}</script></head><body>${body}</body></html>`;
}

export function mockupHeight(data: unknown): number | null {
  if (data === null || typeof data !== 'object') return null;
  const message = data as Record<string, unknown>;
  if (Object.keys(message).length !== 2 || message['type'] !== MOCKUP_HEIGHT_MESSAGE) return null;
  const height = message['height'];
  if (typeof height !== 'number' || !Number.isFinite(height)) return null;
  return Math.min(MOCKUP_MAX_HEIGHT, Math.max(MOCKUP_MIN_HEIGHT, Math.ceil(height)));
}
