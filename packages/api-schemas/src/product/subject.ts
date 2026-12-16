import { z } from 'zod';

export const SUBJECT_KINDS = ['product', 'project', 'feature', 'idea', 'area'] as const;
export const subjectKindSchema = z.enum(SUBJECT_KINDS);
// Feature identities remain in historic records; current Product commands use areas.
export const nativeSubjectKindSchema = subjectKindSchema.exclude(['feature']);
export type SubjectKind = z.infer<typeof subjectKindSchema>;
export const subjectRefSchema = z.object({ kind: subjectKindSchema, id: z.uuid() });
export type SubjectRef = z.infer<typeof subjectRefSchema>;
