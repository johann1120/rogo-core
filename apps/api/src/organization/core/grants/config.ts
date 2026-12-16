import { z } from 'zod';

export const grantConfig = z
  .object({
    ROGO_GRANTS: z.enum(['everyone', 'stored']).default('everyone'),
    ROGO_ALL_ACCESS_SUBJECTS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((sub) => sub.trim())
          .filter(Boolean),
      ),
  })
  .refine(
    (config) => config.ROGO_GRANTS !== 'stored' || config.ROGO_ALL_ACCESS_SUBJECTS.length > 0,
    {
      message: 'Name the initial operators before enabling stored grants',
      path: ['ROGO_ALL_ACCESS_SUBJECTS'],
    },
  );
