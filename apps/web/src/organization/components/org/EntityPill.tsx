// The kind of an org entity as a chip — client, customer, product, project,
// repository — in the colours `ENTITY_CHIP` gives each. Promoted from the Org
// page so every screen that names an org entity labels it the same way.

import { Pill } from '@/shared/components/ui/pill';
import { ENTITY_CHIP } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

export type EntityKind = 'client' | 'customer' | 'product' | 'project' | 'repository';

export function EntityPill({ kind }: { readonly kind: EntityKind }) {
  // eslint-disable-next-line security/detect-object-injection -- EntityKind is a typed literal union, not user input
  const chip = ENTITY_CHIP[kind] ?? 'bg-muted text-muted-foreground';
  return <Pill className={cn(chip, 'mr-2')}>{kind}</Pill>;
}
