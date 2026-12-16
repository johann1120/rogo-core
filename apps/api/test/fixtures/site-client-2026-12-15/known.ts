import { z } from 'zod';

export function knownOnly<S extends z.ZodType>(item: S) {
  return z.preprocess(
    (entries) =>
      Array.isArray(entries)
        ? entries.filter((entry: unknown) => item.safeParse(entry).success)
        : entries,
    z.array(item),
  );
}
