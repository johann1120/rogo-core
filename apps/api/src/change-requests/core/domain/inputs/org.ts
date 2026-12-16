// Org-tree service inputs — `cr-page`, FROZEN
// (architecture-review Phase 13).

export interface CreateClientInput {
  name: string;
  description?: string | null;
  settings?: Record<string, unknown>;
  isActive?: boolean;
}
export interface UpdateClientInput {
  name?: string;
  description?: string | null;
  settings?: Record<string, unknown>;
  isActive?: boolean;
}

export interface CreateCustomerInput {
  clientId: string;
  name: string;
  description?: string | null;
  settings?: Record<string, unknown>;
  isActive?: boolean;
}
export interface UpdateCustomerInput {
  name?: string;
  description?: string | null;
  settings?: Record<string, unknown>;
  isActive?: boolean;
}

export interface CreateProductInput {
  customerId: string;
  name: string;
  description?: string | null;
  settings?: Record<string, unknown>;
  isActive?: boolean;
}
export interface UpdateProductInput {
  name?: string;
  description?: string | null;
  settings?: Record<string, unknown>;
  isActive?: boolean;
}

export interface CreateProjectInput {
  productId: string;
  name: string;
  description?: string | null;
  settings?: Record<string, unknown>;
  isActive?: boolean;
}
export interface UpdateProjectInput {
  name?: string;
  description?: string | null;
  settings?: Record<string, unknown>;
  isActive?: boolean;
}
