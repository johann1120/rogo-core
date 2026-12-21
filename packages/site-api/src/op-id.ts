import { z } from 'zod';

export const siteOpIdSchema = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[\w-]+$/);
