import { z } from 'zod';

export const SITE_ERROR_CODES = [
  'NOT_FOUND',
  'NOT_ALLOWED',
  'INVALID',
  'LIMIT_REACHED',
  'UNAVAILABLE',
] as const;
export const siteErrorCodeSchema = z.enum(SITE_ERROR_CODES);
export type SiteErrorCode = z.infer<typeof siteErrorCodeSchema>;

export const siteErrorSchema = z.object({
  error: z.object({
    code: siteErrorCodeSchema,
    message: z.string(),
    retryAt: z.string().optional(),
    reason: z.string().optional(),
  }),
});
export type SiteErrorBody = z.infer<typeof siteErrorSchema>;

export class SiteApiError extends Error {
  constructor(
    readonly code: SiteErrorCode,
    message: string,
    readonly status: number,
    readonly correlationId: string | null,
    readonly retryAt?: string,
    readonly reason?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'SiteApiError';
  }
}
