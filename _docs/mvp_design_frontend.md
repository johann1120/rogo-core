# Rogo MVP v1 — Frontend Design

**Version**: 0.1  
**Date**: April 2, 2026  
**Scope**: Next.js web application, all views, real-time integration, Auth0

---

## Table of Contents

1. [Tech Stack](#1-tech-stack)
2. [Next.js App Structure](#2-nextjs-app-structure)
3. [Auth0 Integration](#3-auth0-integration)
4. [API Client & State Management](#4-api-client--state-management)
5. [Page Structure & Routing](#5-page-structure--routing)
6. [CR Creation Form](#6-cr-creation-form)
7. [CR Detail — Workflow Visualization](#7-cr-detail--workflow-visualization)
8. [Agent Assignment View](#8-agent-assignment-view)
9. [Entity Management Views](#9-entity-management-views)
10. [Agent Management](#10-agent-management)
11. [Notifications](#11-notifications)
12. [Shared Components](#12-shared-components)
13. [Real-time Integration](#13-real-time-integration)
14. [TypeScript Interfaces](#14-typescript-interfaces)
15. [Component Hierarchy](#15-component-hierarchy)
16. [SOLID Compliance](#16-solid-compliance)

---

## 1. Tech Stack

| Technology | Purpose |
|-----------|---------|
| **Next.js 14+** (App Router) | Framework, SSR/SSG, routing, middleware |
| **Tailwind CSS** | Utility-first styling |
| **shadcn/ui** (Radix primitives) | Component library — accessible, composable |
| **Framer Motion** | Animations — workflow node pulse, transitions |
| **Socket.io Client** | Real-time events from API server |
| **@auth0/nextjs-auth0** | Authentication — login, logout, session, protected routes |
| **@tanstack/react-query** | Server state management — caching, refetching, optimistic updates |
| **React Context** | UI state — sidebar open/closed, active filters, theme |
| **react-markdown** / **@uiw/react-md-editor** | Markdown editor for CR requirements |
| **TypeScript** (strict) | Type safety throughout |

### Dev Tooling

| Tool | Purpose |
|------|---------|
| ESLint | Strict config, no warnings |
| Prettier | Formatting |
| TypeScript strict mode | No `any` |

---

## 2. Next.js App Structure

### Directory Layout

```
src/
├── app/                              # Next.js App Router
│   ├── layout.tsx                    # Root layout (Auth0Provider, QueryProvider, SocketProvider)
│   ├── page.tsx                      # Redirect to /change-requests
│   ├── login/
│   │   └── page.tsx                  # Login page
│   ├── change-requests/
│   │   ├── layout.tsx                # CR section layout
│   │   ├── page.tsx                  # CR list
│   │   ├── new/
│   │   │   └── page.tsx              # CR creation form
│   │   └── [id]/
│   │       ├── layout.tsx            # CR detail layout (loads CR data, Socket room join)
│   │       ├── page.tsx              # CR detail — workflow visualization
│   │       └── agents/
│   │           └── page.tsx          # Agent assignment view
│   ├── entities/
│   │   ├── layout.tsx                # Entity section layout
│   │   ├── clients/
│   │   │   ├── page.tsx              # Client list
│   │   │   └── [id]/
│   │   │       └── page.tsx          # Client detail (with nested customers)
│   │   ├── customers/
│   │   │   ├── page.tsx              # Customer list
│   │   │   └── [id]/
│   │   │       └── page.tsx          # Customer detail (with nested products)
│   │   ├── products/
│   │   │   ├── page.tsx              # Product list
│   │   │   └── [id]/
│   │   │       └── page.tsx          # Product detail (with nested projects)
│   │   ├── projects/
│   │   │   ├── page.tsx              # Project list
│   │   │   └── [id]/
│   │   │       └── page.tsx          # Project detail (with nested repos)
│   │   └── repositories/
│   │       ├── page.tsx              # Repository list
│   │       └── [id]/
│   │           └── page.tsx          # Repository detail
│   ├── agents/
│   │   └── page.tsx                  # Agent management
│   ├── notifications/
│   │   └── page.tsx                  # Notification list
│   └── api/
│       └── auth/
│           └── [...auth0]/
│               └── route.ts          # Auth0 route handler
├── components/
│   ├── layout/
│   │   ├── PageLayout.tsx            # Consistent page wrapper
│   │   ├── AppShell.tsx              # App shell (sidebar + header + content)
│   │   ├── Sidebar.tsx               # Navigation sidebar
│   │   ├── Header.tsx                # Top header bar
│   │   └── Breadcrumbs.tsx           # Breadcrumb navigation
│   ├── workflow/
│   │   ├── WorkflowDiagram.tsx       # Shared workflow visualization (SRP)
│   │   ├── ActivityNode.tsx          # Single node in the diagram
│   │   ├── PhaseGroup.tsx            # Expandable phase container
│   │   ├── ActivityDetailPanel.tsx   # Side panel for activity details
│   │   └── ConnectionLine.tsx        # SVG/CSS line connecting nodes
│   ├── entities/
│   │   ├── EntityTable.tsx           # Reusable data table (OCP)
│   │   ├── EntityForm.tsx            # Base form wrapper
│   │   ├── EntityDeleteDialog.tsx    # Delete confirmation
│   │   └── EntityBreadcrumbs.tsx     # Hierarchy breadcrumbs
│   ├── cr/
│   │   ├── CRList.tsx                # CR list with filters
│   │   ├── CRCreateForm.tsx          # CR creation form
│   │   ├── CRStatusBadge.tsx         # CR state badge
│   │   └── CRCard.tsx                # CR summary card
│   ├── agents/
│   │   ├── AgentBadge.tsx            # Agent type + name indicator
│   │   ├── AgentSelector.tsx         # Agent dropdown selector
│   │   └── AgentScopeIndicator.tsx   # Override level badge
│   ├── notifications/
│   │   ├── NotificationBell.tsx      # Header bell with unread count
│   │   ├── NotificationList.tsx      # Full notification list
│   │   └── NotificationItem.tsx      # Single notification row
│   ├── shared/
│   │   ├── StatusBadge.tsx           # Generic status indicator
│   │   ├── LoadingSpinner.tsx        # Loading state
│   │   ├── ErrorBoundary.tsx         # Error boundary wrapper
│   │   ├── EmptyState.tsx            # Empty state placeholder
│   │   ├── ConfirmDialog.tsx         # Generic confirmation dialog
│   │   └── Toast.tsx                 # Toast notification
│   └── ui/                           # shadcn/ui generated components
│       ├── button.tsx
│       ├── input.tsx
│       ├── select.tsx
│       ├── dialog.tsx
│       ├── dropdown-menu.tsx
│       ├── table.tsx
│       ├── badge.tsx
│       ├── card.tsx
│       ├── tabs.tsx
│       ├── tooltip.tsx
│       └── ... (other shadcn primitives)
├── hooks/
│   ├── useSocket.ts                  # Socket.io connection hook
│   ├── useChangeRequest.ts           # CR data hook (React Query)
│   ├── useChangeRequests.ts          # CR list hook
│   ├── useWorkflowActivities.ts      # Activity records for a CR
│   ├── useActivityAgents.ts          # Agent assignments for a CR
│   ├── useEntities.ts                # Generic CRUD hooks factory
│   ├── useAgents.ts                  # Agent management hooks
│   ├── useNotifications.ts           # Notification hooks
│   └── useAuth.ts                    # Auth0 session hook wrapper
├── lib/
│   ├── api-client.ts                 # Typed HTTP client
│   ├── socket-client.ts              # Socket.io client singleton
│   ├── query-client.ts               # React Query client config
│   └── utils.ts                      # Utility functions
├── providers/
│   ├── AuthProvider.tsx              # Auth0 UserProvider wrapper
│   ├── QueryProvider.tsx             # React Query provider
│   ├── SocketProvider.tsx            # Socket.io context provider
│   └── ToastProvider.tsx             # Toast notification context
└── types/
    ├── api.ts                        # API request/response types
    ├── entities.ts                   # Entity interfaces
    ├── workflow.ts                   # Workflow/activity types
    ├── agents.ts                     # Agent types
    ├── notifications.ts              # Notification types
    └── socket.ts                     # Socket event types
```

### Layout Hierarchy

```
RootLayout (Auth0Provider → QueryProvider → SocketProvider → ToastProvider)
 ├── /login — standalone (no AppShell)
 └── AppShell (Sidebar + Header + Breadcrumbs + content area)
      ├── /change-requests — CRLayout
      │    ├── /change-requests (list)
      │    ├── /change-requests/new (create form)
      │    └── /change-requests/[id] — CRDetailLayout (loads CR, joins Socket room)
      │         ├── /change-requests/[id] (workflow viz)
      │         └── /change-requests/[id]/agents (agent assignment)
      ├── /entities — EntityLayout
      │    ├── /entities/clients
      │    ├── /entities/customers
      │    ├── /entities/products
      │    ├── /entities/projects
      │    └── /entities/repositories
      ├── /agents
      └── /notifications
```

### Root Layout

```tsx
// src/app/layout.tsx
// Wraps the entire app with all required providers.
// Auth0 handles session hydration server-side.

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>
          <QueryProvider>
            <SocketProvider>
              <ToastProvider>
                {children}
              </ToastProvider>
            </SocketProvider>
          </QueryProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
```

---

## 3. Auth0 Integration

### Setup

Uses `@auth0/nextjs-auth0` v3+ (App Router compatible).

**Environment variables:**
```env
AUTH0_SECRET=<random 32+ char string>
AUTH0_BASE_URL=http://localhost:3000
AUTH0_ISSUER_BASE_URL=https://<tenant>.auth0.com
AUTH0_CLIENT_ID=<client_id>
AUTH0_CLIENT_SECRET=<client_secret>
AUTH0_AUDIENCE=https://api.rogo.local
```

### Route Handler

```typescript
// src/app/api/auth/[...auth0]/route.ts
import { handleAuth } from '@auth0/nextjs-auth0';
export const GET = handleAuth();
```

This provides:
- `/api/auth/login` — redirect to Auth0 login
- `/api/auth/logout` — clear session and redirect to Auth0 logout
- `/api/auth/callback` — handle Auth0 callback
- `/api/auth/me` — return session user

### Middleware — Protected Routes

```typescript
// src/middleware.ts
import { withMiddlewareAuthRequired } from '@auth0/nextjs-auth0/edge';

export default withMiddlewareAuthRequired();

export const config = {
  matcher: [
    // Protect everything except /login and /api/auth
    '/((?!login|api/auth|_next/static|_next/image|favicon.ico).*)',
  ],
};
```

### Auth Provider

```typescript
// src/providers/AuthProvider.tsx
'use client';
import { UserProvider } from '@auth0/nextjs-auth0/client';

export function AuthProvider({ children }: { children: React.ReactNode }) {
  return <UserProvider>{children}</UserProvider>;
}
```

### useAuth Hook

```typescript
// src/hooks/useAuth.ts
import { useUser } from '@auth0/nextjs-auth0/client';

export function useAuth() {
  const { user, isLoading, error } = useUser();

  return {
    user,
    isLoading,
    isAuthenticated: !!user,
    error,
    loginUrl: '/api/auth/login',
    logoutUrl: '/api/auth/logout',
  };
}
```

### Login Page

```
┌──────────────────────────────────────────────────────────┐
│                                                          │
│                     ┌────────────┐                       │
│                     │  Rogo Logo  │                       │
│                     └────────────┘                       │
│                                                          │
│            AI-Orchestrated Development Framework         │
│                                                          │
│                 ┌──────────────────┐                     │
│                 │  Log In with SSO │                     │
│                 └──────────────────┘                     │
│                                                          │
└──────────────────────────────────────────────────────────┘
```

Simple landing page with a single "Log In" button that redirects to Auth0 Universal Login. No custom email/password form — Auth0 handles all credential UI.

---

## 4. API Client & State Management

### API Client

Typed HTTP client wrapping `fetch`. All requests include Auth0 session cookie (same-origin) or access token (if calling external API server).

```typescript
// src/lib/api-client.ts

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';

interface ApiClientOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  params?: Record<string, string | number | boolean | undefined>;
}

class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function apiClient<T>(endpoint: string, options: ApiClientOptions = {}): Promise<T> {
  const { method = 'GET', body, params } = options;

  const url = new URL(`${API_BASE}${endpoint}`);
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined) url.searchParams.set(key, String(value));
    });
  }

  const response = await fetch(url.toString(), {
    method,
    headers: {
      'Content-Type': 'application/json',
    },
    credentials: 'include', // Send Auth0 session cookie
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ code: 'UNKNOWN', message: response.statusText }));
    throw new ApiError(response.status, error.code, error.message);
  }

  if (response.status === 204) return undefined as T;
  return response.json();
}

export const api = {
  get: <T>(endpoint: string, params?: Record<string, string | number | boolean | undefined>) =>
    apiClient<T>(endpoint, { params }),
  post: <T>(endpoint: string, body: unknown) =>
    apiClient<T>(endpoint, { method: 'POST', body }),
  put: <T>(endpoint: string, body: unknown) =>
    apiClient<T>(endpoint, { method: 'PUT', body }),
  patch: <T>(endpoint: string, body: unknown) =>
    apiClient<T>(endpoint, { method: 'PATCH', body }),
  delete: <T>(endpoint: string) =>
    apiClient<T>(endpoint, { method: 'DELETE' }),
};
```

### React Query Setup

```typescript
// src/lib/query-client.ts
import { QueryClient } from '@tanstack/react-query';

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,       // 30s before refetch
        retry: 2,
        refetchOnWindowFocus: true,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}
```

### React Query Hooks Pattern

Each domain has its own hooks file. All follow the same pattern:

```typescript
// src/hooks/useChangeRequests.ts
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import type { ChangeRequest, CreateChangeRequestInput, PaginatedResponse } from '@/types/api';

const CR_KEYS = {
  all: ['change-requests'] as const,
  list: (filters: CRFilters) => [...CR_KEYS.all, 'list', filters] as const,
  detail: (id: string) => [...CR_KEYS.all, 'detail', id] as const,
};

export function useChangeRequests(filters: CRFilters = {}) {
  return useQuery({
    queryKey: CR_KEYS.list(filters),
    queryFn: () => api.get<PaginatedResponse<ChangeRequest>>('/change-requests', filters),
  });
}

export function useChangeRequest(id: string) {
  return useQuery({
    queryKey: CR_KEYS.detail(id),
    queryFn: () => api.get<ChangeRequest>(`/change-requests/${id}`),
    enabled: !!id,
  });
}

export function useCreateChangeRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateChangeRequestInput) =>
      api.post<ChangeRequest>('/change-requests', input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: CR_KEYS.all });
    },
  });
}

export function useStartWorkflow(crId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<void>(`/change-requests/${crId}/start`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: CR_KEYS.detail(crId) });
    },
  });
}

export function usePauseWorkflow(crId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<void>(`/change-requests/${crId}/pause`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: CR_KEYS.detail(crId) });
    },
  });
}

export function useResumeWorkflow(crId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<void>(`/change-requests/${crId}/resume`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: CR_KEYS.detail(crId) });
    },
  });
}
```

### Generic Entity Hooks Factory

For entity CRUD, a factory avoids duplicating hooks for every entity type:

```typescript
// src/hooks/useEntities.ts
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import type { PaginatedResponse } from '@/types/api';

export function createEntityHooks<T, CreateInput, UpdateInput = Partial<CreateInput>>(
  entityName: string,
  basePath: string,
) {
  const KEYS = {
    all: [entityName] as const,
    list: (params?: Record<string, unknown>) => [...KEYS.all, 'list', params] as const,
    detail: (id: string) => [...KEYS.all, 'detail', id] as const,
  };

  function useList(params?: Record<string, string | number | boolean | undefined>) {
    return useQuery({
      queryKey: KEYS.list(params),
      queryFn: () => api.get<PaginatedResponse<T>>(basePath, params),
    });
  }

  function useDetail(id: string) {
    return useQuery({
      queryKey: KEYS.detail(id),
      queryFn: () => api.get<T>(`${basePath}/${id}`),
      enabled: !!id,
    });
  }

  function useCreate() {
    const qc = useQueryClient();
    return useMutation({
      mutationFn: (input: CreateInput) => api.post<T>(basePath, input),
      onSuccess: () => qc.invalidateQueries({ queryKey: KEYS.all }),
    });
  }

  function useUpdate(id: string) {
    const qc = useQueryClient();
    return useMutation({
      mutationFn: (input: UpdateInput) => api.put<T>(`${basePath}/${id}`, input),
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: KEYS.detail(id) });
        qc.invalidateQueries({ queryKey: KEYS.all });
      },
    });
  }

  function useDelete() {
    const qc = useQueryClient();
    return useMutation({
      mutationFn: (id: string) => api.delete<void>(`${basePath}/${id}`),
      onSuccess: () => qc.invalidateQueries({ queryKey: KEYS.all }),
    });
  }

  return { useList, useDetail, useCreate, useUpdate, useDelete, KEYS };
}

// Usage:
// const clientHooks = createEntityHooks<Client, CreateClientInput>('clients', '/clients');
// const { useList: useClients, useDetail: useClient, useCreate: useCreateClient } = clientHooks;
```

### UI State — React Context

For non-server state (sidebar, filters, preferences), lightweight React Context:

```typescript
// src/providers/UIStateProvider.tsx
'use client';
import { createContext, useContext, useState, type ReactNode } from 'react';

interface UIState {
  sidebarOpen: boolean;
  toggleSidebar: () => void;
}

const UIStateContext = createContext<UIState | null>(null);

export function UIStateProvider({ children }: { children: ReactNode }) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  return (
    <UIStateContext.Provider value={{
      sidebarOpen,
      toggleSidebar: () => setSidebarOpen((prev) => !prev),
    }}>
      {children}
    </UIStateContext.Provider>
  );
}

export function useUIState() {
  const ctx = useContext(UIStateContext);
  if (!ctx) throw new Error('useUIState must be used within UIStateProvider');
  return ctx;
}
```

---

## 5. Page Structure & Routing

### Route Map

| Route | Page | Description |
|-------|------|-------------|
| `/` | Redirect | Redirects to `/change-requests` |
| `/login` | LoginPage | Auth0 login entry point |
| `/change-requests` | CRListPage | CR list with filtering, sorting |
| `/change-requests/new` | CRCreatePage | CR creation form |
| `/change-requests/:id` | CRDetailPage | Workflow visualization (demo centerpiece) |
| `/change-requests/:id/agents` | AgentAssignmentPage | Agent assignment per activity |
| `/entities/clients` | ClientListPage | Client CRUD list |
| `/entities/clients/:id` | ClientDetailPage | Client detail + nested customers |
| `/entities/customers` | CustomerListPage | Customer list |
| `/entities/customers/:id` | CustomerDetailPage | Customer detail + nested products |
| `/entities/products` | ProductListPage | Product list |
| `/entities/products/:id` | ProductDetailPage | Product detail + nested projects |
| `/entities/projects` | ProjectListPage | Project list |
| `/entities/projects/:id` | ProjectDetailPage | Project detail + nested repos |
| `/entities/repositories` | RepositoryListPage | Repository list |
| `/entities/repositories/:id` | RepositoryDetailPage | Repository detail |
| `/agents` | AgentManagementPage | Agent CRUD |
| `/notifications` | NotificationsPage | Notification list |

### Sidebar Navigation

```
┌────────────────────────┐
│  Rogo                   │
│                        │
│  WORKFLOW               │
│  ▸ Change Requests     │
│                        │
│  ENTITIES              │
│  ▸ Clients             │
│  ▸ Customers           │
│  ▸ Products            │
│  ▸ Projects            │
│  ▸ Repositories        │
│                        │
│  CONFIGURATION         │
│  ▸ Agents              │
│                        │
│  ─────────────────     │
│  ▸ Notifications       │
│  ▸ Logout              │
└────────────────────────┘
```

---

## 6. CR Creation Form

### Wireframe

```
┌──────────────────────────────────────────────────────────────┐
│  ← Back to Change Requests          New Change Request       │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  Title *                                                     │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ Add dark mode support to settings page                 │  │
│  └────────────────────────────────────────────────────────┘  │
│                                                              │
│  Description *                                               │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ Implement a dark mode toggle in user settings that     │  │
│  │ persists the preference and applies system-wide...     │  │
│  │                                                        │  │
│  └────────────────────────────────────────────────────────┘  │
│                                                              │
│  Requirements *                                              │
│  ┌─ Markdown Editor ──────────────────────────────────────┐  │
│  │ B  I  H1  H2  •  1.  ```  Preview                     │  │
│  ├────────────────────────────────────────────────────────┤  │
│  │ ## What needs to change                                │  │
│  │ - Add dark mode toggle to /settings                    │  │
│  │ - Store preference in user profile                     │  │
│  │ - Apply theme via CSS custom properties                │  │
│  │                                                        │  │
│  │ ## Why                                                 │  │
│  │ Users have requested dark mode (Issue #142)            │  │
│  │                                                        │  │
│  │ ## Acceptance Criteria                                 │  │
│  │ - [ ] Toggle visible on settings page                  │  │
│  │ - [ ] Preference persists across sessions              │  │
│  │ - [ ] All pages respect the theme                      │  │
│  └────────────────────────────────────────────────────────┘  │
│                                                              │
│  Repository *                                                │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ acme-corp / web-app                              ▾     │  │
│  └────────────────────────────────────────────────────────┘  │
│  Scoped to repositories you have access to                   │
│                                                              │
│  Target Branch                                               │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ develop                                                │  │
│  └────────────────────────────────────────────────────────┘  │
│  Default: develop                                            │
│                                                              │
│  ┌─────────────────────┐  ┌──────────────────┐              │
│  │   Save as Draft     │  │  Save & Start ▸  │              │
│  └─────────────────────┘  └──────────────────┘              │
│                                                              │
└──────────────────────────────────────────────────────────────┘
```

### Behavior

1. **Title** — required, plain text, max 200 characters.
2. **Description** — required, plain text or short markdown, max 2000 characters.
3. **Requirements** — required, full markdown editor with toolbar and preview toggle. This is the key input to the entire pipeline. Agents downstream read `requirements.md`.
4. **Repository** — required, dropdown populated from `GET /repositories` scoped to the user's accessible repositories. Shows `client / repository-name` format.
5. **Target Branch** — optional, defaults to `develop`. Text input (not dropdown — user types branch name).
6. **Save as Draft** — creates CR in `draft` state. User can return to edit requirements before starting.
7. **Save & Start** — creates CR and immediately starts the workflow (transitions through `draft` → `requirements` → `design`).

### Component Props

```typescript
interface CRCreateFormProps {
  onSuccess: (cr: ChangeRequest) => void; // Navigate to CR detail
  onCancel: () => void;                   // Navigate back to list
}
```

---

## 7. CR Detail — Workflow Visualization

This is the demo centerpiece. The most important view in the application.

### Page Layout

```
┌──────────────────────────────────────────────────────────────────────────┐
│  ← Change Requests    CR-42: Add dark mode support       [Pause] [···]  │
├──────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│  Status: ● Design    │  Repo: acme/web-app  │  Branch: feature/cr-42    │
│  Created: 2h ago     │  By: Johann          │  Target: develop          │
│                                                                          │
│  ┌─ Tabs ──────────────────────────────────────────────────────────────┐ │
│  │  Workflow   │  Requirements  │  Artifacts  │  Agents                │ │
│  └─────────────┴────────────────┴─────────────┴────────────────────────┘ │
│                                                                          │
│  ┌── Workflow Diagram ─────────────────────┐  ┌── Activity Panel ─────┐ │
│  │                                         │  │                       │ │
│  │  ┌─────────────────┐                    │  │  Solution Architect   │ │
│  │  │  Requirements   │ ✓ success          │  │  ──────────────────   │ │
│  │  └────────┬────────┘                    │  │                       │ │
│  │           │                              │  │  Agent: Claude Code   │ │
│  │  ┌────────▼────────┐                    │  │  Status: ● Active     │ │
│  │  │    Design       │ ● active (pulse)   │  │  Started: 2m ago      │ │
│  │  │ solution_arch.  │                    │  │  Duration: 2m 14s     │ │
│  │  └────────┬────────┘                    │  │                       │ │
│  │           │                              │  │  ┌─ Live Log ──────┐ │ │
│  │  ┌────────▼────────┐                    │  │  │ Reading reqs...  │ │ │
│  │  │  Design Review  │ ○ pending          │  │  │ Analyzing code.. │ │ │
│  │  │  L1             │                    │  │  │ Generating arch  │ │ │
│  │  └────────┬────────┘                    │  │  │ ▊                │ │ │
│  │           │                              │  │  └─────────────────┘ │ │
│  │  ┌────────▼────────┐                    │  │                       │ │
│  │  │   Planning      │ ○ pending          │  │  Artifacts:           │ │
│  │  └────────┬────────┘                    │  │  (none yet)           │ │
│  │           │                              │  │                       │ │
│  │  ┌────────▼────────┐                    │  │                       │ │
│  │  │  Plan Review    │ ○ pending          │  │                       │ │
│  │  │  L1             │                    │  │                       │ │
│  │  └────────┬────────┘                    │  │                       │ │
│  │           │                              │  │                       │ │
│  │  ┌────────▼────────┐                    │  │                       │ │
│  │  │ Implementation  │ ○ pending          │  │                       │ │
│  │  │ ▸ Phase 1       │ (collapsed)        │  │                       │ │
│  │  │ ▸ Phase 2       │                    │  │                       │ │
│  │  └────────┬────────┘                    │  │                       │ │
│  │           │                              │  │                       │ │
│  │  ┌────────▼────────┐                    │  │                       │ │
│  │  │  Final Review   │ ○ pending          │  │                       │ │
│  │  └────────┬────────┘                    │  │                       │ │
│  │           │                              │  │                       │ │
│  │  ┌────────▼────────┐                    │  │                       │ │
│  │  │     Close       │ ○ pending          │  │                       │ │
│  │  └─────────────────┘                    │  │                       │ │
│  │                                         │  │                       │ │
│  └─────────────────────────────────────────┘  └───────────────────────┘ │
│                                                                          │
└──────────────────────────────────────────────────────────────────────────┘
```

### Workflow Diagram Nodes

Each activity node has a consistent visual structure:

```
┌─────────────────────────┐
│  ● Status Icon          │
│  Activity Label         │
│  Agent: agent-name      │
│  Duration: 1m 42s       │
└─────────────────────────┘
```

### Status Visual Indicators

| Status | Color | Icon | Animation |
|--------|-------|------|-----------|
| `pending` | Gray (`zinc-400`) | ○ hollow circle | None |
| `active` | Blue (`blue-500`) | ● filled circle | Framer Motion pulse/glow |
| `success` | Green (`green-500`) | ✓ checkmark | None |
| `failed` | Red (`red-500`) | ✕ cross | None |
| `blocked` | Amber (`amber-500`) | ⚠ warning | Subtle pulse |

### Active Node Animation (Framer Motion)

```typescript
// Pulse animation for active activity nodes
const activeNodeVariants = {
  active: {
    boxShadow: [
      '0 0 0 0 rgba(59, 130, 246, 0.4)',
      '0 0 0 8px rgba(59, 130, 246, 0)',
    ],
    transition: {
      duration: 1.5,
      repeat: Infinity,
      ease: 'easeInOut',
    },
  },
};
```

### Phase Group — Expandable

Implementation phases are collapsible groups within the workflow. When the workflow is in the implementation stage, the active phase auto-expands.

```
┌─ Implementation ─────────────────────────┐
│                                          │
│  ▾ Phase 1: Setup dark mode infra        │
│  ┌─────────────────┐                     │
│  │ Phase Planner   │ ✓ success           │
│  └────────┬────────┘                     │
│  ┌────────▼────────┐                     │
│  │   Developer     │ ● active            │
│  └────────┬────────┘                     │
│  ┌────────▼────────┐                     │
│  │ Code Review L1  │ ○ pending           │
│  └────────┬────────┘                     │
│  ┌────────▼────────┐                     │
│  │ Verification    │ ○ pending           │
│  └────────┬────────┘                     │
│  ┌────────▼────────┐                     │
│  │ Phase Commit    │ ○ pending           │
│  └────────┬────────┘                     │
│  ┌────────▼────────┐                     │
│  │ Phase Close     │ ○ pending           │
│  └─────────────────┘                     │
│                                          │
│  ▸ Phase 2: Implement toggle UI          │
│  ▸ Phase 3: Apply theme system-wide      │
│                                          │
└──────────────────────────────────────────┘
```

### Activity Detail Panel

Appears on the right when a node is clicked. Shows detailed information about a single activity.

```
┌── Activity Detail ───────────────────────┐
│                                          │
│  Solution Architect                      │
│  ═══════════════════                     │
│                                          │
│  Status      ● Active                    │
│  Agent       Claude Code (claude-3.5)    │
│  Started     2026-04-02 14:32:10         │
│  Duration    2m 14s (running)            │
│                                          │
│  ── Live Log ────────────────────────    │
│  │ [14:32:12] Reading requirements.md    │
│  │ [14:32:15] Analyzing existing code    │
│  │ [14:32:28] Identified 3 components    │
│  │ [14:32:45] Generating architecture    │
│  │ [14:33:02] Writing design document    │
│  │ ▊ (streaming cursor)                  │
│  ──────────────────────────────────────  │
│                                          │
│  ── Output Artifacts ────────────────    │
│  📄 design.md (in progress)              │
│                                          │
│  ── Session ─────────────────────────    │
│  Tokens: 12,480 in / 3,200 out          │
│  Cost: $0.042                            │
│                                          │
│                                          │
│  ┌────────────────┐                      │
│  │  View Full Log │                      │
│  └────────────────┘                      │
│                                          │
└──────────────────────────────────────────┘
```

**Key behaviors:**
- If the activity is **active**, the log section streams in real-time via Socket.io.
- If the activity is **completed**, the log shows the final output.
- Artifacts link to the file content (fetched from API or displayed inline).
- Session data (tokens, cost) updates in real-time during active agent runs.

### Component Hierarchy for CR Detail

```
CRDetailPage
├── CRHeader
│   ├── StatusBadge (CR status)
│   ├── CRMetadata (repo, branch, created by, created at)
│   └── CRActions (pause, resume, cancel buttons)
├── Tabs
│   ├── Tab: Workflow
│   │   └── WorkflowVisualization
│   │       ├── WorkflowDiagram
│   │       │   ├── ActivityNode (requirements)
│   │       │   ├── ConnectionLine
│   │       │   ├── ActivityNode (design — solution_architect)
│   │       │   ├── ConnectionLine
│   │       │   ├── ActivityNode (design_review_l1)
│   │       │   ├── ConnectionLine
│   │       │   ├── ActivityNode (planning — release_planner)
│   │       │   ├── ConnectionLine
│   │       │   ├── ActivityNode (plan_review_l1)
│   │       │   ├── ConnectionLine
│   │       │   ├── PhaseGroup (implementation)
│   │       │   │   ├── PhaseHeader (collapsible)
│   │       │   │   └── PhaseActivities (when expanded)
│   │       │   │       ├── ActivityNode (phase_planner)
│   │       │   │       ├── ConnectionLine
│   │       │   │       ├── ActivityNode (developer)
│   │       │   │       ├── ConnectionLine
│   │       │   │       ├── ActivityNode (code_review_l1)
│   │       │   │       ├── ConnectionLine
│   │       │   │       ├── ActivityNode (local_verification)
│   │       │   │       ├── ConnectionLine
│   │       │   │       ├── ActivityNode (phase_committer)
│   │       │   │       ├── ConnectionLine
│   │       │   │       └── ActivityNode (phase_closer)
│   │       │   ├── ConnectionLine
│   │       │   ├── ActivityNode (cr_reviewer)
│   │       │   ├── ConnectionLine
│   │       │   └── ActivityNode (cr_closer)
│   │       └── ActivityDetailPanel (conditionally rendered)
│   │           ├── ActivityHeader
│   │           ├── ActivityMetadata
│   │           ├── ActivityLog (real-time if active)
│   │           ├── ArtifactList
│   │           └── SessionInfo
│   ├── Tab: Requirements
│   │   └── MarkdownViewer (renders requirements.md content)
│   └── Tab: Artifacts
│       └── ArtifactList (all artifacts across activities)
└── Tab: Agents (link to /change-requests/:id/agents)
```

### Real-time Update Flow

```
Socket.io Event                         UI Update
─────────────────                       ─────────
cr:activity:status_changed        →     ActivityNode updates status, color, icon
cr:activity:started               →     ActivityNode shows active animation
cr:activity:completed             →     ActivityNode shows success/failed
cr:activity:log                   →     ActivityDetailPanel appends log line
cr:phase:started                  →     PhaseGroup auto-expands
cr:phase:completed                →     PhaseGroup collapses, next expands
cr:workflow:state_changed         →     CRHeader updates status badge
cr:session:updated                →     SessionInfo updates tokens/cost
```

All updates are applied via React Query cache invalidation or direct cache updates (optimistic), so no full page reload is needed.

---

## 8. Agent Assignment View

### Wireframe

```
┌──────────────────────────────────────────────────────────────────────────┐
│  ← CR-42: Add dark mode support              Agent Assignment           │
├──────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│  Scope: ┌─────────────────────────────────────────┐                     │
│         │ ● This CR  ○ Repository  ○ Global       │                     │
│         └─────────────────────────────────────────┘                     │
│  Editing assignments at: CR level (overrides repo and global)           │
│                                                                          │
│  ┌── Workflow Diagram ─────────────────────┐  ┌── Agent Config ───────┐ │
│  │                                         │  │                       │ │
│  │  ┌─────────────────┐                    │  │  Design Review L1     │ │
│  │  │  Requirements   │                    │  │  ═══════════════════  │ │
│  │  │  🧑 Human       │ Global Default     │  │                       │ │
│  │  └────────┬────────┘                    │  │  Current Agent:       │ │
│  │           │                              │  │  Claude Code (Lvl 1) │ │
│  │  ┌────────▼────────┐                    │  │  Source: Global       │ │
│  │  │    Design       │                    │  │                       │ │
│  │  │  🤖 Claude Code │ Global Default     │  │  Override:            │ │
│  │  └────────┬────────┘                    │  │  ┌─────────────────┐  │ │
│  │           │                              │  │  │ Claude Code  ▾  │  │ │
│  │  ┌────────▼────────┐  ← selected        │  │  └─────────────────┘  │ │
│  │  │ Design Review   │                    │  │                       │ │
│  │  │  🤖 Claude Code │ Global Default     │  │  Type: 🤖 AI Agent    │ │
│  │  └────────┬────────┘                    │  │  Model: claude-3.5    │ │
│  │           │                              │  │                       │ │
│  │  ┌────────▼────────┐                    │  │  Scope Levels:        │ │
│  │  │   Planning      │                    │  │  Global: Claude Code  │ │
│  │  │  🤖 Claude Code │ Global Default     │  │  Repo:   —            │ │
│  │  └────────┬────────┘                    │  │  CR:     —            │ │
│  │           │                              │  │                       │ │
│  │  ...                                    │  │  ┌──────────────────┐ │ │
│  │                                         │  │  │ Set CR Override  │ │ │
│  │                                         │  │  └──────────────────┘ │ │
│  └─────────────────────────────────────────┘  └───────────────────────┘ │
│                                                                          │
└──────────────────────────────────────────────────────────────────────────┘
```

### Behavior

- **Same WorkflowDiagram component** as CR detail (SOLID — SRP, reuse). Only the rendering mode differs: status mode (CR detail) vs. agent mode (agent assignment).
- Each node shows the resolved agent and a badge indicating the source scope level.
- Clicking a node opens the Agent Config panel on the right.
- **Scope selector** at top: switch between viewing/editing assignments at CR, repository, or global level.
- **Override level badges**: "Global Default", "Repo Override", "CR Override" — color-coded.

### Agent Config Panel

When a workflow activity node is selected:
- Shows the **currently resolved agent** for that activity.
- Shows the **resolution chain** — what agent is set at each scope level (global, client, customer, repo, CR).
- Allows setting an **override** at the selected scope level.
- Agent dropdown with type indicator (Claude Code, Human, Null).
- Save immediately (mutation + optimistic update).

### Component Hierarchy

```
AgentAssignmentPage
├── ScopeSelector (radio: Global / Repository / CR)
├── AgentWorkflowView
│   ├── WorkflowDiagram (mode="agents")
│   │   ├── ActivityNode (shows agent instead of status)
│   │   │   ├── AgentBadge
│   │   │   └── AgentScopeIndicator
│   │   ├── ConnectionLine
│   │   └── PhaseGroup
│   │       └── ActivityNode (per phase activity)
│   └── AgentConfigPanel (conditionally rendered)
│       ├── ActivityHeader
│       ├── CurrentAgentDisplay
│       ├── ScopeResolutionChain
│       ├── AgentSelector (dropdown)
│       └── SaveButton
```

---

## 9. Entity Management Views

All entity types follow a consistent CRUD pattern. A shared layout and reusable components ensure consistency and minimize duplication.

### List View Wireframe

```
┌──────────────────────────────────────────────────────────────┐
│  Clients                                      [+ New Client] │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  Search: ┌────────────────────────────────────────────┐      │
│          │ Search clients...                          │      │
│          └────────────────────────────────────────────┘      │
│                                                              │
│  ┌────────┬──────────────────┬──────────────┬────────────┐  │
│  │ Name   │ Description      │ Customers    │ Actions    │  │
│  ├────────┼──────────────────┼──────────────┼────────────┤  │
│  │ Acme   │ Acme Corporation │ 3            │ ✎  🗑      │  │
│  │ Wayne  │ Wayne Enterprises│ 1            │ ✎  🗑      │  │
│  │ Stark  │ Stark Industries │ 2            │ ✎  🗑      │  │
│  └────────┴──────────────────┴──────────────┴────────────┘  │
│                                                              │
│  Showing 1-3 of 3                       ◀ 1 ▶               │
│                                                              │
└──────────────────────────────────────────────────────────────┘
```

Clicking a row navigates to the detail page. Entity names are links.

### Detail View Wireframe (with nested children)

```
┌──────────────────────────────────────────────────────────────┐
│  ← Clients    Acme Corporation                     [Edit]    │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  Description: Acme Corporation — full-service consulting     │
│  Created: March 15, 2026                                     │
│                                                              │
│  ── Customers ────────────────────────── [+ New Customer]    │
│  ┌────────┬──────────────────┬──────────────┬────────────┐  │
│  │ Name   │ Description      │ Products     │ Actions    │  │
│  ├────────┼──────────────────┼──────────────┼────────────┤  │
│  │ BigCo  │ Big Company Ltd  │ 2            │ ✎  🗑      │  │
│  │ SmallI │ Small Inc        │ 1            │ ✎  🗑      │  │
│  └────────┴──────────────────┴──────────────┴────────────┘  │
│                                                              │
└──────────────────────────────────────────────────────────────┘
```

### Hierarchy Navigation

Client → Customer → Product → Project → Repository

Each detail page shows the nested children below the entity details. Breadcrumbs show the full hierarchy path:

```
Clients > Acme Corporation > BigCo > WebApp Product > Sprint-Q2 > web-app-repo
```

### Create/Edit Form — Modal

```
┌── Create Client ──────────────────────────────────┐
│                                                    │
│  Name *                                            │
│  ┌──────────────────────────────────────────────┐  │
│  │                                              │  │
│  └──────────────────────────────────────────────┘  │
│                                                    │
│  Description                                       │
│  ┌──────────────────────────────────────────────┐  │
│  │                                              │  │
│  │                                              │  │
│  └──────────────────────────────────────────────┘  │
│                                                    │
│              ┌────────┐  ┌────────────┐            │
│              │ Cancel │  │   Create   │            │
│              └────────┘  └────────────┘            │
│                                                    │
└────────────────────────────────────────────────────┘
```

Entity forms are modals (shadcn/ui `Dialog`). Keeps context — user stays on the list page.

### Entity-Specific Fields

| Entity | Fields |
|--------|--------|
| **Client** | name*, description |
| **Customer** | name*, description, client_id* (auto-set when creating from client detail) |
| **Product** | name*, description, customer_id* |
| **Project** | name*, description, product_id* |
| **Repository** | name*, description, project_id*, git_url*, default_branch (default: `main`), repo_type |

### Shared Components

```typescript
// EntityTable — renders any entity list
interface EntityTableProps<T> {
  data: T[];
  columns: ColumnDef<T>[];
  onRowClick?: (item: T) => void;
  isLoading: boolean;
  pagination: PaginationState;
  onPaginationChange: (state: PaginationState) => void;
  searchPlaceholder?: string;
  onSearch?: (query: string) => void;
}

// EntityForm — generic form wrapper
interface EntityFormProps {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (data: Record<string, unknown>) => void;
  isLoading: boolean;
  children: React.ReactNode; // Form fields
}

// EntityDeleteDialog — delete confirmation
interface EntityDeleteDialogProps {
  entityName: string;
  entityType: string;
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  isDeleting: boolean;
}
```

---

## 10. Agent Management

### Wireframe

```
┌──────────────────────────────────────────────────────────────┐
│  Agents                                        [+ New Agent] │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  ┌──────────────┬────────────┬───────────────┬────────────┐ │
│  │ Name         │ Type       │ Model         │ Actions    │ │
│  ├──────────────┼────────────┼───────────────┼────────────┤ │
│  │ Claude Arch  │ 🤖 claude  │ claude-3.5    │ ✎  🗑      │ │
│  │ Claude Dev   │ 🤖 claude  │ claude-3.5    │ ✎  🗑      │ │
│  │ Human Review │ 🧑 human   │ —             │ ✎  🗑      │ │
│  │ Auto-approve │ ⊘ null     │ —             │ ✎  🗑      │ │
│  └──────────────┴────────────┴───────────────┴────────────┘ │
│                                                              │
└──────────────────────────────────────────────────────────────┘
```

### Agent Create/Edit Form

```
┌── Create Agent ───────────────────────────────────┐
│                                                    │
│  Name *                                            │
│  ┌──────────────────────────────────────────────┐  │
│  │ Claude Code Architect                        │  │
│  └──────────────────────────────────────────────┘  │
│                                                    │
│  Type *                                            │
│  ┌──────────────────────────────────────────────┐  │
│  │ Claude Code                             ▾    │  │
│  └──────────────────────────────────────────────┘  │
│                                                    │
│  ── Model Configuration (shown for claude type) ── │
│                                                    │
│  Model Name *                                      │
│  ┌──────────────────────────────────────────────┐  │
│  │ claude-sonnet-4-20250514                  ▾    │  │
│  └──────────────────────────────────────────────┘  │
│                                                    │
│  Temperature                                       │
│  ┌──────────────────────────────────────────────┐  │
│  │ 0.3                                          │  │
│  └──────────────────────────────────────────────┘  │
│                                                    │
│  Max Tokens                                        │
│  ┌──────────────────────────────────────────────┐  │
│  │ 4096                                         │  │
│  └──────────────────────────────────────────────┘  │
│                                                    │
│              ┌────────┐  ┌────────────┐            │
│              │ Cancel │  │   Create   │            │
│              └────────┘  └────────────┘            │
│                                                    │
└────────────────────────────────────────────────────┘
```

Model configuration fields are conditionally shown based on agent type. Only `claude_code` agents have model parameters. `human` and `null` agents have no additional config.

---

## 11. Notifications

### Notification Bell (Header Component)

```
┌──────────────────────────────────────────┐
│  Rogo    ...nav...     🔔(3)   👤 Johann  │
└──────────────────────────────────────────┘
```

- Badge shows unread count.
- Click opens a dropdown with recent notifications.
- "View all" link navigates to `/notifications`.

### Notification Dropdown

```
┌── Notifications ──────────────────────────┐
│                                            │
│  ⚠ CR-42 blocked: Design review failed     │
│     2 minutes ago                          │
│                                            │
│  ✓ CR-41 completed successfully            │
│     1 hour ago                             │
│                                            │
│  🧑 CR-43: Human review requested          │
│     3 hours ago                            │
│                                            │
│  ──────────────────────────────────────    │
│  View all notifications →                  │
│                                            │
└────────────────────────────────────────────┘
```

### Notification List Page

```
┌──────────────────────────────────────────────────────────────┐
│  Notifications                              [Mark all read]  │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  Filter: ○ All  ○ Unread  ○ Blockers  ○ Approvals           │
│                                                              │
│  ┌── unread ────────────────────────────────────────────┐    │
│  │ ⚠ CR-42: Workflow blocked — design review failed     │    │
│  │   2 minutes ago                           [Mark read]│    │
│  └──────────────────────────────────────────────────────┘    │
│  ┌─────────────────────────────────────────────────────-┐    │
│  │ ✓ CR-41: Workflow completed successfully             │    │
│  │   1 hour ago                                         │    │
│  └──────────────────────────────────────────────────────┘    │
│                                                              │
└──────────────────────────────────────────────────────────────┘
```

### Notification Types

| Type | Icon | Description |
|------|------|-------------|
| `blocker` | ⚠ amber | Workflow blocked, requires intervention |
| `approval_request` | 🧑 blue | Human review requested |
| `workflow_complete` | ✓ green | CR workflow finished |
| `info` | ℹ gray | General information |

### Behavior

- Clicking a notification navigates to the relevant CR detail page.
- Unread notifications have a visual highlight (left border or background).
- "Mark as read" on individual notifications and "Mark all read" bulk action.
- Real-time: new notifications arrive via Socket.io and are prepended to the list.

---

## 12. Shared Components

### WorkflowDiagram

The core reusable component shared between CR detail and agent assignment views.

```typescript
interface WorkflowDiagramProps {
  activities: ActivityRecord[];
  phases: ImplementationPhase[];
  mode: 'status' | 'agents';          // What to display on nodes
  agentAssignments?: ActivityAgent[];   // Required when mode='agents'
  selectedActivityId?: string;
  onActivityClick: (activityId: string) => void;
  activePhaseId?: string;              // Auto-expand this phase
}
```

**SRP**: WorkflowDiagram only handles layout and node positioning. It delegates rendering to ActivityNode and ConnectionLine. It does not fetch data or manage selection state — that is the parent's job.

### ActivityNode

```typescript
interface ActivityNodeProps {
  activity: ActivityRecord;
  mode: 'status' | 'agents';
  agent?: Agent;
  scopeLevel?: AgentScopeLevel;
  isSelected: boolean;
  isActive: boolean;
  onClick: () => void;
}
```

Renders differently based on mode:
- **status mode**: Shows activity label, status icon/color, assigned agent name, duration.
- **agents mode**: Shows activity label, agent badge, scope level badge.

### StatusBadge

```typescript
interface StatusBadgeProps {
  status: ActivityStatus | CRStatus;
  size?: 'sm' | 'md' | 'lg';
}
```

Generic badge component. Maps status to color, icon, and label. Used across CR list, workflow nodes, and detail views.

### AgentBadge

```typescript
interface AgentBadgeProps {
  agentType: AgentType;
  agentName: string;
  size?: 'sm' | 'md';
}
```

Displays agent with type icon: robot for Claude, person for human, circle-slash for null.

### AgentScopeIndicator

```typescript
interface AgentScopeIndicatorProps {
  scopeLevel: AgentScopeLevel;
}
```

Small badge indicating where the assignment comes from: "Global", "Client", "Customer", "Repo", "CR". Color-coded by specificity.

### EntityTable

```typescript
interface ColumnDef<T> {
  key: keyof T | string;
  header: string;
  render?: (item: T) => React.ReactNode;
  sortable?: boolean;
  width?: string;
}

interface EntityTableProps<T extends { id: string }> {
  data: T[];
  columns: ColumnDef<T>[];
  isLoading: boolean;
  emptyMessage?: string;
  onRowClick?: (item: T) => void;
  actions?: (item: T) => React.ReactNode;
  pagination?: {
    page: number;
    pageSize: number;
    total: number;
    onPageChange: (page: number) => void;
  };
  search?: {
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
  };
}
```

### PageLayout

```typescript
interface PageLayoutProps {
  title: string;
  description?: string;
  breadcrumbs?: BreadcrumbItem[];
  actions?: React.ReactNode;      // Top-right action buttons
  children: React.ReactNode;
}

interface BreadcrumbItem {
  label: string;
  href?: string;                   // If omitted, renders as plain text (current page)
}
```

### NotificationBell

```typescript
interface NotificationBellProps {
  // No props — uses useNotifications() hook internally
}
```

Self-contained. Fetches its own unread count via hook. Subscribes to Socket.io notification events for real-time count updates.

---

## 13. Real-time Integration

### Socket.io Client

```typescript
// src/lib/socket-client.ts
import { io, type Socket } from 'socket.io-client';

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000', {
      autoConnect: false,
      withCredentials: true,          // Send Auth0 cookie
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });
  }
  return socket;
}
```

### Socket Provider

```typescript
// src/providers/SocketProvider.tsx
'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { type Socket } from 'socket.io-client';
import { getSocket } from '@/lib/socket-client';
import { useAuth } from '@/hooks/useAuth';

interface SocketContextValue {
  socket: Socket | null;
  isConnected: boolean;
}

const SocketContext = createContext<SocketContextValue>({ socket: null, isConnected: false });

export function SocketProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useAuth();
  const [isConnected, setIsConnected] = useState(false);
  const [socket, setSocket] = useState<Socket | null>(null);

  useEffect(() => {
    if (!isAuthenticated) return;

    const s = getSocket();
    s.connect();
    setSocket(s);

    s.on('connect', () => setIsConnected(true));
    s.on('disconnect', () => setIsConnected(false));

    return () => {
      s.disconnect();
      setSocket(null);
      setIsConnected(false);
    };
  }, [isAuthenticated]);

  return (
    <SocketContext.Provider value={{ socket, isConnected }}>
      {children}
    </SocketContext.Provider>
  );
}

export function useSocketContext() {
  return useContext(SocketContext);
}
```

### useSocket Hook — CR Room Subscription

```typescript
// src/hooks/useSocket.ts
import { useEffect, useCallback } from 'react';
import { useSocketContext } from '@/providers/SocketProvider';
import { useQueryClient } from '@tanstack/react-query';
import type { SocketEvent } from '@/types/socket';

export function useSocket(crId: string) {
  const { socket, isConnected } = useSocketContext();
  const queryClient = useQueryClient();

  // Join CR room on mount, leave on unmount
  useEffect(() => {
    if (!socket || !isConnected || !crId) return;

    socket.emit('join:cr', { crId });

    return () => {
      socket.emit('leave:cr', { crId });
    };
  }, [socket, isConnected, crId]);

  // Subscribe to CR events and update React Query cache
  useEffect(() => {
    if (!socket || !isConnected) return;

    const handleActivityUpdate = (event: SocketEvent) => {
      // Invalidate activity queries to trigger refetch
      queryClient.invalidateQueries({ queryKey: ['change-requests', 'detail', crId] });
      queryClient.invalidateQueries({ queryKey: ['activities', crId] });
    };

    const handleLogLine = (event: SocketEvent) => {
      // Append log line to activity log cache (optimistic)
      queryClient.setQueryData(
        ['activity-logs', event.activityRecordId],
        (old: string[] | undefined) => [...(old || []), event.line],
      );
    };

    const handleStateChange = (event: SocketEvent) => {
      queryClient.invalidateQueries({ queryKey: ['change-requests', 'detail', crId] });
    };

    socket.on('cr:activity:status_changed', handleActivityUpdate);
    socket.on('cr:activity:log', handleLogLine);
    socket.on('cr:workflow:state_changed', handleStateChange);
    socket.on('cr:session:updated', handleActivityUpdate);

    return () => {
      socket.off('cr:activity:status_changed', handleActivityUpdate);
      socket.off('cr:activity:log', handleLogLine);
      socket.off('cr:workflow:state_changed', handleStateChange);
      socket.off('cr:session:updated', handleActivityUpdate);
    };
  }, [socket, isConnected, crId, queryClient]);

  return { isConnected };
}
```

### useNotificationSocket Hook

```typescript
// src/hooks/useNotificationSocket.ts
import { useEffect } from 'react';
import { useSocketContext } from '@/providers/SocketProvider';
import { useQueryClient } from '@tanstack/react-query';

export function useNotificationSocket() {
  const { socket, isConnected } = useSocketContext();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!socket || !isConnected) return;

    const handleNotification = () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    };

    socket.on('notification:new', handleNotification);

    return () => {
      socket.off('notification:new', handleNotification);
    };
  }, [socket, isConnected, queryClient]);
}
```

### Connection Status Indicator

Displayed in the header or footer — shows Socket.io connection state:

```typescript
interface ConnectionStatusProps {}

// Renders:
// ● Connected (green dot) — when connected
// ○ Reconnecting... (amber dot, pulse) — when reconnecting
// ● Disconnected (red dot) — when disconnected for >10s
```

### Socket Events Reference

| Event | Direction | Payload | Description |
|-------|-----------|---------|-------------|
| `join:cr` | Client → Server | `{ crId: string }` | Join CR room |
| `leave:cr` | Client → Server | `{ crId: string }` | Leave CR room |
| `cr:activity:status_changed` | Server → Client | `{ crId, activityRecordId, status, timestamp }` | Activity status changed |
| `cr:activity:started` | Server → Client | `{ crId, activityRecordId, agentId, timestamp }` | Activity started |
| `cr:activity:completed` | Server → Client | `{ crId, activityRecordId, status, duration, timestamp }` | Activity finished |
| `cr:activity:log` | Server → Client | `{ crId, activityRecordId, line, timestamp }` | Agent log line |
| `cr:phase:started` | Server → Client | `{ crId, phaseId, phaseNumber, timestamp }` | Phase started |
| `cr:phase:completed` | Server → Client | `{ crId, phaseId, status, timestamp }` | Phase completed |
| `cr:workflow:state_changed` | Server → Client | `{ crId, previousState, newState, timestamp }` | CR state transition |
| `cr:session:updated` | Server → Client | `{ crId, activityRecordId, tokensIn, tokensOut, cost }` | Session metrics update |
| `notification:new` | Server → Client | `{ id, type, title, crId, timestamp }` | New notification |

---

## 14. TypeScript Interfaces

### Entity Types

```typescript
// src/types/entities.ts

interface BaseEntity {
  id: string;
  createdAt: string;
  updatedAt: string;
}

interface Client extends BaseEntity {
  name: string;
  description: string | null;
}

interface Customer extends BaseEntity {
  name: string;
  description: string | null;
  clientId: string;
  client?: Client;
}

interface Product extends BaseEntity {
  name: string;
  description: string | null;
  customerId: string;
  customer?: Customer;
}

interface Project extends BaseEntity {
  name: string;
  description: string | null;
  productId: string;
  product?: Product;
}

interface Repository extends BaseEntity {
  name: string;
  description: string | null;
  projectId: string;
  project?: Project;
  gitUrl: string;
  defaultBranch: string;
  repoType: string | null;
}
```

### CR & Workflow Types

```typescript
// src/types/workflow.ts

type CRStatus =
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

type ActivityStatus = 'pending' | 'active' | 'success' | 'failed' | 'blocked';

type ActivityType =
  | 'solution_architect'
  | 'design_review_l1'
  | 'release_planner'
  | 'plan_review_l1'
  | 'phase_planner'
  | 'developer'
  | 'code_review_l1'
  | 'local_verification'
  | 'phase_committer'
  | 'phase_closer'
  | 'cr_reviewer'
  | 'cr_closer';

type ActivityMode = 'agent' | 'system';

interface ChangeRequest extends BaseEntity {
  title: string;
  description: string;
  requirements: string | null;
  status: CRStatus;
  repositoryId: string;
  repository?: Repository;
  targetBranch: string;
  featureBranch: string | null;
  createdBy: string;
  startedAt: string | null;
  completedAt: string | null;
}

interface ImplementationPhase extends BaseEntity {
  changeRequestId: string;
  phaseNumber: number;
  title: string;
  description: string | null;
  status: ActivityStatus;
  startedAt: string | null;
  completedAt: string | null;
}

interface ActivityRecord extends BaseEntity {
  changeRequestId: string;
  implementationPhaseId: string | null;
  activityType: ActivityType;
  activityMode: ActivityMode;
  status: ActivityStatus;
  agentId: string | null;
  agent?: Agent;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  outputData: Record<string, unknown> | null;
  errorMessage: string | null;
  retryCount: number;
}

interface AgentSession extends BaseEntity {
  activityRecordId: string;
  agentId: string;
  tokensIn: number;
  tokensOut: number;
  cost: number;
  durationMs: number;
  status: 'active' | 'completed' | 'failed';
  errorMessage: string | null;
}

interface FileArtifact extends BaseEntity {
  artifactType: string;
  scopeLevel: string;
  scopeId: string;
  storageType: 'git' | 'data';
  gitPath: string | null;
  gitSha: string | null;
  metadata: Record<string, unknown> | null;
}
```

### Agent Types

```typescript
// src/types/agents.ts

type AgentType = 'claude_code' | 'human' | 'null';

type AgentScopeLevel = 'global' | 'client' | 'customer' | 'repository' | 'change_request';

interface Agent extends BaseEntity {
  name: string;
  type: AgentType;
  modelName: string | null;
  temperature: number | null;
  maxTokens: number | null;
}

interface ActivityAgent extends BaseEntity {
  activityType: ActivityType;
  agentId: string;
  agent?: Agent;
  scopeLevel: AgentScopeLevel;
  scopeId: string | null;       // null for global scope
}

interface ResolvedAgent {
  agent: Agent;
  scopeLevel: AgentScopeLevel;
  scopeId: string | null;
  activityType: ActivityType;
}
```

### Notification Types

```typescript
// src/types/notifications.ts

type NotificationType = 'blocker' | 'approval_request' | 'workflow_complete' | 'info';

interface Notification extends BaseEntity {
  type: NotificationType;
  title: string;
  message: string;
  changeRequestId: string | null;
  recipientUserId: string;
  read: boolean;
  readAt: string | null;
}
```

### API Types

```typescript
// src/types/api.ts

interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

interface CRFilters {
  status?: CRStatus;
  repositoryId?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

interface CreateChangeRequestInput {
  title: string;
  description: string;
  requirements: string;
  repositoryId: string;
  targetBranch?: string;
}

interface UpdateChangeRequestInput {
  title?: string;
  description?: string;
  requirements?: string;
}

interface CreateClientInput {
  name: string;
  description?: string;
}

interface CreateCustomerInput {
  name: string;
  description?: string;
  clientId: string;
}

interface CreateProductInput {
  name: string;
  description?: string;
  customerId: string;
}

interface CreateProjectInput {
  name: string;
  description?: string;
  productId: string;
}

interface CreateRepositoryInput {
  name: string;
  description?: string;
  projectId: string;
  gitUrl: string;
  defaultBranch?: string;
  repoType?: string;
}

interface CreateAgentInput {
  name: string;
  type: AgentType;
  modelName?: string;
  temperature?: number;
  maxTokens?: number;
}

interface AssignAgentInput {
  activityType: ActivityType;
  agentId: string;
  scopeLevel: AgentScopeLevel;
  scopeId?: string;
}
```

### Socket Event Types

```typescript
// src/types/socket.ts

interface BaseSocketEvent {
  crId: string;
  timestamp: string;
}

interface ActivityStatusChangedEvent extends BaseSocketEvent {
  activityRecordId: string;
  status: ActivityStatus;
}

interface ActivityStartedEvent extends BaseSocketEvent {
  activityRecordId: string;
  agentId: string;
}

interface ActivityCompletedEvent extends BaseSocketEvent {
  activityRecordId: string;
  status: ActivityStatus;
  duration: number;
}

interface ActivityLogEvent extends BaseSocketEvent {
  activityRecordId: string;
  line: string;
}

interface PhaseStartedEvent extends BaseSocketEvent {
  phaseId: string;
  phaseNumber: number;
}

interface PhaseCompletedEvent extends BaseSocketEvent {
  phaseId: string;
  status: ActivityStatus;
}

interface WorkflowStateChangedEvent extends BaseSocketEvent {
  previousState: CRStatus;
  newState: CRStatus;
}

interface SessionUpdatedEvent extends BaseSocketEvent {
  activityRecordId: string;
  tokensIn: number;
  tokensOut: number;
  cost: number;
}

interface NotificationEvent {
  id: string;
  type: NotificationType;
  title: string;
  crId: string | null;
  timestamp: string;
}

type SocketEvent =
  | ActivityStatusChangedEvent
  | ActivityStartedEvent
  | ActivityCompletedEvent
  | ActivityLogEvent
  | PhaseStartedEvent
  | PhaseCompletedEvent
  | WorkflowStateChangedEvent
  | SessionUpdatedEvent
  | NotificationEvent;
```

---

## 15. Component Hierarchy

### Full Application Tree

```
RootLayout
├── AuthProvider
│   └── QueryProvider
│       └── SocketProvider
│           └── ToastProvider
│               └── UIStateProvider
│                   └── AppShell
│                       ├── Sidebar
│                       │   └── NavItem (per route)
│                       ├── Header
│                       │   ├── Breadcrumbs
│                       │   ├── ConnectionStatus
│                       │   ├── NotificationBell
│                       │   │   └── NotificationDropdown
│                       │   │       └── NotificationItem
│                       │   └── UserMenu
│                       └── Main Content (page-specific)
```

### CR List Page

```
CRListPage
├── PageLayout (title="Change Requests", action=NewCRButton)
│   └── CRList
│       ├── CRFilters
│       │   ├── SearchInput
│       │   ├── StatusFilter (dropdown)
│       │   └── RepositoryFilter (dropdown)
│       └── EntityTable<ChangeRequest>
│           └── Row
│               ├── CRStatusBadge
│               ├── Title (link)
│               ├── Repository name
│               └── Created date
```

### CR Detail Page

```
CRDetailPage
├── PageLayout
│   ├── CRHeader
│   │   ├── StatusBadge
│   │   ├── CRMetadata
│   │   └── CRActions (pause/resume/cancel)
│   └── Tabs
│       ├── WorkflowTab
│       │   └── WorkflowVisualization
│       │       ├── WorkflowDiagram (mode="status")
│       │       │   ├── ActivityNode * N
│       │       │   ├── ConnectionLine * N
│       │       │   └── PhaseGroup * N
│       │       │       ├── PhaseHeader
│       │       │       └── ActivityNode * M (per phase)
│       │       └── ActivityDetailPanel
│       │           ├── ActivityHeader
│       │           ├── ActivityMetadata
│       │           ├── ActivityLog
│       │           ├── ArtifactList
│       │           └── SessionInfo
│       ├── RequirementsTab
│       │   └── MarkdownViewer
│       └── ArtifactsTab
│           └── ArtifactList
│               └── ArtifactItem
```

### Agent Assignment Page

```
AgentAssignmentPage
├── PageLayout
│   ├── ScopeSelector
│   └── AgentWorkflowView
│       ├── WorkflowDiagram (mode="agents")
│       │   ├── ActivityNode (with AgentBadge + AgentScopeIndicator)
│       │   ├── ConnectionLine
│       │   └── PhaseGroup
│       └── AgentConfigPanel
│           ├── ActivityHeader
│           ├── CurrentAgentDisplay
│           ├── ScopeResolutionChain
│           ├── AgentSelector
│           └── SaveButton
```

### Entity Pages (Generic Pattern)

```
EntityListPage<T>
├── PageLayout (title, action=CreateButton)
│   ├── EntityTable<T>
│   └── EntityForm (modal, create)

EntityDetailPage<T>
├── PageLayout (title, breadcrumbs, action=EditButton)
│   ├── EntityDetail (fields display)
│   ├── ChildEntityTable (nested children)
│   ├── EntityForm (modal, edit)
│   └── EntityDeleteDialog
```

---

## 16. SOLID Compliance

### Single Responsibility Principle (SRP)

| Component | Single Responsibility |
|-----------|----------------------|
| `WorkflowDiagram` | Lays out and renders the workflow graph. Does not fetch data. |
| `ActivityNode` | Renders one node. Does not know about the graph. |
| `ActivityDetailPanel` | Renders detail for one activity. Does not manage selection. |
| `EntityTable` | Renders tabular data. Does not know what entity type it shows. |
| `useChangeRequest` | Fetches and caches CR data. Does not render. |
| `useSocket` | Manages Socket.io room subscription. Does not render. |
| `api-client.ts` | Makes HTTP requests. Does not cache or render. |
| `StatusBadge` | Maps status to visual representation. Nothing else. |

### Open/Closed Principle (OCP)

- **New entity types**: Add a new page under `/entities/` using `EntityTable` and `createEntityHooks`. No modification to shared components.
- **New activity types**: `WorkflowDiagram` renders whatever activities it receives. Adding a new activity type requires no diagram code changes.
- **New agent types**: `AgentBadge` maps type to icon via a lookup table. Add a new entry — no switch/case modification.
- **New notification types**: `NotificationItem` renders based on type via a config object, not hard-coded conditionals.

### Liskov Substitution Principle (LSP)

- All entity pages follow the same interface pattern: list page (table + search + create modal), detail page (fields + nested children + edit modal + delete dialog).
- Any entity can be passed to `EntityTable` as long as it has an `id` field and matching `ColumnDef[]`.
- `WorkflowDiagram` accepts both status mode and agents mode via the same props interface — parent decides rendering behavior.

### Interface Segregation Principle (ISP)

- `ActivityNode` accepts only the props it needs — one activity, one mode, click handler. Not the entire CR object.
- `StatusBadge` takes a status string and optional size. Nothing else.
- `EntityTable` takes data, columns, and pagination. Not the API client or query configuration.
- Hook return types are narrow: `useChangeRequest` returns `{ data, isLoading, error }`, not the entire Query object.

### Dependency Inversion Principle (DIP)

- **Components depend on data interfaces, not API implementation.** `WorkflowDiagram` receives `ActivityRecord[]` — it does not import `useWorkflowActivities` or know about React Query.
- **Hooks abstract the API layer.** `useChangeRequest(id)` returns typed data. The component calling it does not know about `fetch`, URL construction, or error parsing.
- **Socket provider abstracts connection management.** `useSocket(crId)` joins a room. The component does not manage WebSocket lifecycle.
- **Entity hooks factory** allows creating CRUD hooks without coupling to specific API paths — the factory is configured once, consumers use typed hooks.

---

## Appendix A: Workflow Node Configuration

Static configuration that defines the default workflow shape. Used by `WorkflowDiagram` to render nodes even before activity records exist (showing `pending` for future activities).

```typescript
// src/lib/workflow-config.ts

interface WorkflowNodeConfig {
  activityType: ActivityType;
  label: string;
  mode: ActivityMode;
  phase: 'requirements' | 'design' | 'planning' | 'implementation' | 'final_review';
}

const CR_WORKFLOW_NODES: WorkflowNodeConfig[] = [
  { activityType: 'solution_architect', label: 'Design', mode: 'agent', phase: 'design' },
  { activityType: 'design_review_l1', label: 'Design Review', mode: 'agent', phase: 'design' },
  { activityType: 'release_planner', label: 'Planning', mode: 'agent', phase: 'planning' },
  { activityType: 'plan_review_l1', label: 'Plan Review', mode: 'agent', phase: 'planning' },
  { activityType: 'cr_reviewer', label: 'Final Review', mode: 'agent', phase: 'final_review' },
  { activityType: 'cr_closer', label: 'Close', mode: 'agent', phase: 'final_review' },
];

const PHASE_WORKFLOW_NODES: WorkflowNodeConfig[] = [
  { activityType: 'phase_planner', label: 'Phase Plan', mode: 'agent', phase: 'implementation' },
  { activityType: 'developer', label: 'Develop', mode: 'agent', phase: 'implementation' },
  { activityType: 'code_review_l1', label: 'Code Review', mode: 'agent', phase: 'implementation' },
  { activityType: 'local_verification', label: 'Verification', mode: 'system', phase: 'implementation' },
  { activityType: 'phase_committer', label: 'Commit', mode: 'system', phase: 'implementation' },
  { activityType: 'phase_closer', label: 'Close Phase', mode: 'system', phase: 'implementation' },
];
```

---

## Appendix B: Error Handling Strategy

### API Errors

All API errors flow through `ApiError` class. React Query `onError` callbacks display toast notifications:

```typescript
// Global error handler in QueryProvider
const queryClient = new QueryClient({
  defaultOptions: {
    mutations: {
      onError: (error: Error) => {
        if (error instanceof ApiError) {
          toast.error(`${error.status}: ${error.message}`);
        } else {
          toast.error('An unexpected error occurred');
        }
      },
    },
  },
});
```

### Loading States

Every page and data-dependent component handles three states:
1. **Loading** — show skeleton or spinner (via `isLoading` from React Query)
2. **Error** — show error message with retry button (via `error` + `refetch` from React Query)
3. **Empty** — show empty state placeholder (via `data.length === 0`)

### Error Boundary

Wrap the main content area with `ErrorBoundary` to catch rendering errors:

```typescript
// src/components/shared/ErrorBoundary.tsx
// Catches React rendering errors and shows a fallback UI
// with a "Reload" button instead of a blank page.
```

---

## Appendix C: Environment Variables

```env
# Auth0
AUTH0_SECRET=
AUTH0_BASE_URL=http://localhost:3000
AUTH0_ISSUER_BASE_URL=https://<tenant>.auth0.com
AUTH0_CLIENT_ID=
AUTH0_CLIENT_SECRET=
AUTH0_AUDIENCE=https://api.rogo.local

# API
NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1

# Socket.io (same as API server)
NEXT_PUBLIC_SOCKET_URL=http://localhost:4000
```

---

**End of document.**
