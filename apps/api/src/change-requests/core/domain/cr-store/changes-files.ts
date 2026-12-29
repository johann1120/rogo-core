import { crViewFilesSchema } from '@rogo/api-schemas';
import { z } from 'zod';

const filesRecorded = z.strictObject({
  kind: z.literal('filesRecorded'),
  files: crViewFilesSchema,
});

export const FILES_CHANGES = [filesRecorded] as const;

export type FilesChange = z.infer<(typeof FILES_CHANGES)[number]>;
