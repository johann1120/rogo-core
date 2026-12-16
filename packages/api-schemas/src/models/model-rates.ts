import { z } from 'zod';

// Model rates (CR-14): the USD-per-token rates a subscription request is priced at as an
// API-equivalent estimate — an operator's override for the exact model id, else the reviewed
// snapshot's row, else none. Read, set and cleared on the Providers page through
// `/api/providers/model-rates`. A rate travels as a canonical decimal string, never a number, so
// what is saved is what is read back, digit for digit.

export const MODEL_RATE_UNIT = 'usd_per_token';
// The most fractional digits a stored rate keeps: the columns' scale (DECIMAL(16,12)).
export const TOKEN_RATE_SCALE = 12;
// The largest rate taken, per token: the columns' CHECK bound.
export const MAX_TOKEN_RATE_USD = 1000;

// A model id as a harness reports it, matched exactly and case-sensitively. Slashes are allowed
// (`openai/gpt-6.1-sol`), so it travels in a body or a query, never a path.
export const modelRateIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\u0021-\u007E]+$/, 'a model id is printable ASCII with no spaces');

const DIGITS = /^\d+$/;

function withoutLeadingZeros(digits: string): string {
  let start = 0;
  while (start < digits.length - 1 && digits.charAt(start) === '0') start += 1;
  return digits.slice(start);
}

function withoutTrailingZeros(digits: string): string {
  let end = digits.length;
  while (end > 0 && digits.charAt(end - 1) === '0') end -= 1;
  return digits.slice(0, end);
}

/**
 * The canonical form of a plain non-negative decimal string — no leading zero before a digit, no
 * trailing zero after the point (`0.0000020` → `0.000002`, `00.5` → `0.5`) — or null when it is
 * not one (a sign, an exponent, a comma, a bare point). The scale is not checked here.
 */
export function canonicalDecimal(text: string): string | null {
  const [whole = '', fraction, extra] = text.split('.');
  if (extra !== undefined || !DIGITS.test(whole)) return null;
  if (fraction !== undefined && !DIGITS.test(fraction)) return null;
  const trimmed = withoutTrailingZeros(fraction ?? '');
  const integer = withoutLeadingZeros(whole);
  return trimmed === '' ? integer : `${integer}.${trimmed}`;
}

function fractionDigits(canonical: string): number {
  const point = canonical.indexOf('.');
  return point === -1 ? 0 : canonical.length - point - 1;
}

// A rate as stored: canonical (`0` is a rate, `0.0` is not canonical), at most TOKEN_RATE_SCALE
// fractional digits, and at most MAX_TOKEN_RATE_USD.
export const tokenRateSchema = z
  .string()
  .refine((value) => canonicalDecimal(value) === value, {
    message: 'a rate is a canonical decimal string in USD per token',
  })
  .refine((value) => fractionDigits(value) <= TOKEN_RATE_SCALE, {
    message: `a rate has at most ${String(TOKEN_RATE_SCALE)} decimals`,
  })
  .refine((value) => Number(value) <= MAX_TOKEN_RATE_USD, {
    message: `a rate is at most ${String(MAX_TOKEN_RATE_USD)} USD per token`,
  });

export const rateSourceSchema = z.enum(['litellm', 'openrouter']);
export type RateSource = z.infer<typeof rateSourceSchema>;

// Where a model's effective rate comes from.
export const modelRateOriginSchema = z.enum(['override', 'snapshot', 'none']);
export type ModelRateOrigin = z.infer<typeof modelRateOriginSchema>;

export const modelTokenRatesSchema = z.strictObject({
  prompt: tokenRateSchema,
  completion: tokenRateSchema,
  // Null: no cached rate is known, and a request that read from the cache is not priced by it.
  cacheRead: tokenRateSchema.nullable(),
});
export type ModelTokenRates = z.infer<typeof modelTokenRatesSchema>;

// A complete override: every rate is sent each time. Who saved it and when are the api's,
// never the body's.
export const setModelRateOverrideBodySchema = z.strictObject({
  model: modelRateIdSchema,
  prompt: tokenRateSchema,
  completion: tokenRateSchema,
  cacheRead: tokenRateSchema.nullable(),
});
export type SetModelRateOverrideBody = z.infer<typeof setModelRateOverrideBodySchema>;

export const clearModelRateOverrideQuerySchema = z.strictObject({ model: modelRateIdSchema });

export const modelRateSnapshotSchema = z.strictObject({
  prompt: tokenRateSchema,
  completion: tokenRateSchema,
  cacheRead: tokenRateSchema.nullable(),
  source: rateSourceSchema,
  // The id the source lists it under.
  sourceModel: z.string().min(1),
  // YYYY-MM-DD: the day the refresh read it.
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type ModelRateSnapshot = z.infer<typeof modelRateSnapshotSchema>;

export const modelRateOverrideSchema = z.strictObject({
  prompt: tokenRateSchema,
  completion: tokenRateSchema,
  cacheRead: tokenRateSchema.nullable(),
  // The actor id of whoever saved it.
  updatedBy: z.string(),
  updatedAt: z.string(),
});
export type ModelRateOverride = z.infer<typeof modelRateOverrideSchema>;

export const modelRateRowSchema = z.strictObject({
  model: z.string(),
  unit: z.literal(MODEL_RATE_UNIT),
  // The rates a request on it is priced at; null when neither an override nor the snapshot has it.
  effective: modelTokenRatesSchema.nullable(),
  origin: modelRateOriginSchema,
  snapshot: modelRateSnapshotSchema.nullable(),
  override: modelRateOverrideSchema.nullable(),
  // Whether a catalog profile runs it on a subscription that reports no USD figure of its own.
  needed: z.boolean(),
});
export type ModelRateRow = z.infer<typeof modelRateRowSchema>;

export const modelRatesResponseSchema = z.strictObject({
  data: z.array(modelRateRowSchema),
  unit: z.literal(MODEL_RATE_UNIT),
  // False when the snapshot file did not validate: it then answers no rows.
  snapshotValid: z.boolean(),
});
export type ModelRatesResponse = z.infer<typeof modelRatesResponseSchema>;

export const modelRateResponseSchema = z.strictObject({ data: modelRateRowSchema });
