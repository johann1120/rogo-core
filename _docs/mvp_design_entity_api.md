# Rogo MVP v1 — Entity CRUD & API Design

**Version**: 0.1  
**Date**: April 2, 2026  
**Status**: Draft  
**Depends on**: `mvp_high_level_requirements.md`, `mvp_architecture.md`, `mvp_entities.md`

---

## Table of Contents

1. [Express Server Setup](#1-express-server-setup)
2. [API Route Structure](#2-api-route-structure)
3. [Service Layer Pattern](#3-service-layer-pattern)
4. [Request Validation](#4-request-validation)
5. [Auth0 Integration](#5-auth0-integration)
6. [Activity Agent Assignment](#6-activity-agent-assignment)
7. [Error Handling](#7-error-handling)
8. [Pagination & Filtering](#8-pagination--filtering)
9. [Full Example: Client Entity (Pattern Reference)](#9-full-example-client-entity)

---

## 1. Express Server Setup

### Bootstrap

```typescript
// src/server.ts
import express from 'express';
import cors from 'cors';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { authMiddleware } from './middleware/auth';
import { requestIdMiddleware } from './middleware/requestId';
import { correlationIdMiddleware } from './middleware/correlationId';
import { errorHandler } from './middleware/errorHandler';
import { apiRouter } from './routes';
import { healthRouter } from './routes/health';
import { logger } from './lib/logger';

export async function createServer(): Promise<http.Server> {
  const app = express();
  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    cors: { origin: process.env.CORS_ORIGIN ?? 'http://localhost:3000' },
  });

  // --- Middleware chain (order matters) ---
  app.use(cors({ origin: process.env.CORS_ORIGIN ?? 'http://localhost:3000' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(requestIdMiddleware);       // generates X-Request-Id
  app.use(correlationIdMiddleware);   // reads or generates X-Correlation-Id

  // Health is public — no auth
  app.use('/health', healthRouter);

  // Auth required for everything under /api
  app.use('/api', authMiddleware);
  app.use('/api/v1', apiRouter);

  // Global error handler — MUST be last
  app.use(errorHandler);

  // Attach Socket.io to app context for use in services
  app.set('io', io);

  return server;
}
```

### Middleware Chain

```
Request
  │
  ├── cors                   — Cross-origin headers
  ├── express.json           — Body parsing
  ├── requestIdMiddleware    — Generate unique request ID (UUID v4), attach to req and response header
  ├── correlationIdMiddleware — Read X-Correlation-Id from header or generate new one
  ├── authMiddleware         — Verify Auth0 JWT, extract user context (on /api/* only)
  ├── route handler          — Controller logic (includes per-route validation middleware)
  └── errorHandler           — Catch all errors, format response, log with correlation ID
```

### Request & Response Typing

```typescript
// src/types/express.d.ts
import { Request } from 'express';

export interface AuthenticatedUser {
  userId: string;        // Auth0 sub claim
  email: string;
  roles: string[];       // e.g. ['admin', 'developer']
  permissions: string[]; // e.g. ['read:clients', 'write:clients']
}

export interface TypedRequest<TBody = unknown, TQuery = unknown, TParams = unknown>
  extends Request {
  body: TBody;
  query: TQuery & { page?: string; limit?: string; sort?: string };
  params: TParams;
  user: AuthenticatedUser;
  requestId: string;
  correlationId: string;
}
```

### Request ID Middleware

```typescript
// src/middleware/requestId.ts
import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = randomUUID();
  (req as any).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}
```

### Correlation ID Middleware

```typescript
// src/platform/features/middleware/correlationId.ts
import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';

export function correlationIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const correlationId = req.headers['x-correlation-id'] as string ?? randomUUID();
  (req as any).correlationId = correlationId;
  res.setHeader('X-Correlation-Id', correlationId);
  next();
}
```

---

## 2. API Route Structure

All routes under `/api/v1`. Authenticated. JSON request/response.

### Org Structure Entities

| Method | Path | Description |
|--------|------|-------------|
| `POST`   | `/api/v1/clients`            | Create client |
| `GET`    | `/api/v1/clients`            | List clients (paginated) |
| `GET`    | `/api/v1/clients/:id`        | Get client by ID |
| `PUT`    | `/api/v1/clients/:id`        | Update client |
| `DELETE` | `/api/v1/clients/:id`        | Soft-delete client |
| `POST`   | `/api/v1/customers`          | Create customer (body includes `clientId`) |
| `GET`    | `/api/v1/customers`          | List customers (query `?clientId=` required) |
| `GET`    | `/api/v1/customers/:id`      | Get customer |
| `PUT`    | `/api/v1/customers/:id`      | Update customer |
| `DELETE` | `/api/v1/customers/:id`      | Soft-delete customer |
| `POST`   | `/api/v1/products`           | Create product (body includes `customerId`) |
| `GET`    | `/api/v1/products`           | List products (query `?customerId=` required) |
| `GET`    | `/api/v1/products/:id`       | Get product |
| `PUT`    | `/api/v1/products/:id`       | Update product |
| `DELETE` | `/api/v1/products/:id`       | Soft-delete product |
| `POST`   | `/api/v1/projects`           | Create project (body includes `productId`) |
| `GET`    | `/api/v1/projects`           | List projects (query `?productId=` required) |
| `GET`    | `/api/v1/projects/:id`       | Get project |
| `PUT`    | `/api/v1/projects/:id`       | Update project |
| `DELETE` | `/api/v1/projects/:id`       | Soft-delete project |
| `POST`   | `/api/v1/repositories`       | Create repository (body includes `projectId`) |
| `GET`    | `/api/v1/repositories`       | List repositories (query `?projectId=` required) |
| `GET`    | `/api/v1/repositories/:id`   | Get repository |
| `PUT`    | `/api/v1/repositories/:id`   | Update repository |
| `DELETE` | `/api/v1/repositories/:id`   | Soft-delete repository |

### Agents

| Method | Path | Description |
|--------|------|-------------|
| `POST`   | `/api/v1/agents`       | Create agent |
| `GET`    | `/api/v1/agents`       | List agents (paginated) |
| `GET`    | `/api/v1/agents/:id`   | Get agent |
| `PUT`    | `/api/v1/agents/:id`   | Update agent |
| `DELETE` | `/api/v1/agents/:id`   | Soft-delete agent |

### Activity Agents (Assignment)

| Method | Path | Description |
|--------|------|-------------|
| `POST`   | `/api/v1/activity-agents`       | Create/set assignment |
| `GET`    | `/api/v1/activity-agents`       | List assignments (with scope filters) |
| `GET`    | `/api/v1/activity-agents/:id`   | Get assignment |
| `PUT`    | `/api/v1/activity-agents/:id`   | Update assignment |
| `DELETE` | `/api/v1/activity-agents/:id`   | Remove assignment |
| `GET`    | `/api/v1/activity-agents/resolve` | Resolve effective agent for an activity at a scope (query params) |

### Change Requests

| Method | Path | Description |
|--------|------|-------------|
| `POST`   | `/api/v1/change-requests`                     | Create CR (draft) |
| `GET`    | `/api/v1/change-requests`                     | List CRs (paginated, filterable) |
| `GET`    | `/api/v1/change-requests/:id`                 | Get CR with current state |
| `PUT`    | `/api/v1/change-requests/:id`                 | Update CR (while in draft) |
| `POST`   | `/api/v1/change-requests/:id/start`           | Submit requirements, start workflow |
| `POST`   | `/api/v1/change-requests/:id/pause`           | Pause workflow (user-initiated) |
| `POST`   | `/api/v1/change-requests/:id/resume`          | Resume paused/blocked workflow |
| `POST`   | `/api/v1/change-requests/:id/cancel`          | Cancel CR |
| `POST`   | `/api/v1/change-requests/:id/approve`         | Approve current review step (human agent) |
| `POST`   | `/api/v1/change-requests/:id/reject`          | Reject current review step (human agent) |

### Activity Records

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/activity-records`          | List records (query `?changeRequestId=` required) |
| `GET` | `/api/v1/activity-records/:id`      | Get single record with details |

### Notifications

| Method | Path | Description |
|--------|------|-------------|
| `GET`  | `/api/v1/notifications`               | List notifications for current user |
| `PUT`  | `/api/v1/notifications/:id/read`      | Mark notification as read |
| `PUT`  | `/api/v1/notifications/read-all`      | Mark all as read |

### Health

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Returns status of DB, Redis, Temporal (no auth required) |

### Route Registration

```typescript
// src/routes/index.ts
import { Router } from 'express';
import { clientRouter } from './clients';
import { customerRouter } from './customers';
import { productRouter } from './products';
import { projectRouter } from './projects';
import { repositoryRouter } from './repositories';
import { agentRouter } from './agents';
import { activityAgentRouter } from './activityAgents';
import { changeRequestRouter } from './changeRequests';
import { activityRecordRouter } from './activityRecords';
import { notificationRouter } from './notifications';

export const apiRouter = Router();

apiRouter.use('/clients', clientRouter);
apiRouter.use('/customers', customerRouter);
apiRouter.use('/products', productRouter);
apiRouter.use('/projects', projectRouter);
apiRouter.use('/repositories', repositoryRouter);
apiRouter.use('/agents', agentRouter);
apiRouter.use('/activity-agents', activityAgentRouter);
apiRouter.use('/change-requests', changeRequestRouter);
apiRouter.use('/activity-records', activityRecordRouter);
apiRouter.use('/notifications', notificationRouter);
```

---

## 3. Service Layer Pattern

### Layered Architecture

```
Router  →  Controller  →  Service  →  Repository  →  Prisma/DB
  │            │             │             │
  │      validates      business       data access
  │      delegates      logic          abstraction
  │
  routes + middleware
```

Each layer depends only on the layer below it via interfaces (DIP). No layer reaches past its neighbor.

### IRepository Interface

The base repository abstraction. Every entity repository implements this. Prisma is an implementation detail hidden behind this interface.

```typescript
// src/repositories/IRepository.ts

export interface FindOptions<TFilter = Record<string, unknown>> {
  filter?: TFilter;
  pagination?: {
    page: number;
    limit: number;
  };
  sort?: {
    field: string;
    direction: 'asc' | 'desc';
  };
}

export interface PaginatedResult<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface IRepository<T, TCreate, TUpdate, TFilter = Record<string, unknown>> {
  find(options: FindOptions<TFilter>): Promise<PaginatedResult<T>>;
  findById(id: string): Promise<T | null>;
  create(data: TCreate): Promise<T>;
  update(id: string, data: TUpdate): Promise<T>;
  delete(id: string): Promise<void>;
  exists(id: string): Promise<boolean>;
}
```

### IEntityService Interface

Services implement business logic. They depend on `IRepository`, never on Prisma.

```typescript
// src/services/IEntityService.ts

import { FindOptions, PaginatedResult } from '../repositories/IRepository';

export interface IEntityService<T, TCreateDto, TUpdateDto, TFilter = Record<string, unknown>> {
  list(options: FindOptions<TFilter>): Promise<PaginatedResult<T>>;
  getById(id: string): Promise<T>;
  create(dto: TCreateDto): Promise<T>;
  update(id: string, dto: TUpdateDto): Promise<T>;
  remove(id: string): Promise<void>;
}
```

### Entity-Specific Service Interfaces

Each entity service can extend the base with entity-specific operations. ISP — consumers only see what they need.

```typescript
// src/services/IClientService.ts
import { IEntityService } from './IEntityService';
import { Client, ClientCreateDto, ClientUpdateDto, ClientFilter } from '../types/client';

export interface IClientService
  extends IEntityService<Client, ClientCreateDto, ClientUpdateDto, ClientFilter> {
  // Client-specific operations (if any) go here.
  // The base interface covers standard CRUD.
}
```

```typescript
// src/services/IChangeRequestService.ts
import { IEntityService } from './IEntityService';
import {
  ChangeRequest, ChangeRequestCreateDto, ChangeRequestUpdateDto, ChangeRequestFilter,
} from '../types/changeRequest';

export interface IChangeRequestService
  extends IEntityService<ChangeRequest, ChangeRequestCreateDto, ChangeRequestUpdateDto, ChangeRequestFilter> {
  start(id: string, userId: string): Promise<ChangeRequest>;
  pause(id: string, userId: string): Promise<ChangeRequest>;
  resume(id: string, userId: string): Promise<ChangeRequest>;
  cancel(id: string, userId: string): Promise<ChangeRequest>;
  approve(id: string, userId: string, comment?: string): Promise<ChangeRequest>;
  reject(id: string, userId: string, reason: string): Promise<ChangeRequest>;
}
```

```typescript
// src/services/IActivityAgentService.ts
import { IEntityService } from './IEntityService';
import {
  ActivityAgent, ActivityAgentCreateDto, ActivityAgentUpdateDto, ActivityAgentFilter,
} from '../types/activityAgent';

export interface IActivityAgentService
  extends IEntityService<ActivityAgent, ActivityAgentCreateDto, ActivityAgentUpdateDto, ActivityAgentFilter> {
  /**
   * Resolve the effective agent for a given activity type at a specific scope.
   * Walks the scope hierarchy from most specific to least specific.
   */
  resolve(activityType: string, scope: AgentResolutionScope): Promise<ActivityAgent | null>;
}

export interface AgentResolutionScope {
  changeRequestId?: string;
  repositoryId?: string;
  customerId?: string;
  clientId?: string;
}
```

```typescript
// src/services/INotificationService.ts
import { FindOptions, PaginatedResult } from '../repositories/IRepository';
import { Notification, NotificationFilter } from '../types/notification';

export interface INotificationService {
  list(userId: string, options: FindOptions<NotificationFilter>): Promise<PaginatedResult<Notification>>;
  markRead(id: string, userId: string): Promise<void>;
  markAllRead(userId: string): Promise<void>;
}
```

### Dependency Injection

Services receive their repository dependencies via constructor injection (DIP).

```typescript
// src/container.ts — Composition root
// Wire concrete implementations to interfaces.

import { PrismaClient } from '@prisma/client';
import { ClientPrismaRepository } from './repositories/prisma/ClientPrismaRepository';
import { ClientService } from './services/impl/ClientService';
import { ClientController } from './controllers/ClientController';
// ... repeat for all entities

export function createContainer(prisma: PrismaClient) {
  // Repositories (concrete Prisma implementations)
  const clientRepository = new ClientPrismaRepository(prisma);
  const customerRepository = new CustomerPrismaRepository(prisma);
  // ... all entity repositories

  // Services (depend on repository interfaces)
  const clientService = new ClientService(clientRepository);
  const customerService = new CustomerService(customerRepository, clientRepository);
  // ... all entity services

  // Controllers (depend on service interfaces)
  const clientController = new ClientController(clientService);
  const customerController = new CustomerController(customerService);
  // ... all entity controllers

  return {
    clientController,
    customerController,
    // ...
  };
}
```

---

## 4. Request Validation

### Validation Middleware Pattern

Validation runs as route-level middleware before the controller. Uses Zod schemas.

```typescript
// src/platform/features/middleware/validate.ts
import { Request, Response, NextFunction } from 'express';
import { ZodSchema, ZodError } from 'zod';
import { ValidationError } from '../errors/AppError';

export interface ValidationSchemas {
  body?: ZodSchema;
  query?: ZodSchema;
  params?: ZodSchema;
}

export function validate(schemas: ValidationSchemas) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const errors: Array<{ field: string; message: string }> = [];

    if (schemas.params) {
      const result = schemas.params.safeParse(req.params);
      if (!result.success) {
        errors.push(...formatZodErrors(result.error, 'params'));
      } else {
        req.params = result.data;
      }
    }

    if (schemas.query) {
      const result = schemas.query.safeParse(req.query);
      if (!result.success) {
        errors.push(...formatZodErrors(result.error, 'query'));
      } else {
        (req as any).query = result.data;
      }
    }

    if (schemas.body) {
      const result = schemas.body.safeParse(req.body);
      if (!result.success) {
        errors.push(...formatZodErrors(result.error, 'body'));
      } else {
        req.body = result.data;
      }
    }

    if (errors.length > 0) {
      return next(new ValidationError('Request validation failed', errors));
    }

    next();
  };
}

function formatZodErrors(error: ZodError, source: string): Array<{ field: string; message: string }> {
  return error.issues.map((issue) => ({
    field: `${source}.${issue.path.join('.')}`,
    message: issue.message,
  }));
}
```

### Zod Schema Examples

```typescript
// src/schemas/client.schemas.ts
import { z } from 'zod';

export const createClientSchema = z.object({
  name: z.string().min(1).max(255),
  slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/, 'Must be lowercase alphanumeric with hyphens'),
  description: z.string().max(1000).optional(),
  isActive: z.boolean().optional().default(true),
});

export const updateClientSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/).optional(),
  description: z.string().max(1000).optional(),
  isActive: z.boolean().optional(),
});

export const clientFilterSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  sort: z.string().optional().default('createdAt'),
  order: z.enum(['asc', 'desc']).optional().default('desc'),
  search: z.string().optional(),
  isActive: z.coerce.boolean().optional(),
});

export const idParamSchema = z.object({
  id: z.string().uuid('Invalid ID format'),
});
```

```typescript
// src/schemas/changeRequest.schemas.ts
import { z } from 'zod';

export const createChangeRequestSchema = z.object({
  title: z.string().min(1).max(500),
  description: z.string().max(5000).optional(),
  repositoryId: z.string().uuid(),
  targetBranch: z.string().min(1).max(255).default('develop'),
});

export const startChangeRequestSchema = z.object({
  requirements: z.string().min(1, 'Requirements must not be empty'),
});
```

```typescript
// src/schemas/activityAgent.schemas.ts
import { z } from 'zod';

export const createActivityAgentSchema = z.object({
  activityType: z.string().min(1),
  agentId: z.string().uuid().nullable(), // null = null agent (auto-approve)
  scopeLevel: z.enum(['global', 'client', 'customer', 'repository', 'change_request']),
  scopeId: z.string().uuid().optional(), // required for non-global scopes
}).refine(
  (data) => data.scopeLevel === 'global' || data.scopeId !== undefined,
  { message: 'scopeId is required for non-global scope levels', path: ['scopeId'] }
);
```

### Request/Response DTOs

```typescript
// src/types/client.ts

export interface Client {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  isActive: boolean;
  createdAt: string; // ISO 8601
  updatedAt: string;
}

export interface ClientCreateDto {
  name: string;
  slug: string;
  description?: string;
  isActive?: boolean;
}

export interface ClientUpdateDto {
  name?: string;
  slug?: string;
  description?: string;
  isActive?: boolean;
}

export interface ClientFilter {
  search?: string;
  isActive?: boolean;
}
```

```typescript
// src/types/changeRequest.ts

export type ChangeRequestStatus =
  | 'draft'
  | 'requirements'
  | 'design'
  | 'design_review'
  | 'planning'
  | 'plan_review'
  | 'implementation'
  | 'final_review'
  | 'completed'
  | 'blocked'
  | 'paused'
  | 'failed'
  | 'cancelled';

export interface ChangeRequest {
  id: string;
  number: number;
  title: string;
  slug: string;
  description: string | null;
  status: ChangeRequestStatus;
  repositoryId: string;
  targetBranch: string;
  featureBranch: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChangeRequestCreateDto {
  title: string;
  description?: string;
  repositoryId: string;
  targetBranch?: string; // defaults to 'develop'
}

export interface ChangeRequestUpdateDto {
  title?: string;
  description?: string;
  targetBranch?: string;
}

export interface ChangeRequestFilter {
  repositoryId?: string;
  status?: ChangeRequestStatus;
  search?: string;
}
```

```typescript
// src/types/activityAgent.ts

export type ScopeLevel = 'global' | 'client' | 'customer' | 'repository' | 'change_request';

export interface ActivityAgent {
  id: string;
  activityType: string;
  agentId: string | null;
  scopeLevel: ScopeLevel;
  scopeId: string | null;
  createdAt: string;
  updatedAt: string;
  // Populated on read
  agent?: {
    id: string;
    name: string;
    type: string;
  } | null;
}

export interface ActivityAgentCreateDto {
  activityType: string;
  agentId: string | null;
  scopeLevel: ScopeLevel;
  scopeId?: string;
}

export interface ActivityAgentUpdateDto {
  agentId: string | null;
}

export interface ActivityAgentFilter {
  activityType?: string;
  scopeLevel?: ScopeLevel;
  scopeId?: string;
  agentId?: string;
}
```

```typescript
// src/types/agent.ts

export type AgentType = 'claude_code' | 'local_llm' | 'human' | 'null';

export interface Agent {
  id: string;
  name: string;
  type: AgentType;
  description: string | null;
  modelName: string | null;     // e.g. 'claude-sonnet-4-20250514'
  temperature: number | null;
  maxTokens: number | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgentCreateDto {
  name: string;
  type: AgentType;
  description?: string;
  modelName?: string;
  temperature?: number;
  maxTokens?: number;
  isActive?: boolean;
}

export interface AgentUpdateDto {
  name?: string;
  description?: string;
  modelName?: string;
  temperature?: number;
  maxTokens?: number;
  isActive?: boolean;
}
```

```typescript
// src/types/notification.ts

export type NotificationType = 'info' | 'warning' | 'error' | 'blocker';

export interface Notification {
  id: string;
  recipientUserId: string;
  type: NotificationType;
  title: string;
  message: string;
  isRead: boolean;
  changeRequestId: string | null;
  activityRecordId: string | null;
  createdAt: string;
}

export interface NotificationFilter {
  isRead?: boolean;
  type?: NotificationType;
  changeRequestId?: string;
}
```

### Standard Error Response

All error responses use this format:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [
      { "field": "body.name", "message": "Required" },
      { "field": "body.slug", "message": "Must be lowercase alphanumeric with hyphens" }
    ],
    "requestId": "a1b2c3d4-...",
    "correlationId": "e5f6g7h8-..."
  }
}
```

### Standard Success Response (Single Entity)

```json
{
  "data": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "name": "Acme Corp",
    "slug": "acme-corp",
    "description": "Enterprise client",
    "isActive": true,
    "createdAt": "2026-04-02T10:00:00.000Z",
    "updatedAt": "2026-04-02T10:00:00.000Z"
  }
}
```

### Standard Success Response (List)

```json
{
  "data": [
    { "id": "...", "name": "Acme Corp", "..." : "..." },
    { "id": "...", "name": "Globex Inc", "..." : "..." }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 42,
    "totalPages": 3
  }
}
```

---

## 5. Auth0 Integration

### JWT Verification Middleware

```typescript
// src/platform/features/middleware/auth.ts
import { Request, Response, NextFunction } from 'express';
import { expressjwt, GetVerificationKey } from 'express-jwt';
import jwksRsa from 'jwks-rsa';
import { AuthError } from '../errors/AppError';
import { AuthenticatedUser } from '../types/express';

const jwtCheck = expressjwt({
  secret: jwksRsa.expressJwtSecret({
    cache: true,
    rateLimit: true,
    jwksRequestsPerMinute: 5,
    jwksUri: `https://${process.env.AUTH0_DOMAIN}/.well-known/jwks.json`,
  }) as GetVerificationKey,
  audience: process.env.AUTH0_AUDIENCE,
  issuer: `https://${process.env.AUTH0_DOMAIN}/`,
  algorithms: ['RS256'],
});

/**
 * Extracts user context from decoded JWT and attaches to request.
 */
function extractUser(req: Request, _res: Response, next: NextFunction): void {
  const token = (req as any).auth;
  if (!token) {
    return next(new AuthError('No authentication token found'));
  }

  const user: AuthenticatedUser = {
    userId: token.sub,
    email: token[`${process.env.AUTH0_NAMESPACE}/email`] ?? '',
    roles: token[`${process.env.AUTH0_NAMESPACE}/roles`] ?? [],
    permissions: token.permissions ?? [],
  };

  (req as any).user = user;
  next();
}

export const authMiddleware = [jwtCheck, extractUser];
```

### Auth Configuration (Environment)

```bash
# .env
AUTH0_DOMAIN=your-tenant.us.auth0.com
AUTH0_AUDIENCE=https://api.rogo.local
AUTH0_NAMESPACE=https://rogo.local
AUTH0_CLIENT_ID=your-client-id
```

### RBAC — Permission Mapping

Permissions are configured in Auth0 and embedded in the JWT `permissions` claim.

| Permission | Endpoints |
|------------|-----------|
| `read:clients` | `GET /api/v1/clients`, `GET /api/v1/clients/:id` |
| `write:clients` | `POST`, `PUT`, `DELETE /api/v1/clients` |
| `read:customers` | `GET /api/v1/customers` |
| `write:customers` | `POST`, `PUT`, `DELETE /api/v1/customers` |
| `read:products` | `GET /api/v1/products` |
| `write:products` | `POST`, `PUT`, `DELETE /api/v1/products` |
| `read:projects` | `GET /api/v1/projects` |
| `write:projects` | `POST`, `PUT`, `DELETE /api/v1/projects` |
| `read:repositories` | `GET /api/v1/repositories` |
| `write:repositories` | `POST`, `PUT`, `DELETE /api/v1/repositories` |
| `read:agents` | `GET /api/v1/agents` |
| `write:agents` | `POST`, `PUT`, `DELETE /api/v1/agents` |
| `manage:activity-agents` | All `/api/v1/activity-agents` |
| `read:change-requests` | `GET /api/v1/change-requests` |
| `write:change-requests` | `POST`, `PUT /api/v1/change-requests` |
| `manage:change-requests` | `start`, `pause`, `resume`, `cancel`, `approve`, `reject` |
| `read:activity-records` | `GET /api/v1/activity-records` |
| `read:notifications` | `GET /api/v1/notifications` |
| `write:notifications` | Mark read operations |
| `admin` | Full access (superuser) |

### Permission Check Middleware

```typescript
// src/middleware/authorize.ts
import { Request, Response, NextFunction } from 'express';
import { AuthError } from '../errors/AppError';
import { TypedRequest } from '../types/express';

export function authorize(...requiredPermissions: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = (req as TypedRequest).user;

    if (!user) {
      return next(new AuthError('Authentication required'));
    }

    // Admin bypasses all checks
    if (user.permissions.includes('admin')) {
      return next();
    }

    const hasPermission = requiredPermissions.some(
      (perm) => user.permissions.includes(perm)
    );

    if (!hasPermission) {
      return next(
        new AuthError(
          `Insufficient permissions. Required: ${requiredPermissions.join(' or ')}`
        )
      );
    }

    next();
  };
}
```

Usage in routes:

```typescript
// src/routes/clients.ts (excerpt)
router.get('/', authorize('read:clients'), controller.list);
router.post('/', authorize('write:clients'), validate({ body: createClientSchema }), controller.create);
```

---

## 6. Activity Agent Assignment

### Scope Hierarchy

```
Global (default, no scopeId)
  └── Client (scopeId = client.id)
       └── Customer (scopeId = customer.id)
            └── Repository (scopeId = repository.id)
                 └── Change Request (scopeId = changeRequest.id)
```

Most specific wins. If a `developer` activity has assignments at both `global` and `repository` scope, the repository-level assignment is used.

### Resolution Algorithm

```typescript
// src/services/impl/ActivityAgentService.ts (resolve method)

async resolve(activityType: string, scope: AgentResolutionScope): Promise<ActivityAgent | null> {
  // Check scopes from most specific to least specific.
  // Return the first match found.

  const scopeChecks: Array<{ level: ScopeLevel; scopeId: string | undefined }> = [
    { level: 'change_request', scopeId: scope.changeRequestId },
    { level: 'repository',     scopeId: scope.repositoryId },
    { level: 'customer',       scopeId: scope.customerId },
    { level: 'client',         scopeId: scope.clientId },
    { level: 'global',         scopeId: undefined },
  ];

  for (const check of scopeChecks) {
    if (check.level !== 'global' && !check.scopeId) {
      continue; // Skip scopes not provided in the resolution request
    }

    const assignment = await this.repository.findByScope(
      activityType,
      check.level,
      check.scopeId ?? null,
    );

    if (assignment) {
      return assignment;
    }
  }

  return null; // No assignment found at any level
}
```

### Resolution API

```
GET /api/v1/activity-agents/resolve
  ?activityType=developer
  &changeRequestId=...    (optional)
  &repositoryId=...       (optional)
  &customerId=...         (optional)
  &clientId=...           (optional)
```

**Response:**

```json
{
  "data": {
    "id": "aa-123",
    "activityType": "developer",
    "agentId": "agent-456",
    "scopeLevel": "repository",
    "scopeId": "repo-789",
    "agent": {
      "id": "agent-456",
      "name": "Claude Code (Sonnet)",
      "type": "claude_code"
    },
    "resolvedFrom": "repository"
  }
}
```

If no assignment is found at any level, returns `404`.

### Activity Agent Repository Extension

```typescript
// src/repositories/IActivityAgentRepository.ts
import { IRepository } from './IRepository';
import {
  ActivityAgent, ActivityAgentCreateDto, ActivityAgentUpdateDto, ActivityAgentFilter, ScopeLevel,
} from '../types/activityAgent';

export interface IActivityAgentRepository
  extends IRepository<ActivityAgent, ActivityAgentCreateDto, ActivityAgentUpdateDto, ActivityAgentFilter> {

  findByScope(
    activityType: string,
    scopeLevel: ScopeLevel,
    scopeId: string | null,
  ): Promise<ActivityAgent | null>;

  findAllForActivity(activityType: string): Promise<ActivityAgent[]>;
}
```

---

## 7. Error Handling

### AppError Base Class

```typescript
// src/errors/AppError.ts

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly isOperational: boolean;
  public readonly details?: unknown;

  constructor(
    message: string,
    statusCode: number,
    code: string,
    isOperational = true,
    details?: unknown,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = isOperational;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
```

### Error Subclasses

```typescript
// src/errors/ValidationError.ts
export class ValidationError extends AppError {
  constructor(message: string, details?: Array<{ field: string; message: string }>) {
    super(message, 400, 'VALIDATION_ERROR', true, details);
  }
}

// src/errors/NotFoundError.ts
export class NotFoundError extends AppError {
  constructor(entity: string, id: string) {
    super(`${entity} not found: ${id}`, 404, 'NOT_FOUND', true);
  }
}

// src/errors/AuthError.ts
export class AuthError extends AppError {
  constructor(message = 'Unauthorized') {
    super(message, 401, 'AUTH_ERROR', true);
  }
}

// src/errors/ForbiddenError.ts
export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden') {
    super(message, 403, 'FORBIDDEN', true);
  }
}

// src/errors/ConflictError.ts
export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409, 'CONFLICT', true);
  }
}

// src/errors/BusinessRuleError.ts
export class BusinessRuleError extends AppError {
  constructor(message: string) {
    super(message, 422, 'BUSINESS_RULE_VIOLATION', true);
  }
}
```

### Global Error Handler Middleware

```typescript
// src/middleware/errorHandler.ts
import { Request, Response, NextFunction } from 'express';
import { AppError } from '../errors/AppError';
import { logger } from '../lib/logger';

export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const requestId = (req as any).requestId ?? 'unknown';
  const correlationId = (req as any).correlationId ?? 'unknown';

  if (err instanceof AppError) {
    // Operational error — expected, log at warn level
    logger.warn({
      message: err.message,
      code: err.code,
      statusCode: err.statusCode,
      details: err.details,
      requestId,
      correlationId,
      path: req.path,
      method: req.method,
    });

    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details ?? undefined,
        requestId,
        correlationId,
      },
    });
    return;
  }

  // Unexpected error — log at error level, return generic message
  logger.error({
    message: err.message,
    stack: err.stack,
    requestId,
    correlationId,
    path: req.path,
    method: req.method,
  });

  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      requestId,
      correlationId,
    },
  });
}
```

### Error Response Examples

**400 — Validation Error:**
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [
      { "field": "body.name", "message": "Required" }
    ],
    "requestId": "a1b2c3d4-...",
    "correlationId": "e5f6g7h8-..."
  }
}
```

**404 — Not Found:**
```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Client not found: 550e8400-...",
    "requestId": "a1b2c3d4-...",
    "correlationId": "e5f6g7h8-..."
  }
}
```

**409 — Conflict:**
```json
{
  "error": {
    "code": "CONFLICT",
    "message": "A client with slug 'acme-corp' already exists",
    "requestId": "a1b2c3d4-...",
    "correlationId": "e5f6g7h8-..."
  }
}
```

**422 — Business Rule Violation:**
```json
{
  "error": {
    "code": "BUSINESS_RULE_VIOLATION",
    "message": "Cannot start workflow: repository already has an active change request",
    "requestId": "a1b2c3d4-...",
    "correlationId": "e5f6g7h8-..."
  }
}
```

---

## 8. Pagination & Filtering

### Standard Query Parameters

All list endpoints accept these query parameters:

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `page` | integer | `1` | Page number (1-indexed) |
| `limit` | integer | `20` | Items per page (max 100) |
| `sort` | string | `createdAt` | Field to sort by |
| `order` | `asc` \| `desc` | `desc` | Sort direction |
| `search` | string | — | Free-text search (name, title, description) |

Entity-specific filters are additional query parameters (e.g., `?clientId=...` on customers, `?status=draft` on change requests).

### Paginated Response Envelope

```typescript
// src/types/api.ts

export interface ApiResponse<T> {
  data: T;
}

export interface PaginatedApiResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface ErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId: string;
    correlationId: string;
  };
}
```

### Pagination Helper

```typescript
// src/lib/pagination.ts

export function buildPagination(page: number, limit: number, total: number) {
  return {
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
  };
}

export function buildPrismaSkipTake(page: number, limit: number) {
  return {
    skip: (page - 1) * limit,
    take: limit,
  };
}
```

### Filtering in Repository

```typescript
// Inside ClientPrismaRepository.find():
async find(options: FindOptions<ClientFilter>): Promise<PaginatedResult<Client>> {
  const { page = 1, limit = 20 } = options.pagination ?? {};
  const { field = 'createdAt', direction = 'desc' } = options.sort ?? {};
  const filter = options.filter ?? {};

  const where: Prisma.ClientWhereInput = {
    deletedAt: null, // soft-delete filter
    ...(filter.search && {
      OR: [
        { name: { contains: filter.search, mode: 'insensitive' } },
        { slug: { contains: filter.search, mode: 'insensitive' } },
        { description: { contains: filter.search, mode: 'insensitive' } },
      ],
    }),
    ...(filter.isActive !== undefined && { isActive: filter.isActive }),
  };

  const [data, total] = await Promise.all([
    this.prisma.client.findMany({
      where,
      orderBy: { [field]: direction },
      ...buildPrismaSkipTake(page, limit),
    }),
    this.prisma.client.count({ where }),
  ]);

  return {
    data: data.map(toClientDto),
    pagination: buildPagination(page, limit, total),
  };
}
```

### Example Requests

**List clients with search and pagination:**
```
GET /api/v1/clients?search=acme&page=2&limit=10&sort=name&order=asc
```

**List customers scoped to a client:**
```
GET /api/v1/customers?clientId=550e8400-...&page=1&limit=20
```

**List change requests filtered by status:**
```
GET /api/v1/change-requests?repositoryId=...&status=draft&page=1&limit=20
```

---

## 9. Full Example: Client Entity

This section shows the complete implementation pattern for the **Client** entity. All other org structure entities (Customer, Product, Project, Repository), Agents, and Activity Agents follow the same pattern — only the types, validation schemas, and entity-specific business logic differ.

### 9.1 Types (already shown above)

See `src/types/client.ts` in Section 4.

### 9.2 Zod Schemas (already shown above)

See `src/schemas/client.schemas.ts` in Section 4.

### 9.3 Repository — Interface

```typescript
// src/repositories/IClientRepository.ts
import { IRepository } from './IRepository';
import { Client, ClientCreateDto, ClientUpdateDto, ClientFilter } from '../types/client';

export interface IClientRepository
  extends IRepository<Client, ClientCreateDto, ClientUpdateDto, ClientFilter> {
  findBySlug(slug: string): Promise<Client | null>;
}
```

### 9.4 Repository — Prisma Implementation

```typescript
// src/repositories/prisma/ClientPrismaRepository.ts
import { PrismaClient, Prisma } from '@prisma/client';
import { IClientRepository } from '../IClientRepository';
import { Client, ClientCreateDto, ClientUpdateDto, ClientFilter } from '../../types/client';
import { FindOptions, PaginatedResult } from '../IRepository';
import { buildPagination, buildPrismaSkipTake } from '../../lib/pagination';

export class ClientPrismaRepository implements IClientRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async find(options: FindOptions<ClientFilter>): Promise<PaginatedResult<Client>> {
    const { page = 1, limit = 20 } = options.pagination ?? {};
    const { field = 'createdAt', direction = 'desc' } = options.sort ?? {};
    const filter = options.filter ?? {};

    const where: Prisma.ClientWhereInput = {
      deletedAt: null,
      ...(filter.search && {
        OR: [
          { name: { contains: filter.search, mode: 'insensitive' } },
          { slug: { contains: filter.search, mode: 'insensitive' } },
        ],
      }),
      ...(filter.isActive !== undefined && { isActive: filter.isActive }),
    };

    const [data, total] = await Promise.all([
      this.prisma.client.findMany({
        where,
        orderBy: { [field]: direction },
        ...buildPrismaSkipTake(page, limit),
      }),
      this.prisma.client.count({ where }),
    ]);

    return {
      data: data.map(this.toDto),
      pagination: buildPagination(page, limit, total),
    };
  }

  async findById(id: string): Promise<Client | null> {
    const record = await this.prisma.client.findFirst({
      where: { id, deletedAt: null },
    });
    return record ? this.toDto(record) : null;
  }

  async findBySlug(slug: string): Promise<Client | null> {
    const record = await this.prisma.client.findFirst({
      where: { slug, deletedAt: null },
    });
    return record ? this.toDto(record) : null;
  }

  async create(data: ClientCreateDto): Promise<Client> {
    const record = await this.prisma.client.create({
      data: {
        name: data.name,
        slug: data.slug,
        description: data.description ?? null,
        isActive: data.isActive ?? true,
      },
    });
    return this.toDto(record);
  }

  async update(id: string, data: ClientUpdateDto): Promise<Client> {
    const record = await this.prisma.client.update({
      where: { id },
      data,
    });
    return this.toDto(record);
  }

  async delete(id: string): Promise<void> {
    // Soft delete
    await this.prisma.client.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  async exists(id: string): Promise<boolean> {
    const count = await this.prisma.client.count({
      where: { id, deletedAt: null },
    });
    return count > 0;
  }

  private toDto(record: any): Client {
    return {
      id: record.id,
      name: record.name,
      slug: record.slug,
      description: record.description,
      isActive: record.isActive,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
```

### 9.5 Service

```typescript
// src/services/impl/ClientService.ts
import { IClientService } from '../IClientService';
import { IClientRepository } from '../../repositories/IClientRepository';
import { Client, ClientCreateDto, ClientUpdateDto, ClientFilter } from '../../types/client';
import { FindOptions, PaginatedResult } from '../../repositories/IRepository';
import { NotFoundError } from '../../errors/NotFoundError';
import { ConflictError } from '../../errors/ConflictError';

export class ClientService implements IClientService {
  constructor(private readonly clientRepository: IClientRepository) {}

  async list(options: FindOptions<ClientFilter>): Promise<PaginatedResult<Client>> {
    return this.clientRepository.find(options);
  }

  async getById(id: string): Promise<Client> {
    const client = await this.clientRepository.findById(id);
    if (!client) {
      throw new NotFoundError('Client', id);
    }
    return client;
  }

  async create(dto: ClientCreateDto): Promise<Client> {
    // Business rule: slug must be unique
    const existing = await this.clientRepository.findBySlug(dto.slug);
    if (existing) {
      throw new ConflictError(`A client with slug '${dto.slug}' already exists`);
    }
    return this.clientRepository.create(dto);
  }

  async update(id: string, dto: ClientUpdateDto): Promise<Client> {
    // Verify exists
    const existing = await this.clientRepository.findById(id);
    if (!existing) {
      throw new NotFoundError('Client', id);
    }

    // If slug is being changed, check uniqueness
    if (dto.slug && dto.slug !== existing.slug) {
      const slugConflict = await this.clientRepository.findBySlug(dto.slug);
      if (slugConflict) {
        throw new ConflictError(`A client with slug '${dto.slug}' already exists`);
      }
    }

    return this.clientRepository.update(id, dto);
  }

  async remove(id: string): Promise<void> {
    const existing = await this.clientRepository.findById(id);
    if (!existing) {
      throw new NotFoundError('Client', id);
    }
    await this.clientRepository.delete(id);
  }
}
```

### 9.6 Controller

```typescript
// src/controllers/ClientController.ts
import { Response, NextFunction } from 'express';
import { IClientService } from '../services/IClientService';
import { TypedRequest } from '../types/express';
import { ClientCreateDto, ClientUpdateDto, ClientFilter } from '../types/client';

export class ClientController {
  constructor(private readonly clientService: IClientService) {
    // Bind methods to preserve `this` context when used as route handlers
    this.list = this.list.bind(this);
    this.getById = this.getById.bind(this);
    this.create = this.create.bind(this);
    this.update = this.update.bind(this);
    this.remove = this.remove.bind(this);
  }

  async list(
    req: TypedRequest<unknown, ClientFilter & { page?: string; limit?: string; sort?: string; order?: string }>,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const { page, limit, sort, order, ...filter } = req.query;
      const result = await this.clientService.list({
        filter,
        pagination: {
          page: Number(page) || 1,
          limit: Number(limit) || 20,
        },
        sort: sort ? {
          field: sort,
          direction: (order as 'asc' | 'desc') ?? 'desc',
        } : undefined,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }

  async getById(
    req: TypedRequest<unknown, unknown, { id: string }>,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const client = await this.clientService.getById(req.params.id);
      res.json({ data: client });
    } catch (err) {
      next(err);
    }
  }

  async create(
    req: TypedRequest<ClientCreateDto>,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const client = await this.clientService.create(req.body);
      res.status(201).json({ data: client });
    } catch (err) {
      next(err);
    }
  }

  async update(
    req: TypedRequest<ClientUpdateDto, unknown, { id: string }>,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const client = await this.clientService.update(req.params.id, req.body);
      res.json({ data: client });
    } catch (err) {
      next(err);
    }
  }

  async remove(
    req: TypedRequest<unknown, unknown, { id: string }>,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      await this.clientService.remove(req.params.id);
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  }
}
```

### 9.7 Routes

```typescript
// src/routes/clients.ts
import { Router } from 'express';
import { authorize } from '../middleware/authorize';
import { validate } from '../middleware/validate';
import {
  createClientSchema,
  updateClientSchema,
  clientFilterSchema,
  idParamSchema,
} from '../schemas/client.schemas';

// Controller injected from container — see createRoutes() below
export function createClientRouter(controller: ClientController): Router {
  const router = Router();

  router.get(
    '/',
    authorize('read:clients'),
    validate({ query: clientFilterSchema }),
    controller.list,
  );

  router.get(
    '/:id',
    authorize('read:clients'),
    validate({ params: idParamSchema }),
    controller.getById,
  );

  router.post(
    '/',
    authorize('write:clients'),
    validate({ body: createClientSchema }),
    controller.create,
  );

  router.put(
    '/:id',
    authorize('write:clients'),
    validate({ params: idParamSchema, body: updateClientSchema }),
    controller.update,
  );

  router.delete(
    '/:id',
    authorize('write:clients'),
    validate({ params: idParamSchema }),
    controller.remove,
  );

  return router;
}
```

### 9.8 Example Request/Response Flows

**Create Client:**

```
POST /api/v1/clients
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "name": "Acme Corp",
  "slug": "acme-corp",
  "description": "Enterprise client"
}
```

```
201 Created
X-Request-Id: 7f3b1a2c-...
X-Correlation-Id: d4e5f6a7-...

{
  "data": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "name": "Acme Corp",
    "slug": "acme-corp",
    "description": "Enterprise client",
    "isActive": true,
    "createdAt": "2026-04-02T10:00:00.000Z",
    "updatedAt": "2026-04-02T10:00:00.000Z"
  }
}
```

**List Clients (paginated, filtered):**

```
GET /api/v1/clients?search=acme&page=1&limit=10&sort=name&order=asc
Authorization: Bearer <jwt>
```

```
200 OK

{
  "data": [
    {
      "id": "550e8400-...",
      "name": "Acme Corp",
      "slug": "acme-corp",
      "description": "Enterprise client",
      "isActive": true,
      "createdAt": "2026-04-02T10:00:00.000Z",
      "updatedAt": "2026-04-02T10:00:00.000Z"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 10,
    "total": 1,
    "totalPages": 1
  }
}
```

**Update Client:**

```
PUT /api/v1/clients/550e8400-...
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "description": "Updated description"
}
```

```
200 OK

{
  "data": {
    "id": "550e8400-...",
    "name": "Acme Corp",
    "slug": "acme-corp",
    "description": "Updated description",
    "isActive": true,
    "createdAt": "2026-04-02T10:00:00.000Z",
    "updatedAt": "2026-04-02T11:30:00.000Z"
  }
}
```

**Delete Client:**

```
DELETE /api/v1/clients/550e8400-...
Authorization: Bearer <jwt>
```

```
204 No Content
```

**Validation Error:**

```
POST /api/v1/clients
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "slug": "INVALID SLUG!"
}
```

```
400 Bad Request

{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [
      { "field": "body.name", "message": "Required" },
      { "field": "body.slug", "message": "Must be lowercase alphanumeric with hyphens" }
    ],
    "requestId": "7f3b1a2c-...",
    "correlationId": "d4e5f6a7-..."
  }
}
```

**Conflict Error:**

```
POST /api/v1/clients
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "name": "Another Acme",
  "slug": "acme-corp"
}
```

```
409 Conflict

{
  "error": {
    "code": "CONFLICT",
    "message": "A client with slug 'acme-corp' already exists",
    "requestId": "...",
    "correlationId": "..."
  }
}
```

---

## SOLID Principles — How They Apply

| Principle | How It's Applied |
|-----------|-----------------|
| **SRP** | Routes handle HTTP routing only. Controllers handle request/response mapping only. Services handle business logic only. Repositories handle data access only. Validation middleware handles input validation only. Error handler handles error formatting only. |
| **OCP** | Adding a new entity (e.g., `Team`) requires adding new files (types, schema, repository, service, controller, route) — no existing files are modified. The base interfaces (`IRepository`, `IEntityService`) remain unchanged. |
| **LSP** | Any `IRepository<Client, ...>` implementation is substitutable. `ClientPrismaRepository` today, `ClientDrizzleRepository` tomorrow — the service never knows or cares. Same for `IEntityService` implementations. |
| **ISP** | `IClientService` exposes only CRUD operations. `IClientRepository` exposes only data access. Controllers never see Prisma types. Repositories never see Express types. The `IChangeRequestService` adds workflow methods (`start`, `pause`, etc.) separately from base CRUD. |
| **DIP** | Controllers depend on `IClientService` (interface), not `ClientService` (class). Services depend on `IClientRepository` (interface), not `ClientPrismaRepository` (class). The composition root (`container.ts`) is the only place that knows about concrete implementations. |

---

## File Structure Summary

```
src/
├── server.ts                          # Express bootstrap
├── container.ts                       # DI composition root
│
├── types/
│   ├── express.d.ts                   # AuthenticatedUser, TypedRequest
│   ├── api.ts                         # ApiResponse, PaginatedApiResponse, ErrorResponse
│   ├── client.ts                      # Client, ClientCreateDto, ClientUpdateDto, ClientFilter
│   ├── customer.ts                    # Customer types (scoped to Client)
│   ├── product.ts                     # Product types (scoped to Customer)
│   ├── project.ts                     # Project types (scoped to Product)
│   ├── repository.ts                  # Repository types (scoped to Project)
│   ├── agent.ts                       # Agent, AgentCreateDto, AgentUpdateDto
│   ├── activityAgent.ts              # ActivityAgent types + ScopeLevel
│   ├── changeRequest.ts              # ChangeRequest types + ChangeRequestStatus
│   ├── activityRecord.ts             # ActivityRecord types (read-only)
│   └── notification.ts               # Notification types
│
├── schemas/
│   ├── client.schemas.ts             # Zod schemas for Client
│   ├── customer.schemas.ts
│   ├── product.schemas.ts
│   ├── project.schemas.ts
│   ├── repository.schemas.ts
│   ├── agent.schemas.ts
│   ├── activityAgent.schemas.ts
│   ├── changeRequest.schemas.ts
│   └── common.schemas.ts             # idParamSchema, pagination schemas
│
├── middleware/
│   ├── auth.ts                        # Auth0 JWT verification + user extraction
│   ├── authorize.ts                   # Permission check
│   ├── requestId.ts                   # X-Request-Id generation
│   ├── correlationId.ts              # X-Correlation-Id propagation
│   ├── validate.ts                    # Zod validation middleware
│   └── errorHandler.ts               # Global error handler
│
├── errors/
│   ├── AppError.ts                    # Base error class
│   ├── ValidationError.ts
│   ├── NotFoundError.ts
│   ├── AuthError.ts
│   ├── ForbiddenError.ts
│   ├── ConflictError.ts
│   └── BusinessRuleError.ts
│
├── repositories/
│   ├── IRepository.ts                 # Base repository interface
│   ├── IClientRepository.ts           # Client-specific (adds findBySlug)
│   ├── ICustomerRepository.ts
│   ├── IProductRepository.ts
│   ├── IProjectRepository.ts
│   ├── IRepositoryRepository.ts       # (the entity, not the pattern)
│   ├── IAgentRepository.ts
│   ├── IActivityAgentRepository.ts    # Adds findByScope, findAllForActivity
│   ├── IChangeRequestRepository.ts
│   ├── IActivityRecordRepository.ts   # Read-only
│   ├── INotificationRepository.ts
│   └── prisma/
│       ├── ClientPrismaRepository.ts
│       ├── CustomerPrismaRepository.ts
│       ├── ProductPrismaRepository.ts
│       ├── ProjectPrismaRepository.ts
│       ├── RepositoryPrismaRepository.ts
│       ├── AgentPrismaRepository.ts
│       ├── ActivityAgentPrismaRepository.ts
│       ├── ChangeRequestPrismaRepository.ts
│       ├── ActivityRecordPrismaRepository.ts
│       └── NotificationPrismaRepository.ts
│
├── services/
│   ├── IEntityService.ts              # Base service interface
│   ├── IClientService.ts
│   ├── ICustomerService.ts
│   ├── IProductService.ts
│   ├── IProjectService.ts
│   ├── IRepositoryService.ts
│   ├── IAgentService.ts
│   ├── IActivityAgentService.ts       # Adds resolve()
│   ├── IChangeRequestService.ts       # Adds start/pause/resume/cancel/approve/reject
│   ├── IActivityRecordService.ts      # Read-only (list, getById)
│   ├── INotificationService.ts        # list, markRead, markAllRead
│   └── impl/
│       ├── ClientService.ts
│       ├── CustomerService.ts
│       ├── ProductService.ts
│       ├── ProjectService.ts
│       ├── RepositoryService.ts
│       ├── AgentService.ts
│       ├── ActivityAgentService.ts
│       ├── ChangeRequestService.ts
│       ├── ActivityRecordService.ts
│       └── NotificationService.ts
│
├── controllers/
│   ├── ClientController.ts
│   ├── CustomerController.ts
│   ├── ProductController.ts
│   ├── ProjectController.ts
│   ├── RepositoryController.ts
│   ├── AgentController.ts
│   ├── ActivityAgentController.ts
│   ├── ChangeRequestController.ts
│   ├── ActivityRecordController.ts
│   └── NotificationController.ts
│
├── routes/
│   ├── index.ts                       # Mounts all sub-routers
│   ├── health.ts                      # GET /health (no auth)
│   ├── clients.ts
│   ├── customers.ts
│   ├── products.ts
│   ├── projects.ts
│   ├── repositories.ts
│   ├── agents.ts
│   ├── activityAgents.ts
│   ├── changeRequests.ts
│   ├── activityRecords.ts
│   └── notifications.ts
│
└── lib/
    ├── logger.ts                      # Structured JSON logger
    └── pagination.ts                  # buildPagination, buildPrismaSkipTake
```

---

## Health Endpoint

```typescript
// src/routes/health.ts
import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';

export function createHealthRouter(prisma: PrismaClient, redis: Redis): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response) => {
    const checks: Record<string, { status: string; latencyMs?: number }> = {};

    // Database
    try {
      const start = Date.now();
      await prisma.$queryRaw`SELECT 1`;
      checks.database = { status: 'healthy', latencyMs: Date.now() - start };
    } catch {
      checks.database = { status: 'unhealthy' };
    }

    // Redis
    try {
      const start = Date.now();
      await redis.ping();
      checks.redis = { status: 'healthy', latencyMs: Date.now() - start };
    } catch {
      checks.redis = { status: 'unhealthy' };
    }

    // Temporal — basic TCP check or client connection status
    // (implementation depends on Temporal client setup)
    checks.temporal = { status: 'healthy' }; // placeholder

    const allHealthy = Object.values(checks).every((c) => c.status === 'healthy');

    res.status(allHealthy ? 200 : 503).json({
      status: allHealthy ? 'healthy' : 'degraded',
      timestamp: new Date().toISOString(),
      checks,
    });
  });

  return router;
}
```

**Response (healthy):**
```json
{
  "status": "healthy",
  "timestamp": "2026-04-02T10:00:00.000Z",
  "checks": {
    "database": { "status": "healthy", "latencyMs": 2 },
    "redis": { "status": "healthy", "latencyMs": 1 },
    "temporal": { "status": "healthy" }
  }
}
```

---

## Notes for Other Entities

All org-structure entities (Customer, Product, Project, Repository) follow the exact same pattern as Client above. The differences are:

| Entity | Scoping | Unique constraint | Extra fields |
|--------|---------|-------------------|--------------|
| **Customer** | `clientId` required on create and list filter | `slug` unique per client | `clientId` |
| **Product** | `customerId` required on create and list filter | `slug` unique per customer | `customerId` |
| **Project** | `productId` required on create and list filter | `slug` unique per product | `productId` |
| **Repository** | `projectId` required on create and list filter | `slug` unique per project, `gitUrl` globally unique | `projectId`, `gitUrl`, `defaultBranch`, `repoType` |
| **Agent** | No scoping (global) | `name` unique | `type`, `modelName`, `temperature`, `maxTokens` |

The **scoped entities** (Customer through Repository) validate that the parent entity exists before creation — this is a business rule enforced in the service layer, not the database constraint alone.

**Change Request** is special — it has workflow action endpoints (`start`, `pause`, `resume`, etc.) in addition to standard CRUD. The `ChangeRequestService` coordinates with Temporal for workflow operations but that integration is covered in the workflow design document, not here. The API layer simply delegates.

**Activity Records** and **Notifications** are read-only from the API perspective (they are created by the system during workflow execution).
