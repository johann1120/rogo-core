// The org tree a repository hangs off — `domain-kernel`, FROZEN
// (architecture-review Phase 13). Split out of `types.ts` so a change to the
// org records and a change to a pipeline stage stop touching the same file.

export interface Client {
  id: string;
  name: string;
  description: string | null;
  settings: Record<string, unknown>;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Customer {
  id: string;
  clientId: string;
  name: string;
  description: string | null;
  settings: Record<string, unknown>;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Product {
  id: string;
  customerId: string;
  name: string;
  description: string | null;
  settings: Record<string, unknown>;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Project {
  id: string;
  productId: string;
  name: string;
  version?: number;
  description: string | null;
  settings: Record<string, unknown>;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}
