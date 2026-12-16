# Rogo MVP v1 — Foundation & Infrastructure Design

**Version**: 0.1  
**Date**: April 2, 2026  
**Status**: Implementation Guide  
**Depends on**: `mvp_high_level_requirements.md`, `mvp_architecture.md`, `mvp_storage.md`, `mvp_entities.md`

---

## Table of Contents

1. [Project Structure](#1-project-structure)
2. [Docker Compose](#2-docker-compose)
3. [Database (Prisma)](#3-database-prisma)
4. [Redis](#4-redis)
5. [Temporal](#5-temporal)
6. [Structured Logging](#6-structured-logging)
7. [Health Endpoint](#7-health-endpoint)
8. [Seed Script](#8-seed-script)
9. [Configuration](#9-configuration)

---

## 1. Project Structure

### 1.1 Monorepo Layout

```
rogo/
├── .husky/
│   └── pre-commit                    # lint-staged hook
├── docker/
│   ├── Dockerfile                    # Multi-stage app build
│   ├── docker-compose.yml
│   └── temporal/
│       └── dynamicconfig.yaml        # Temporal server tuning
├── prisma/
│   ├── schema.prisma
│   ├── migrations/
│   └── seed.ts
├── src/
│   ├── api/                          # Express routes + middleware
│   │   ├── middleware/
│   │   │   ├── auth.middleware.ts
│   │   │   ├── correlation.middleware.ts
│   │   │   ├── error.middleware.ts
│   │   │   └── validation.middleware.ts
│   │   ├── routes/
│   │   │   ├── clients.routes.ts
│   │   │   ├── customers.routes.ts
│   │   │   ├── products.routes.ts
│   │   │   ├── projects.routes.ts
│   │   │   ├── repositories.routes.ts
│   │   │   ├── agents.routes.ts
│   │   │   ├── change-requests.routes.ts
│   │   │   ├── activity-agents.routes.ts
│   │   │   ├── notifications.routes.ts
│   │   │   └── health.routes.ts
│   │   ├── server.ts                 # Express + Socket.io setup
│   │   └── router.ts                 # Route aggregation
│   ├── workflows/                    # Temporal workflow definitions
│   │   ├── cr.workflow.ts
│   │   ├── phase.workflow.ts
│   │   └── activities/
│   │       ├── design.activities.ts
│   │       ├── planning.activities.ts
│   │       ├── implementation.activities.ts
│   │       └── review.activities.ts
│   ├── agents/                       # Agent implementations
│   │   ├── base.agent.ts
│   │   ├── claude-code.agent.ts
│   │   ├── human.agent.ts
│   │   └── null.agent.ts
│   ├── services/                     # Business logic
│   │   ├── client.service.ts
│   │   ├── customer.service.ts
│   │   ├── product.service.ts
│   │   ├── project.service.ts
│   │   ├── repository.service.ts
│   │   ├── change-request.service.ts
│   │   ├── agent.service.ts
│   │   ├── activity-agent.service.ts
│   │   ├── notification.service.ts
│   │   ├── event.service.ts
│   │   └── git.service.ts
│   ├── shared/                       # Cross-cutting concerns
│   │   ├── interfaces/
│   │   │   ├── logger.interface.ts
│   │   │   ├── config.interface.ts
│   │   │   ├── database.interface.ts
│   │   │   ├── cache.interface.ts
│   │   │   ├── event-bus.interface.ts
│   │   │   └── health.interface.ts
│   │   ├── logging/
│   │   │   ├── logger.ts             # ILogger implementation (pino)
│   │   │   ├── correlation.ts        # CorrelationID generation + AsyncLocalStorage
│   │   │   └── transports.ts         # Async JSON transport config
│   │   ├── config/
│   │   │   ├── env.ts                # Environment variable loading + validation
│   │   │   └── app-config.ts         # IAppConfig implementation
│   │   ├── errors/
│   │   │   ├── base.error.ts
│   │   │   ├── validation.error.ts
│   │   │   ├── not-found.error.ts
│   │   │   └── conflict.error.ts
│   │   ├── types/
│   │   │   ├── enums.ts              # All status enums, activity types
│   │   │   └── common.ts             # Shared type definitions
│   │   └── utils/
│   │       ├── id.ts                 # UUID generation
│   │       └── slug.ts               # Slug generation for CR branches
│   ├── workers/
│   │   └── temporal.worker.ts        # Temporal worker registration
│   └── main.ts                       # Entry point — starts API + worker
├── tests/
│   ├── integration/
│   ├── unit/
│   └── smoke/
├── .env.example
├── .eslintrc.cjs
├── .prettierrc
├── tsconfig.json
├── package.json
└── jest.config.ts
```

### 1.2 TypeScript Configuration

```jsonc
// tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "lib": ["ES2022"],
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "noPropertyAccessFromIndexSignature": true,
    "noFallthroughCasesInSwitch": true,
    "forceConsistentCasingInFileNames": true,
    "exactOptionalPropertyTypes": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "paths": {
      "@api/*": ["./src/api/*"],
      "@services/*": ["./src/services/*"],
      "@agents/*": ["./src/agents/*"],
      "@workflows/*": ["./src/workflows/*"],
      "@shared/*": ["./src/shared/*"]
    },
    "baseUrl": "."
  },
  "include": ["src/**/*.ts", "prisma/seed.ts"],
  "exclude": ["node_modules", "dist", "tests"]
}
```

### 1.3 ESLint Configuration

```javascript
// .eslintrc.cjs
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    project: './tsconfig.json',
    tsconfigRootDir: __dirname,
  },
  plugins: ['@typescript-eslint', 'import', 'security'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/strict-type-checked',
    'plugin:@typescript-eslint/stylistic-type-checked',
    'plugin:import/typescript',
    'plugin:security/recommended-legacy',
    'prettier', // Must be last — disables formatting rules
  ],
  rules: {
    // Zero warnings policy — everything is an error or off
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    '@typescript-eslint/explicit-function-return-type': ['error', {
      allowExpressions: true,
      allowTypedFunctionExpressions: true,
    }],
    '@typescript-eslint/no-floating-promises': 'error',
    '@typescript-eslint/no-misused-promises': 'error',
    '@typescript-eslint/prefer-readonly': 'error',
    '@typescript-eslint/switch-exhaustiveness-check': 'error',
    'import/order': ['error', {
      groups: [
        'builtin',
        'external',
        'internal',
        'parent',
        'sibling',
        'index',
      ],
      'newlines-between': 'always',
      alphabetize: { order: 'asc' },
    }],
    'import/no-cycle': 'error',
    'no-console': 'error', // Force use of structured logger
    'eqeqeq': ['error', 'always'],
    'no-return-await': 'error',
  },
  overrides: [
    {
      files: ['tests/**/*.ts'],
      rules: {
        '@typescript-eslint/no-explicit-any': 'off',
        '@typescript-eslint/no-unsafe-assignment': 'off',
      },
    },
  ],
};
```

### 1.4 Prettier Configuration

```json
// .prettierrc
{
  "semi": true,
  "trailingComma": "all",
  "singleQuote": true,
  "printWidth": 100,
  "tabWidth": 2,
  "endOfLine": "lf",
  "arrowParens": "always",
  "bracketSpacing": true
}
```

### 1.5 Husky + lint-staged

```json
// package.json (relevant sections)
{
  "scripts": {
    "dev": "tsx watch src/main.ts",
    "build": "tsc",
    "start": "node dist/main.js",
    "lint": "eslint 'src/**/*.ts' --max-warnings 0",
    "lint:fix": "eslint 'src/**/*.ts' --fix --max-warnings 0",
    "typecheck": "tsc --noEmit",
    "format": "prettier --write 'src/**/*.ts'",
    "format:check": "prettier --check 'src/**/*.ts'",
    "test": "jest",
    "test:unit": "jest --testPathPattern=tests/unit",
    "test:integration": "jest --testPathPattern=tests/integration",
    "test:smoke": "jest --testPathPattern=tests/smoke",
    "db:generate": "prisma generate",
    "db:migrate": "prisma migrate dev",
    "db:migrate:deploy": "prisma migrate deploy",
    "db:seed": "tsx prisma/seed.ts",
    "db:reset": "prisma migrate reset --force",
    "prepare": "husky"
  },
  "lint-staged": {
    "src/**/*.ts": [
      "eslint --max-warnings 0",
      "prettier --check"
    ]
  }
}
```

```bash
# .husky/pre-commit
npx lint-staged
npm run typecheck
npm run test:unit -- --passWithNoTests --bail
```

The pre-commit pipeline enforces: **lint (zero warnings) -> typecheck (strict) -> unit tests (bail on first failure)**. This runs only on staged files for lint/format, full project for typecheck, and all unit tests.

---

## 2. Docker Compose

### 2.1 Compose File

```yaml
# docker/docker-compose.yml
version: '3.8'

services:
  # ---------- PostgreSQL ----------
  postgres:
    image: postgres:15-alpine
    container_name: rogo-postgres
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${POSTGRES_USER:-rogo}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-rogo_dev_password}
      POSTGRES_DB: ${POSTGRES_DB:-rogo}
    ports:
      - '${POSTGRES_PORT:-5432}:5432'
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U ${POSTGRES_USER:-rogo} -d ${POSTGRES_DB:-rogo}']
      interval: 5s
      timeout: 3s
      retries: 10
      start_period: 10s
    networks:
      - rogo-net

  # ---------- Redis ----------
  redis:
    image: redis:7-alpine
    container_name: rogo-redis
    restart: unless-stopped
    command: >
      redis-server
      --appendonly yes
      --maxmemory 256mb
      --maxmemory-policy noeviction
    ports:
      - '${REDIS_PORT:-6379}:6379'
    volumes:
      - redis_data:/data
    healthcheck:
      test: ['CMD', 'redis-cli', 'ping']
      interval: 5s
      timeout: 3s
      retries: 10
      start_period: 5s
    networks:
      - rogo-net

  # ---------- Temporal Server ----------
  temporal:
    image: temporalio/auto-setup:1.24
    container_name: rogo-temporal
    restart: unless-stopped
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      DB: postgresql
      DB_PORT: 5432
      POSTGRES_USER: ${POSTGRES_USER:-rogo}
      POSTGRES_PWD: ${POSTGRES_PASSWORD:-rogo_dev_password}
      POSTGRES_SEEDS: postgres
      DYNAMIC_CONFIG_FILE_PATH: /etc/temporal/dynamicconfig.yaml
      TEMPORAL_ADDRESS: temporal:7233
    ports:
      - '${TEMPORAL_PORT:-7233}:7233'
    volumes:
      - ./temporal/dynamicconfig.yaml:/etc/temporal/dynamicconfig.yaml:ro
    healthcheck:
      test: ['CMD', 'tctl', '--address', 'temporal:7233', 'cluster', 'health']
      interval: 10s
      timeout: 5s
      retries: 15
      start_period: 30s
    networks:
      - rogo-net

  # ---------- Temporal UI ----------
  temporal-ui:
    image: temporalio/ui:2.26.2
    container_name: rogo-temporal-ui
    restart: unless-stopped
    depends_on:
      temporal:
        condition: service_healthy
    environment:
      TEMPORAL_ADDRESS: temporal:7233
      TEMPORAL_CORS_ORIGINS: http://localhost:3000
    ports:
      - '${TEMPORAL_UI_PORT:-8080}:8080'
    networks:
      - rogo-net

  # ---------- Application ----------
  app:
    build:
      context: ..
      dockerfile: docker/Dockerfile
    container_name: rogo-app
    restart: unless-stopped
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
      temporal:
        condition: service_healthy
    environment:
      NODE_ENV: development
      DATABASE_URL: postgresql://${POSTGRES_USER:-rogo}:${POSTGRES_PASSWORD:-rogo_dev_password}@postgres:5432/${POSTGRES_DB:-rogo}?schema=public
      REDIS_URL: redis://redis:6379
      TEMPORAL_ADDRESS: temporal:7233
      TEMPORAL_NAMESPACE: rogo
      PORT: 4000
    ports:
      - '${APP_PORT:-4000}:4000'
    volumes:
      - ../src:/app/src:ro           # Hot-reload in dev
      - git_workspaces:/app/workspaces  # Git bare clones + worktrees
    healthcheck:
      test: ['CMD', 'wget', '-qO-', 'http://localhost:4000/api/v1/health']
      interval: 10s
      timeout: 5s
      retries: 10
      start_period: 20s
    networks:
      - rogo-net

volumes:
  postgres_data:
  redis_data:
  git_workspaces:

networks:
  rogo-net:
    driver: bridge
```

### 2.2 Dockerfile

```dockerfile
# docker/Dockerfile
FROM node:20-alpine AS base
WORKDIR /app

# ---------- Dependencies ----------
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

# ---------- Build ----------
FROM deps AS build
COPY tsconfig.json ./
COPY prisma ./prisma/
COPY src ./src/
RUN npx prisma generate
RUN npm run build

# ---------- Production ----------
FROM base AS production
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY package.json ./

RUN apk add --no-cache git

EXPOSE 4000
CMD ["node", "dist/main.js"]
```

### 2.3 Temporal Dynamic Config

```yaml
# docker/temporal/dynamicconfig.yaml
# Temporal server tuning for local development
system.forceSearchAttributesCacheRefreshOnRead:
  - value: true
limit.maxIDLength:
  - value: 255
frontend.keepAliveMaxConnectionAge:
  - value: 5m
```

### 2.4 Environment File

```bash
# .env.example

# ---------- Application ----------
NODE_ENV=development
PORT=4000
LOG_LEVEL=debug            # trace | debug | info | warn | error | fatal

# ---------- PostgreSQL ----------
POSTGRES_USER=rogo
POSTGRES_PASSWORD=rogo_dev_password
POSTGRES_DB=rogo
POSTGRES_PORT=5432
DATABASE_URL=postgresql://rogo:rogo_dev_password@localhost:5432/rogo?schema=public

# ---------- Redis ----------
REDIS_URL=redis://localhost:6379
REDIS_PORT=6379

# ---------- Temporal ----------
TEMPORAL_ADDRESS=localhost:7233
TEMPORAL_NAMESPACE=rogo
TEMPORAL_PORT=7233
TEMPORAL_UI_PORT=8080

# ---------- Auth0 ----------
AUTH0_DOMAIN=your-tenant.auth0.com
AUTH0_AUDIENCE=https://api.rogo.local
AUTH0_CLIENT_ID=
AUTH0_CLIENT_SECRET=

# ---------- AI Agents ----------
# Claude runs on the operator's subscription only — there is no Anthropic API
# key (_plans/llm-provider-design D13). From `claude setup-token`.
CLAUDE_CODE_OAUTH_TOKEN=

# ---------- GitHub ----------
GITHUB_APP_ID=
GITHUB_PRIVATE_KEY_PATH=./secrets/github-app.pem
GITHUB_WEBHOOK_SECRET=

# ---------- Git Workspaces ----------
GIT_WORKSPACE_ROOT=./workspaces
```

---

## 3. Database (Prisma)

### 3.1 Prisma Schema

The schema below maps all entities from `mvp_entities.md` to Prisma models. It follows the MVP entity model exactly — org structure, configuration, runtime, and audit.

```prisma
// prisma/schema.prisma

generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

// ──────────────────────────────────────────────────
// 1. Org Structure
// ──────────────────────────────────────────────────

model Client {
  id          String   @id @default(uuid()) @db.Uuid
  name        String   @db.VarChar(255)
  description String?  @db.Text
  settings    Json     @default("{}")
  isActive    Boolean  @default(true) @map("is_active")
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz
  updatedAt   DateTime @updatedAt @map("updated_at") @db.Timestamptz

  customers Customer[]

  @@index([name])
  @@index([isActive])
  @@map("clients")
}

model Customer {
  id          String   @id @default(uuid()) @db.Uuid
  clientId    String   @map("client_id") @db.Uuid
  name        String   @db.VarChar(255)
  description String?  @db.Text
  settings    Json     @default("{}")
  isActive    Boolean  @default(true) @map("is_active")
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz
  updatedAt   DateTime @updatedAt @map("updated_at") @db.Timestamptz

  client   Client    @relation(fields: [clientId], references: [id], onDelete: Cascade)
  products Product[]

  @@unique([clientId, name])
  @@index([clientId])
  @@index([isActive])
  @@map("customers")
}

model Product {
  id          String   @id @default(uuid()) @db.Uuid
  customerId  String   @map("customer_id") @db.Uuid
  name        String   @db.VarChar(255)
  description String?  @db.Text
  settings    Json     @default("{}")
  isActive    Boolean  @default(true) @map("is_active")
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz
  updatedAt   DateTime @updatedAt @map("updated_at") @db.Timestamptz

  customer Customer  @relation(fields: [customerId], references: [id], onDelete: Cascade)
  projects Project[]

  @@unique([customerId, name])
  @@index([customerId])
  @@index([isActive])
  @@map("products")
}

model Project {
  id          String   @id @default(uuid()) @db.Uuid
  productId   String   @map("product_id") @db.Uuid
  name        String   @db.VarChar(255)
  description String?  @db.Text
  settings    Json     @default("{}")
  isActive    Boolean  @default(true) @map("is_active")
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz
  updatedAt   DateTime @updatedAt @map("updated_at") @db.Timestamptz

  product      Product      @relation(fields: [productId], references: [id], onDelete: Cascade)
  repositories Repository[]

  @@unique([productId, name])
  @@index([productId])
  @@index([isActive])
  @@map("projects")
}

model Repository {
  id             String   @id @default(uuid()) @db.Uuid
  projectId      String   @map("project_id") @db.Uuid
  name           String   @db.VarChar(255)
  description    String?  @db.Text
  repoUrl        String   @map("repo_url") @db.Text
  defaultBranch  String   @default("develop") @map("default_branch") @db.VarChar(255)
  clonePath      String?  @map("clone_path") @db.Text
  settings       Json     @default("{}")
  isActive       Boolean  @default(true) @map("is_active")
  createdAt      DateTime @default(now()) @map("created_at") @db.Timestamptz
  updatedAt      DateTime @updatedAt @map("updated_at") @db.Timestamptz

  project        Project          @relation(fields: [projectId], references: [id], onDelete: Cascade)
  changeRequests ChangeRequest[]
  activityAgents ActivityAgent[]

  @@unique([projectId, name])
  @@index([projectId])
  @@index([isActive])
  @@map("repositories")
}

// ──────────────────────────────────────────────────
// 2. Configuration
// ──────────────────────────────────────────────────

model Agent {
  id            String   @id @default(uuid()) @db.Uuid
  name          String   @unique @db.VarChar(255)
  description   String?  @db.Text
  type          String   @db.VarChar(100) // claude_code, human, null
  configuration Json     @default("{}")
  isActive      Boolean  @default(true) @map("is_active")
  createdAt     DateTime @default(now()) @map("created_at") @db.Timestamptz
  updatedAt     DateTime @updatedAt @map("updated_at") @db.Timestamptz

  activityAgents  ActivityAgent[]
  activityRecords ActivityRecord[]
  agentSessions   AgentSession[]
  fileArtifacts   FileArtifact[]

  @@index([type])
  @@index([isActive])
  @@map("agents")
}

// Activities are seeded — they define the work types the workflow can execute.
// PK is the activity_type string, not a UUID.
model Activity {
  activityType String @id @map("activity_type") @db.VarChar(100)
  displayName  String @map("display_name") @db.VarChar(255)
  description  String? @db.Text
  mode         String @db.VarChar(20) // agent | system
  sortOrder    Int    @default(0) @map("sort_order")
  isActive     Boolean @default(true) @map("is_active")
  createdAt    DateTime @default(now()) @map("created_at") @db.Timestamptz

  activityAgents  ActivityAgent[]
  activityRecords ActivityRecord[]

  @@index([mode])
  @@map("activities")
}

// Maps an Agent to an Activity at a scope level.
// Resolution order: change_request > repository > customer > client > global
model ActivityAgent {
  id               String  @id @default(uuid()) @db.Uuid
  activityType     String  @map("activity_type") @db.VarChar(100)
  agentId          String? @map("agent_id") @db.Uuid // null = skip (null agent)
  scopeLevel       String  @map("scope_level") @db.VarChar(50) // global, client, customer, repository, change_request
  scopeId          String? @map("scope_id") @db.Uuid // null for global scope
  repositoryId     String? @map("repository_id") @db.Uuid // denormalized for fast repo-level queries
  changeRequestId  String? @map("change_request_id") @db.Uuid // denormalized for CR-level queries
  createdAt        DateTime @default(now()) @map("created_at") @db.Timestamptz
  updatedAt        DateTime @updatedAt @map("updated_at") @db.Timestamptz

  activity      Activity       @relation(fields: [activityType], references: [activityType])
  agent         Agent?         @relation(fields: [agentId], references: [id])
  repository    Repository?    @relation(fields: [repositoryId], references: [id], onDelete: Cascade)
  changeRequest ChangeRequest? @relation(fields: [changeRequestId], references: [id], onDelete: Cascade)

  @@unique([activityType, scopeLevel, scopeId])
  @@index([activityType])
  @@index([scopeLevel, scopeId])
  @@index([repositoryId])
  @@index([changeRequestId])
  @@map("activity_agents")
}

// ──────────────────────────────────────────────────
// 3. Runtime
// ──────────────────────────────────────────────────

model ChangeRequest {
  id                String    @id @default(uuid()) @db.Uuid
  repositoryId      String    @map("repository_id") @db.Uuid
  title             String    @db.VarChar(500)
  description       String?   @db.Text
  status            String    @default("draft") @db.VarChar(100)
  currentPhase      String?   @map("current_phase") @db.VarChar(100)
  featureBranchName String?   @map("feature_branch_name") @db.VarChar(255)
  targetBranch      String    @default("develop") @map("target_branch") @db.VarChar(255)
  prUrl             String?   @map("pr_url") @db.Text
  worktreePath      String?   @map("worktree_path") @db.Text
  temporalWorkflowId String?  @map("temporal_workflow_id") @db.VarChar(255)
  crNumber          Int       @map("cr_number") // Sequential within repo
  slug              String    @db.VarChar(255)
  createdBy         String?   @map("created_by") @db.VarChar(255) // Auth0 user ID
  createdAt         DateTime  @default(now()) @map("created_at") @db.Timestamptz
  updatedAt         DateTime  @updatedAt @map("updated_at") @db.Timestamptz
  startedAt         DateTime? @map("started_at") @db.Timestamptz
  completedAt       DateTime? @map("completed_at") @db.Timestamptz
  pausedAt          DateTime? @map("paused_at") @db.Timestamptz
  metadata          Json      @default("{}")
  isArchived        Boolean   @default(false) @map("is_archived")

  repository          Repository          @relation(fields: [repositoryId], references: [id], onDelete: Cascade)
  implementationPhases ImplementationPhase[]
  activityRecords     ActivityRecord[]
  activityAgents      ActivityAgent[]
  fileArtifacts       FileArtifact[]
  codeChanges         CodeChange[]
  stepComments        StepComment[]
  notifications       Notification[]
  eventLogs           EventLog[]

  @@unique([repositoryId, crNumber])
  @@index([repositoryId])
  @@index([status])
  @@index([createdBy])
  @@index([createdAt(sort: Desc)])
  @@map("change_requests")
}

model ImplementationPhase {
  id              String    @id @default(uuid()) @db.Uuid
  changeRequestId String    @map("change_request_id") @db.Uuid
  phaseNumber     Int       @map("phase_number")
  phaseName       String    @map("phase_name") @db.VarChar(255)
  description     String?   @db.Text
  status          String    @default("pending") @db.VarChar(100)
  commitSha       String?   @map("commit_sha") @db.VarChar(40)
  commitMessage   String?   @map("commit_message") @db.Text
  startedAt       DateTime? @map("started_at") @db.Timestamptz
  completedAt     DateTime? @map("completed_at") @db.Timestamptz
  createdAt       DateTime  @default(now()) @map("created_at") @db.Timestamptz
  updatedAt       DateTime  @updatedAt @map("updated_at") @db.Timestamptz

  changeRequest   ChangeRequest    @relation(fields: [changeRequestId], references: [id], onDelete: Cascade)
  activityRecords ActivityRecord[]
  codeChanges     CodeChange[]

  @@unique([changeRequestId, phaseNumber])
  @@index([changeRequestId])
  @@index([status])
  @@map("implementation_phases")
}

model ActivityRecord {
  id              String    @id @default(uuid()) @db.Uuid
  changeRequestId String    @map("change_request_id") @db.Uuid
  phaseId         String?   @map("phase_id") @db.Uuid
  activityType    String    @map("activity_type") @db.VarChar(100)
  agentId         String?   @map("agent_id") @db.Uuid
  status          String    @default("pending") @db.VarChar(100)
  attemptNumber   Int       @default(1) @map("attempt_number")
  maxAttempts     Int       @default(3) @map("max_attempts")
  inputData       Json?     @map("input_data")
  outputData      Json?     @map("output_data")
  errorMessage    String?   @map("error_message") @db.Text
  correlationId   String?   @map("correlation_id") @db.VarChar(255)
  startedAt       DateTime? @map("started_at") @db.Timestamptz
  completedAt     DateTime? @map("completed_at") @db.Timestamptz
  createdAt       DateTime  @default(now()) @map("created_at") @db.Timestamptz
  updatedAt       DateTime  @updatedAt @map("updated_at") @db.Timestamptz

  changeRequest ChangeRequest        @relation(fields: [changeRequestId], references: [id], onDelete: Cascade)
  phase         ImplementationPhase? @relation(fields: [phaseId], references: [id], onDelete: Cascade)
  activity      Activity             @relation(fields: [activityType], references: [activityType])
  agent         Agent?               @relation(fields: [agentId], references: [id])
  stepComments  StepComment[]
  agentSessions AgentSession[]
  fileArtifacts FileArtifact[]

  @@index([changeRequestId])
  @@index([phaseId])
  @@index([activityType])
  @@index([status])
  @@index([agentId])
  @@index([createdAt(sort: Desc)])
  @@map("activity_records")
}

model StepComment {
  id               String   @id @default(uuid()) @db.Uuid
  activityRecordId String   @map("activity_record_id") @db.Uuid
  changeRequestId  String   @map("change_request_id") @db.Uuid
  authorType       String   @map("author_type") @db.VarChar(50) // agent, user, system
  authorId         String?  @map("author_id") @db.VarChar(255)
  commentText      String   @map("comment_text") @db.Text
  isResolved       Boolean  @default(false) @map("is_resolved")
  createdAt        DateTime @default(now()) @map("created_at") @db.Timestamptz

  activityRecord ActivityRecord @relation(fields: [activityRecordId], references: [id], onDelete: Cascade)
  changeRequest  ChangeRequest  @relation(fields: [changeRequestId], references: [id], onDelete: Cascade)

  @@index([activityRecordId])
  @@index([changeRequestId])
  @@index([createdAt(sort: Desc)])
  @@map("step_comments")
}

model AgentSession {
  id               String    @id @default(uuid()) @db.Uuid
  activityRecordId String    @map("activity_record_id") @db.Uuid
  agentId          String    @map("agent_id") @db.Uuid
  status           String    @default("active") @db.VarChar(50) // active, completed, failed
  tokensInput      Int       @default(0) @map("tokens_input")
  tokensOutput     Int       @default(0) @map("tokens_output")
  // Nullable, three facts: a number is the provider's reported charge, 0 is
  // genuinely free (a local unauthenticated endpoint), NULL is "billed, amount
  // not reported". `_plans/audit-step-tokens-cost-and-time.md`.
  apiCostUsd       Decimal?  @map("api_cost_usd") @db.Decimal(14, 10)
  answeredModel    String?   @map("answered_model") @db.VarChar(100)
  model            String?   @db.VarChar(100)
  startedAt        DateTime  @default(now()) @map("started_at") @db.Timestamptz
  endedAt          DateTime? @map("ended_at") @db.Timestamptz
  errorMessage     String?   @map("error_message") @db.Text
  metadata         Json      @default("{}")

  activityRecord ActivityRecord @relation(fields: [activityRecordId], references: [id], onDelete: Cascade)
  agent          Agent          @relation(fields: [agentId], references: [id])

  @@index([activityRecordId])
  @@index([agentId])
  @@index([startedAt(sort: Desc)])
  @@map("agent_sessions")
}

model FileArtifact {
  id               String   @id @default(uuid()) @db.Uuid
  changeRequestId  String   @map("change_request_id") @db.Uuid
  activityRecordId String?  @map("activity_record_id") @db.Uuid
  agentId          String?  @map("created_by_agent_id") @db.Uuid
  artifactType     String   @map("artifact_type") @db.VarChar(100) // requirements, design_doc, plan, phase_plan, review_findings
  scopeLevel       String   @map("scope_level") @db.VarChar(50) // cr, phase, activity
  scopeId          String   @map("scope_id") @db.Uuid
  storageType      String   @default("git") @map("storage_type") @db.VarChar(20) // git, data
  gitPath          String?  @map("git_path") @db.VarChar(1000)
  gitSha           String?  @map("git_sha") @db.VarChar(40)
  metadata         Json     @default("{}")
  createdAt        DateTime @default(now()) @map("created_at") @db.Timestamptz

  changeRequest  ChangeRequest   @relation(fields: [changeRequestId], references: [id], onDelete: Cascade)
  activityRecord ActivityRecord? @relation(fields: [activityRecordId], references: [id], onDelete: SetNull)
  agent          Agent?          @relation(fields: [agentId], references: [id])

  @@index([changeRequestId])
  @@index([artifactType])
  @@index([createdAt(sort: Desc)])
  @@map("file_artifacts")
}

model CodeChange {
  id              String   @id @default(uuid()) @db.Uuid
  changeRequestId String   @map("change_request_id") @db.Uuid
  phaseId         String?  @map("phase_id") @db.Uuid
  filePath        String   @map("file_path") @db.VarChar(1000)
  changeType      String   @map("change_type") @db.VarChar(50) // added, modified, deleted, renamed
  diffContent     String?  @map("diff_content") @db.Text
  linesAdded      Int      @default(0) @map("lines_added")
  linesDeleted    Int      @default(0) @map("lines_deleted")
  createdAt       DateTime @default(now()) @map("created_at") @db.Timestamptz

  changeRequest ChangeRequest        @relation(fields: [changeRequestId], references: [id], onDelete: Cascade)
  phase         ImplementationPhase? @relation(fields: [phaseId], references: [id], onDelete: Cascade)

  @@index([changeRequestId])
  @@index([phaseId])
  @@index([filePath])
  @@map("code_changes")
}

// ──────────────────────────────────────────────────
// 4. Audit
// ──────────────────────────────────────────────────

model Notification {
  id              String    @id @default(uuid()) @db.Uuid
  changeRequestId String?   @map("change_request_id") @db.Uuid
  recipientUserId String    @map("recipient_user_id") @db.VarChar(255) // Auth0 user ID
  type            String    @db.VarChar(100) // blocker, approval_needed, workflow_complete, info
  severity        String    @default("info") @db.VarChar(50) // info, warning, error, blocker
  title           String    @db.VarChar(500)
  message         String?   @db.Text
  isRead          Boolean   @default(false) @map("is_read")
  readAt          DateTime? @map("read_at") @db.Timestamptz
  createdAt       DateTime  @default(now()) @map("created_at") @db.Timestamptz

  changeRequest ChangeRequest? @relation(fields: [changeRequestId], references: [id], onDelete: Cascade)

  @@index([recipientUserId])
  @@index([changeRequestId])
  @@index([isRead])
  @@index([createdAt(sort: Desc)])
  @@map("notifications")
}

model EventLog {
  id              String   @id @default(uuid()) @db.Uuid
  eventType       String   @map("event_type") @db.VarChar(100)
  entityType      String?  @map("entity_type") @db.VarChar(100)
  entityId        String?  @map("entity_id") @db.Uuid
  changeRequestId String?  @map("change_request_id") @db.Uuid
  userId          String?  @map("user_id") @db.VarChar(255)
  correlationId   String?  @map("correlation_id") @db.VarChar(255)
  eventData       Json?    @map("event_data")
  createdAt       DateTime @default(now()) @map("created_at") @db.Timestamptz

  changeRequest ChangeRequest? @relation(fields: [changeRequestId], references: [id], onDelete: Cascade)

  @@index([eventType])
  @@index([entityType, entityId])
  @@index([changeRequestId])
  @@index([correlationId])
  @@index([createdAt(sort: Desc)])
  @@map("event_log")
}
```

### 3.2 Migration Strategy

1. **Development**: Use `prisma migrate dev` — creates and applies migrations, regenerates the client.
2. **CI/Production**: Use `prisma migrate deploy` — applies pending migrations only, no generation.
3. **Reset**: `prisma migrate reset --force` — drops and recreates (dev only).
4. **Naming convention**: Migrations are named descriptively: `20260402_001_init_org_structure`, `20260402_002_add_configuration_tables`, etc.

Migrations are committed to the repository. The seed script runs after migration via `prisma db seed`.

### 3.3 Connection Pooling

Prisma uses a single connection pool per process. Configuration via `DATABASE_URL` query params:

```
postgresql://rogo:password@localhost:5432/rogo?schema=public&connection_limit=20&pool_timeout=10
```

| Parameter | Dev | Production |
|-----------|-----|------------|
| `connection_limit` | 10 | 20 |
| `pool_timeout` | 10s | 10s |

For MVP v1 with a single app process, the default pool is sufficient. Prisma manages connection lifecycle automatically.

### 3.4 Database Access Interface (DIP)

All services depend on the database through an abstraction, not the Prisma client directly. This enables testing with in-memory implementations and future ORM swaps.

```typescript
// src/shared/interfaces/database.interface.ts

import { PrismaClient } from '@prisma/client';

/**
 * Database connection abstraction.
 * All services receive this instead of PrismaClient directly.
 *
 * For MVP v1, the implementation wraps PrismaClient. The interface
 * exists so services can be tested with a mock/in-memory DB and
 * so the ORM can be swapped without touching service code.
 */
export interface IDatabase {
  readonly client: PrismaClient;

  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isHealthy(): Promise<boolean>;
}
```

The concrete implementation:

```typescript
// src/shared/database.ts

import { PrismaClient } from '@prisma/client';

import { IDatabase } from './interfaces/database.interface.js';
import { ILogger } from './interfaces/logger.interface.js';

export class PrismaDatabase implements IDatabase {
  public readonly client: PrismaClient;

  constructor(private readonly logger: ILogger) {
    this.client = new PrismaClient({
      log: [
        { emit: 'event', level: 'query' },
        { emit: 'event', level: 'error' },
      ],
    });
  }

  async connect(): Promise<void> {
    await this.client.$connect();
    this.logger.info('Database connected');
  }

  async disconnect(): Promise<void> {
    await this.client.$disconnect();
    this.logger.info('Database disconnected');
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.client.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }
}
```

---

## 4. Redis

### 4.1 Connection Interface and Config

```typescript
// src/shared/interfaces/cache.interface.ts

/**
 * Redis connection abstraction.
 * Covers both key-value cache and stream operations.
 */
export interface ICache {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isHealthy(): Promise<boolean>;

  // Key-value operations (future use)
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
}
```

```typescript
// src/shared/interfaces/event-bus.interface.ts

/**
 * Event bus abstraction for publishing and consuming stream events.
 * Backed by Redis Streams for MVP v1.
 */
export interface IEventBus {
  /**
   * Publish an event to a stream.
   */
  publish(stream: string, event: StreamEvent): Promise<string>;

  /**
   * Subscribe to a stream with a consumer group.
   * Callback invoked for each new event.
   */
  subscribe(
    stream: string,
    group: string,
    consumer: string,
    handler: (event: StreamEvent) => Promise<void>,
  ): Promise<void>;

  /**
   * Acknowledge processing of an event.
   */
  ack(stream: string, group: string, id: string): Promise<void>;

  /**
   * Read recent events from a stream (for UI reconnection / catch-up).
   */
  readRecent(stream: string, count: number): Promise<StreamEvent[]>;
}

export interface StreamEvent {
  id?: string; // Set by Redis on publish
  type: string;
  timestamp: string;
  correlationId: string;
  changeRequestId?: string;
  data: Record<string, unknown>;
}
```

### 4.2 Stream Naming Conventions

All Redis keys are prefixed with `rogo:` to avoid collisions.

| Stream | Pattern | Purpose |
|--------|---------|---------|
| CR events | `rogo:cr:{crId}:events` | Activity status changes, workflow transitions |
| CR logs | `rogo:cr:{crId}:logs` | Agent output, structured log entries (real-time) |
| Notifications | `rogo:notifications` | User-facing notification events |
| System events | `rogo:system:events` | Health changes, worker status |

### 4.3 Consumer Group Setup

Consumer groups are created on first subscribe. Each consumer group tracks its own read position independently.

| Stream Pattern | Consumer Group | Consumers | Purpose |
|----------------|---------------|-----------|---------|
| `rogo:cr:*:events` | `socketio-adapter` | `socket-{instanceId}` | Push events to Socket.io rooms |
| `rogo:cr:*:events` | `event-archiver` | `archiver-1` | Archive to PostgreSQL `event_log` |
| `rogo:cr:*:logs` | `socketio-adapter` | `socket-{instanceId}` | Stream agent logs to UI |
| `rogo:cr:*:logs` | `log-archiver` | `archiver-1` | Archive agent logs to PostgreSQL |
| `rogo:notifications` | `notification-handler` | `handler-1` | Persist to DB, push to UI |

Groups are created idempotently at worker startup:

```typescript
// Consumer group creation (idempotent — ignores BUSYGROUP error)
async function ensureConsumerGroup(
  redis: RedisClient,
  stream: string,
  group: string,
): Promise<void> {
  try {
    await redis.xGroupCreate(stream, group, '0', { MKSTREAM: true });
  } catch (err: unknown) {
    // BUSYGROUP means group already exists — safe to ignore
    if (err instanceof Error && !err.message.includes('BUSYGROUP')) {
      throw err;
    }
  }
}
```

### 4.4 Stream Retention

Events are trimmed after archival. Default retention: keep the last 10,000 entries per stream, or events younger than 24 hours (whichever is greater). The archiver must run frequently enough to avoid data loss before trimming.

```typescript
// Trim after archival
await redis.xTrimMaxLen(stream, 10000, { APPROXIMATE: true });
```

---

## 5. Temporal

### 5.1 Server Configuration

Temporal runs via the `temporalio/auto-setup` Docker image, which automatically:
- Creates the Temporal system database in PostgreSQL
- Applies schema migrations
- Registers the default namespace

For the Rogo namespace, we register it at app startup.

### 5.2 Namespace Setup

The `rogo` namespace is created on first startup if it does not exist:

```typescript
// src/workers/temporal.setup.ts

import { Connection, Client } from '@temporalio/client';

import { ILogger } from '@shared/interfaces/logger.interface.js';

export async function ensureTemporalNamespace(
  address: string,
  namespace: string,
  logger: ILogger,
): Promise<void> {
  const connection = await Connection.connect({ address });

  try {
    const client = new Client({ connection, namespace });
    // If we can describe the namespace, it exists
    await client.workflow.list({ query: 'ExecutionStatus = "Running"' }).next();
    logger.info('Temporal namespace verified', { namespace });
  } catch {
    // Namespace doesn't exist — Temporal auto-setup creates "default".
    // For a custom namespace, use tctl or the Temporal CLI at deploy time.
    logger.warn('Temporal namespace may need manual creation', { namespace });
  } finally {
    await connection.close();
  }
}
```

At deploy time (Docker entrypoint or init container):

```bash
# Create the rogo namespace if it doesn't exist
tctl --address temporal:7233 namespace register --namespace rogo \
  --retention 7 \
  --description "Rogo MVP v1 workflow namespace"
```

### 5.3 Worker Registration

A single worker process registers all workflow and activity types. For MVP v1, the worker runs in the same process as the API server.

```typescript
// src/workers/temporal.worker.ts

import { NativeConnection, Worker } from '@temporalio/worker';

import { ILogger } from '@shared/interfaces/logger.interface.js';

export interface TemporalWorkerConfig {
  address: string;
  namespace: string;
  taskQueue: string;
}

export async function startTemporalWorker(
  config: TemporalWorkerConfig,
  logger: ILogger,
): Promise<Worker> {
  const connection = await NativeConnection.connect({
    address: config.address,
  });

  const worker = await Worker.create({
    connection,
    namespace: config.namespace,
    taskQueue: config.taskQueue,
    workflowsPath: new URL('../workflows/index.js', import.meta.url).pathname,
    activities: await import('../workflows/activities/index.js'),
  });

  logger.info('Temporal worker started', {
    namespace: config.namespace,
    taskQueue: config.taskQueue,
  });

  return worker;
}
```

### 5.4 Task Queue

MVP v1 uses a single task queue:

| Task Queue | Purpose |
|------------|---------|
| `rogo-main` | All workflows and activities |

If performance requires it later, activities can be split into separate queues (e.g., `rogo-agents` for long-running agent activities, `rogo-system` for fast system activities).

### 5.5 Temporal Client Interface (DIP)

Services interact with Temporal through an abstraction:

```typescript
// src/shared/interfaces/temporal.interface.ts

export interface ITemporalClient {
  startWorkflow<T>(
    workflowType: string,
    workflowId: string,
    args: unknown[],
    options?: WorkflowStartOptions,
  ): Promise<string>; // Returns workflow run ID

  signalWorkflow(
    workflowId: string,
    signalName: string,
    args: unknown[],
  ): Promise<void>;

  queryWorkflow<T>(
    workflowId: string,
    queryName: string,
  ): Promise<T>;

  cancelWorkflow(workflowId: string): Promise<void>;

  isHealthy(): Promise<boolean>;
}

export interface WorkflowStartOptions {
  taskQueue?: string;
  retryPolicy?: {
    maximumAttempts?: number;
    initialInterval?: string;
    backoffCoefficient?: number;
  };
}
```

---

## 6. Structured Logging

### 6.1 Logger Interface (DIP)

Every module depends on this interface, never on a concrete logger. This is the most critical abstraction in the system -- every service, agent, workflow activity, and middleware receives an `ILogger`.

```typescript
// src/shared/interfaces/logger.interface.ts

/**
 * Structured logger interface.
 * All services, agents, and middleware depend on this abstraction.
 *
 * Implementations must:
 * - Output structured JSON
 * - Include correlation context automatically
 * - Support child loggers with bound context
 * - Be async (non-blocking)
 *
 * ISP: This interface covers logging only. Configuration, health checks,
 * and event publishing are separate interfaces.
 */
export interface ILogger {
  trace(message: string, context?: LogContext): void;
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  fatal(message: string, context?: LogContext): void;

  /**
   * Create a child logger with additional bound context.
   * Used to attach service name, CR ID, or activity ID to all
   * subsequent log entries without repeating them.
   */
  child(bindings: LogContext): ILogger;
}

/**
 * Structured context attached to every log entry.
 * All fields are optional — the logger merges them with
 * correlation context from AsyncLocalStorage.
 */
export interface LogContext {
  [key: string]: unknown;
  service?: string;
  changeRequestId?: string;
  activityRecordId?: string;
  agentId?: string;
  phaseId?: string;
  error?: Error | unknown;
}
```

### 6.2 Log Format

Every log entry is a single JSON line with the following structure:

```json
{
  "timestamp": "2026-04-02T14:30:00.123Z",
  "level": "info",
  "service": "change-request.service",
  "message": "Change request created",
  "correlationId": "corr_01HXYZ...",
  "requestId": "req_01HABCD...",
  "changeRequestId": "cr_uuid_here",
  "data": {
    "repositoryId": "repo_uuid",
    "title": "Add login form"
  }
}
```

Required fields on every entry:

| Field | Source | Description |
|-------|--------|-------------|
| `timestamp` | Logger | ISO 8601, UTC, millisecond precision |
| `level` | Logger | trace, debug, info, warn, error, fatal |
| `service` | Child binding | Module/service name that produced the log |
| `message` | Caller | Human-readable description |
| `correlationId` | AsyncLocalStorage | Links all operations in a single request chain |
| `requestId` | AsyncLocalStorage | Unique per HTTP request (subset of correlation chain) |

Optional fields (included when available):

| Field | Source |
|-------|--------|
| `changeRequestId` | Child binding or caller |
| `activityRecordId` | Child binding |
| `agentId` | Child binding |
| `phaseId` | Child binding |
| `error` | Caller (serialized with stack trace) |
| `data` | Caller (structured payload) |

### 6.3 Implementation (Pino)

Pino is chosen for async, low-overhead structured logging with JSON output.

```typescript
// src/shared/logging/logger.ts

import pino from 'pino';

import { ILogger, LogContext } from '../interfaces/logger.interface.js';
import { getCorrelationContext } from './correlation.js';

export class PinoLogger implements ILogger {
  private readonly logger: pino.Logger;

  constructor(options?: { level?: string; service?: string }) {
    this.logger = pino({
      level: options?.level ?? 'info',
      transport:
        process.env.NODE_ENV === 'development'
          ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'UTC:yyyy-mm-dd HH:MM:ss.l' } }
          : undefined, // JSON to stdout in production
      base: {
        service: options?.service ?? 'rogo',
      },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level(label: string) {
          return { level: label };
        },
      },
      // Async: pino writes to a worker thread by default in Node.js
      // For explicit async with buffering, use pino.destination with sync: false
    });
  }

  private mergeContext(context?: LogContext): Record<string, unknown> {
    const correlation = getCorrelationContext();
    return {
      ...correlation,
      ...context,
    };
  }

  trace(message: string, context?: LogContext): void {
    this.logger.trace(this.mergeContext(context), message);
  }

  debug(message: string, context?: LogContext): void {
    this.logger.debug(this.mergeContext(context), message);
  }

  info(message: string, context?: LogContext): void {
    this.logger.info(this.mergeContext(context), message);
  }

  warn(message: string, context?: LogContext): void {
    this.logger.warn(this.mergeContext(context), message);
  }

  error(message: string, context?: LogContext): void {
    this.logger.error(this.mergeContext(context), message);
  }

  fatal(message: string, context?: LogContext): void {
    this.logger.fatal(this.mergeContext(context), message);
  }

  child(bindings: LogContext): ILogger {
    const childLogger = new PinoLogger();
    // Replace the internal pino instance with a child
    Object.defineProperty(childLogger, 'logger', {
      value: this.logger.child(bindings),
      writable: false,
    });
    return childLogger;
  }
}
```

### 6.4 Correlation ID Generation and Propagation

Correlation IDs are generated at the system boundary (HTTP request, Temporal activity start) and flow through every layer via `AsyncLocalStorage`. No manual passing required -- the logger reads the current context automatically.

```typescript
// src/shared/logging/correlation.ts

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export interface CorrelationContext {
  correlationId: string;
  requestId?: string;
  changeRequestId?: string;
}

const correlationStore = new AsyncLocalStorage<CorrelationContext>();

/**
 * Generate a new correlation ID.
 * Format: corr_{uuid} for easy identification in logs.
 */
export function generateCorrelationId(): string {
  return `corr_${randomUUID()}`;
}

/**
 * Generate a new request ID.
 * Format: req_{uuid}
 */
export function generateRequestId(): string {
  return `req_${randomUUID()}`;
}

/**
 * Run a function within a correlation context.
 * All code executed within the callback (including async) inherits this context.
 */
export function withCorrelation<T>(
  context: CorrelationContext,
  fn: () => T,
): T {
  return correlationStore.run(context, fn);
}

/**
 * Get the current correlation context.
 * Returns an empty object if no context is set (defensive).
 */
export function getCorrelationContext(): Partial<CorrelationContext> {
  return correlationStore.getStore() ?? {};
}

/**
 * Update the current correlation context (e.g., add changeRequestId mid-request).
 */
export function updateCorrelationContext(
  updates: Partial<CorrelationContext>,
): void {
  const current = correlationStore.getStore();
  if (current) {
    Object.assign(current, updates);
  }
}
```

### 6.5 Correlation Flow: API Request to Agent to DB

The correlation ID is established at the HTTP request boundary and propagated automatically through every layer:

```
1. HTTP Request arrives
   │
   ├── correlation.middleware.ts
   │   - Reads X-Correlation-ID header (or generates new one)
   │   - Generates requestId
   │   - Calls withCorrelation({ correlationId, requestId }, next)
   │
   ├── Route handler
   │   - logger.info('Creating CR') ← auto-includes correlationId, requestId
   │   │
   │   ├── Service layer
   │   │   - logger = injectedLogger.child({ service: 'change-request.service' })
   │   │   - updateCorrelationContext({ changeRequestId: cr.id })
   │   │   - logger.info('CR created') ← includes correlationId + changeRequestId
   │   │   │
   │   │   ├── Temporal client
   │   │   │   - Passes correlationId as workflow input
   │   │   │   │
   │   │   │   └── Temporal Activity
   │   │   │       - Wraps execution in withCorrelation(...)
   │   │   │       - logger.info('Running design') ← same correlationId
   │   │   │       │
   │   │   │       └── Agent
   │   │   │           - logger = logger.child({ agentId: 'agent-uuid' })
   │   │   │           - logger.info('Calling Claude API') ← full context
   │   │   │           │
   │   │   │           └── Agent Session (DB write includes correlationId)
   │   │   │
   │   │   └── Event published to Redis Stream (includes correlationId)
   │   │
   │   └── Response returned
```

The correlation middleware:

```typescript
// src/api/middleware/correlation.middleware.ts

import { Request, Response, NextFunction } from 'express';

import {
  generateCorrelationId,
  generateRequestId,
  withCorrelation,
} from '@shared/logging/correlation.js';

export function correlationMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const correlationId =
    (req.headers['x-correlation-id'] as string) ?? generateCorrelationId();
  const requestId = generateRequestId();

  // Set response headers so clients can trace requests
  res.setHeader('X-Correlation-ID', correlationId);
  res.setHeader('X-Request-ID', requestId);

  withCorrelation({ correlationId, requestId }, () => {
    next();
  });
}
```

For Temporal activities, the correlation ID is passed as part of the activity input and re-established:

```typescript
// Inside a Temporal activity handler
export async function runDesignActivity(input: ActivityInput): Promise<ActivityOutput> {
  return withCorrelation(
    {
      correlationId: input.correlationId,
      changeRequestId: input.changeRequestId,
    },
    async () => {
      // All logging within this scope automatically includes the correlationId
      logger.info('Starting design activity', { activityType: input.activityType });
      // ... agent invocation ...
    },
  );
}
```

---

## 7. Health Endpoint

### 7.1 Health Check Interface (DIP)

```typescript
// src/shared/interfaces/health.interface.ts

export interface IHealthChecker {
  readonly name: string;
  check(): Promise<HealthStatus>;
}

export interface HealthStatus {
  status: 'healthy' | 'unhealthy';
  latencyMs: number;
  details?: Record<string, unknown>;
}

export interface HealthReport {
  status: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  uptime: number; // seconds
  checks: Record<string, HealthStatus>;
}
```

### 7.2 Implementation

```typescript
// src/api/routes/health.routes.ts

import { Router, Request, Response } from 'express';

import { IHealthChecker, HealthReport } from '@shared/interfaces/health.interface.js';

export function createHealthRouter(checkers: IHealthChecker[]): Router {
  const router = Router();

  router.get('/health', async (_req: Request, res: Response) => {
    const checks: Record<string, { status: string; latencyMs: number; details?: Record<string, unknown> }> = {};
    let allHealthy = true;

    const results = await Promise.allSettled(
      checkers.map(async (checker) => {
        const start = performance.now();
        try {
          const result = await checker.check();
          checks[checker.name] = result;
          if (result.status !== 'healthy') {
            allHealthy = false;
          }
        } catch {
          checks[checker.name] = {
            status: 'unhealthy',
            latencyMs: performance.now() - start,
          };
          allHealthy = false;
        }
      }),
    );

    const report: HealthReport = {
      status: allHealthy ? 'healthy' : 'degraded',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      checks,
    };

    // Return 200 for healthy/degraded, 503 for fully unhealthy
    const anyHealthy = Object.values(checks).some((c) => c.status === 'healthy');
    const statusCode = anyHealthy ? 200 : 503;

    res.status(statusCode).json(report);
  });

  return router;
}
```

### 7.3 Response Format

```
GET /api/v1/health
```

**200 OK** (healthy):

```json
{
  "status": "healthy",
  "timestamp": "2026-04-02T14:30:00.123Z",
  "uptime": 3600,
  "checks": {
    "database": {
      "status": "healthy",
      "latencyMs": 2.4
    },
    "redis": {
      "status": "healthy",
      "latencyMs": 1.1
    },
    "temporal": {
      "status": "healthy",
      "latencyMs": 8.3
    }
  }
}
```

**200 OK** (degraded -- at least one check healthy):

```json
{
  "status": "degraded",
  "timestamp": "2026-04-02T14:30:00.123Z",
  "uptime": 3600,
  "checks": {
    "database": {
      "status": "healthy",
      "latencyMs": 2.4
    },
    "redis": {
      "status": "unhealthy",
      "latencyMs": 5003.0,
      "details": { "error": "Connection refused" }
    },
    "temporal": {
      "status": "healthy",
      "latencyMs": 8.3
    }
  }
}
```

**503 Service Unavailable** (all checks unhealthy):

```json
{
  "status": "unhealthy",
  "timestamp": "2026-04-02T14:30:00.123Z",
  "uptime": 3600,
  "checks": {
    "database": { "status": "unhealthy", "latencyMs": 5001.0 },
    "redis": { "status": "unhealthy", "latencyMs": 5002.0 },
    "temporal": { "status": "unhealthy", "latencyMs": 5003.0 }
  }
}
```

### 7.4 Individual Health Checkers

Each dependency gets its own `IHealthChecker` implementation:

```typescript
// Database health checker
export class DatabaseHealthChecker implements IHealthChecker {
  readonly name = 'database';

  constructor(private readonly db: IDatabase) {}

  async check(): Promise<HealthStatus> {
    const start = performance.now();
    const healthy = await this.db.isHealthy();
    return {
      status: healthy ? 'healthy' : 'unhealthy',
      latencyMs: performance.now() - start,
    };
  }
}

// Redis health checker
export class RedisHealthChecker implements IHealthChecker {
  readonly name = 'redis';

  constructor(private readonly cache: ICache) {}

  async check(): Promise<HealthStatus> {
    const start = performance.now();
    const healthy = await this.cache.isHealthy();
    return {
      status: healthy ? 'healthy' : 'unhealthy',
      latencyMs: performance.now() - start,
    };
  }
}

// Temporal health checker
export class TemporalHealthChecker implements IHealthChecker {
  readonly name = 'temporal';

  constructor(private readonly temporal: ITemporalClient) {}

  async check(): Promise<HealthStatus> {
    const start = performance.now();
    const healthy = await this.temporal.isHealthy();
    return {
      status: healthy ? 'healthy' : 'unhealthy',
      latencyMs: performance.now() - start,
    };
  }
}
```

---

## 8. Seed Script

The seed script creates a complete test hierarchy and all activity type definitions. It runs via `prisma db seed` (configured in `package.json`).

```typescript
// prisma/seed.ts

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  console.log('Seeding database...');

  // ── 1. Org Hierarchy ────────────────────────────────────

  const client = await prisma.client.upsert({
    where: { id: '00000000-0000-0000-0000-000000000001' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000001',
      name: 'Acme Corp',
      description: 'Test client for MVP development',
      settings: { timezone: 'UTC', notifications: true },
    },
  });

  const customer = await prisma.customer.upsert({
    where: { id: '00000000-0000-0000-0000-000000000002' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000002',
      clientId: client.id,
      name: 'Acme Web Division',
      description: 'Web application team',
    },
  });

  const product = await prisma.product.upsert({
    where: { id: '00000000-0000-0000-0000-000000000003' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000003',
      customerId: customer.id,
      name: 'Acme Portal',
      description: 'Customer-facing web portal',
    },
  });

  const project = await prisma.project.upsert({
    where: { id: '00000000-0000-0000-0000-000000000004' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000004',
      productId: product.id,
      name: 'Portal v2 Redesign',
      description: 'Next-generation portal redesign initiative',
    },
  });

  const repository = await prisma.repository.upsert({
    where: { id: '00000000-0000-0000-0000-000000000005' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000005',
      projectId: project.id,
      name: 'acme-portal',
      description: 'Acme Portal frontend + API',
      repoUrl: 'https://github.com/acme-corp/acme-portal.git',
      defaultBranch: 'develop',
    },
  });

  console.log('  Org hierarchy created:', {
    client: client.name,
    customer: customer.name,
    product: product.name,
    project: project.name,
    repository: repository.name,
  });

  // ── 2. Activity Types ──────────────────────────────────

  const activityTypes = [
    // Design phase
    { activityType: 'solution_architect', displayName: 'Solution Architect', mode: 'agent', sortOrder: 10 },
    { activityType: 'design_review_l1', displayName: 'Design Review L1', mode: 'agent', sortOrder: 11 },
    { activityType: 'design_review_l2', displayName: 'Design Review L2', mode: 'agent', sortOrder: 12 },
    { activityType: 'design_review_l3', displayName: 'Design Review L3', mode: 'agent', sortOrder: 13 },
    { activityType: 'design_review_l4', displayName: 'Design Review L4', mode: 'agent', sortOrder: 14 },
    { activityType: 'design_review_l5', displayName: 'Design Review L5', mode: 'agent', sortOrder: 15 },

    // Planning phase
    { activityType: 'release_planner', displayName: 'Planner', mode: 'agent', sortOrder: 20 },
    { activityType: 'plan_review_l1', displayName: 'Plan Review L1', mode: 'agent', sortOrder: 21 },
    { activityType: 'plan_review_l2', displayName: 'Plan Review L2', mode: 'agent', sortOrder: 22 },
    { activityType: 'plan_review_l3', displayName: 'Plan Review L3', mode: 'agent', sortOrder: 23 },
    { activityType: 'plan_review_l4', displayName: 'Plan Review L4', mode: 'agent', sortOrder: 24 },
    { activityType: 'plan_review_l5', displayName: 'Plan Review L5', mode: 'agent', sortOrder: 25 },

    // Implementation phase (per phase)
    { activityType: 'phase_planner', displayName: 'Phase Planner', mode: 'agent', sortOrder: 30 },
    { activityType: 'developer', displayName: 'Developer', mode: 'agent', sortOrder: 31 },
    { activityType: 'code_review_l1', displayName: 'Code Review L1', mode: 'agent', sortOrder: 32 },
    { activityType: 'code_review_l2', displayName: 'Code Review L2', mode: 'agent', sortOrder: 33 },
    { activityType: 'code_review_l3', displayName: 'Code Review L3', mode: 'agent', sortOrder: 34 },
    { activityType: 'code_review_l4', displayName: 'Code Review L4', mode: 'agent', sortOrder: 35 },
    { activityType: 'code_review_l5', displayName: 'Code Review L5', mode: 'agent', sortOrder: 36 },
    { activityType: 'local_verification', displayName: 'Local Verification', mode: 'system', sortOrder: 37 },
    { activityType: 'remote_ci', displayName: 'Remote CI', mode: 'system', sortOrder: 38 },
    { activityType: 'phase_committer', displayName: 'Phase Committer', mode: 'system', sortOrder: 39 },
    { activityType: 'phase_closer', displayName: 'Phase Closer', mode: 'system', sortOrder: 40 },

    // Final review
    { activityType: 'cr_reviewer', displayName: 'CR Reviewer', mode: 'agent', sortOrder: 50 },
    { activityType: 'cr_closer', displayName: 'CR Closer', mode: 'system', sortOrder: 51 },

    // Future: request intake, development resolvers
    { activityType: 'request_intake', displayName: 'Request Intake', mode: 'agent', sortOrder: 1 },
    { activityType: 'design_triage', displayName: 'Design Triage', mode: 'agent', sortOrder: 2 },
    // Merged into the planner (`release_planner`, "Planner") by _plans/mvp-rework/08-planner.md;
    // runs only on a CR frozen on an older table, until it retires.
    { activityType: 'planning_triage', displayName: 'Planning Triage', mode: 'agent', sortOrder: 3 },
    { activityType: 'development_resolver_l1', displayName: 'Development Resolver L1', mode: 'agent', sortOrder: 41 },
    { activityType: 'development_resolver_l2', displayName: 'Development Resolver L2', mode: 'agent', sortOrder: 42 },
    { activityType: 'development_resolver_l3', displayName: 'Development Resolver L3', mode: 'agent', sortOrder: 43 },
    { activityType: 'development_resolver_l4', displayName: 'Development Resolver L4', mode: 'agent', sortOrder: 44 },
    { activityType: 'development_resolver_l5', displayName: 'Development Resolver L5', mode: 'agent', sortOrder: 45 },
  ];

  for (const activity of activityTypes) {
    await prisma.activity.upsert({
      where: { activityType: activity.activityType },
      update: { displayName: activity.displayName, mode: activity.mode, sortOrder: activity.sortOrder },
      create: activity,
    });
  }

  console.log(`  ${activityTypes.length} activity types seeded`);

  // ── 3. Agents ──────────────────────────────────────────

  const claudeAgent = await prisma.agent.upsert({
    where: { name: 'claude-code-default' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000010',
      name: 'claude-code-default',
      description: 'Default Claude Code agent for all AI activities',
      type: 'claude_code',
      configuration: {
        model: 'claude-sonnet-4-20250514',
        maxTokens: 8192,
        temperature: 0.7,
      },
    },
  });

  const nullAgent = await prisma.agent.upsert({
    where: { name: 'null-auto-approve' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000011',
      name: 'null-auto-approve',
      description: 'Null agent — auto-approves instantly (skip a level)',
      type: 'null',
      configuration: { autoApprove: true, delay: 0 },
    },
  });

  console.log('  Agents created:', { claude: claudeAgent.name, null: nullAgent.name });

  // ── 4. Default Global Agent Assignments ────────────────
  //
  // MVP v1: Claude for active activities, null for L2-L5.
  // Request intake and dev resolvers left unassigned (not in MVP v1).

  const globalAssignments: Array<{
    activityType: string;
    agentId: string | null;
  }> = [
    // Active in MVP v1 — Claude Code
    { activityType: 'solution_architect', agentId: claudeAgent.id },
    { activityType: 'design_review_l1', agentId: claudeAgent.id },
    { activityType: 'release_planner', agentId: claudeAgent.id },
    { activityType: 'plan_review_l1', agentId: claudeAgent.id },
    { activityType: 'phase_planner', agentId: claudeAgent.id },
    { activityType: 'developer', agentId: claudeAgent.id },
    { activityType: 'code_review_l1', agentId: claudeAgent.id },
    { activityType: 'cr_reviewer', agentId: claudeAgent.id },

    // Inactive L2-L5 — null agent (auto-approve / skip)
    { activityType: 'design_review_l2', agentId: nullAgent.id },
    { activityType: 'design_review_l3', agentId: nullAgent.id },
    { activityType: 'design_review_l4', agentId: nullAgent.id },
    { activityType: 'design_review_l5', agentId: nullAgent.id },
    { activityType: 'plan_review_l2', agentId: nullAgent.id },
    { activityType: 'plan_review_l3', agentId: nullAgent.id },
    { activityType: 'plan_review_l4', agentId: nullAgent.id },
    { activityType: 'plan_review_l5', agentId: nullAgent.id },
    { activityType: 'code_review_l2', agentId: nullAgent.id },
    { activityType: 'code_review_l3', agentId: nullAgent.id },
    { activityType: 'code_review_l4', agentId: nullAgent.id },
    { activityType: 'code_review_l5', agentId: nullAgent.id },

    // System activities — no agent needed (null = system handles it)
    { activityType: 'local_verification', agentId: null },
    { activityType: 'remote_ci', agentId: null },
    { activityType: 'phase_committer', agentId: null },
    { activityType: 'phase_closer', agentId: null },
    { activityType: 'cr_closer', agentId: null },
  ];

  for (const assignment of globalAssignments) {
    const id = `global-${assignment.activityType}`;
    await prisma.activityAgent.upsert({
      where: {
        activityType_scopeLevel_scopeId: {
          activityType: assignment.activityType,
          scopeLevel: 'global',
          scopeId: null as unknown as string, // Global scope has no scope ID
        },
      },
      update: { agentId: assignment.agentId },
      create: {
        activityType: assignment.activityType,
        agentId: assignment.agentId,
        scopeLevel: 'global',
        scopeId: null,
      },
    });
  }

  console.log(`  ${globalAssignments.length} global agent assignments created`);

  console.log('Seeding complete.');
}

main()
  .catch((e) => {
    console.error('Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
```

**Seed data summary:**

| Category | Data |
|----------|------|
| Client | Acme Corp |
| Customer | Acme Web Division |
| Product | Acme Portal |
| Project | Portal v2 Redesign |
| Repository | acme-portal (GitHub, develop branch) |
| Activity types | 33 total (all types including future L2-L5, request intake, dev resolvers) |
| Agents | claude-code-default, null-auto-approve |
| Global assignments | 25 activity-agent mappings (Claude for active, null for inactive, none for system) |

---

## 9. Configuration

### 9.1 Configuration Interface (DIP)

```typescript
// src/shared/interfaces/config.interface.ts

/**
 * Application configuration interface.
 * ISP: Only configuration access — no logging, no health checks.
 * DIP: All services depend on this interface, not on process.env directly.
 */
export interface IAppConfig {
  readonly env: 'development' | 'production' | 'test';
  readonly port: number;
  readonly logLevel: string;

  readonly database: DatabaseConfig;
  readonly redis: RedisConfig;
  readonly temporal: TemporalConfig;
  readonly auth: AuthConfig;
  readonly anthropic: AnthropicConfig;
  readonly github: GitHubConfig;
  readonly git: GitConfig;
}

export interface DatabaseConfig {
  readonly url: string;
  readonly connectionLimit: number;
  readonly poolTimeout: number;
}

export interface RedisConfig {
  readonly url: string;
}

export interface TemporalConfig {
  readonly address: string;
  readonly namespace: string;
  readonly taskQueue: string;
}

export interface AuthConfig {
  readonly domain: string;
  readonly audience: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface AnthropicConfig {
  readonly apiKey: string;
  readonly model: string;
  readonly maxTokens: number;
}

export interface GitHubConfig {
  readonly appId: string;
  readonly privateKeyPath: string;
  readonly webhookSecret: string;
}

export interface GitConfig {
  readonly workspaceRoot: string;
}
```

### 9.2 Implementation with Validation

Environment variables are loaded and validated at startup. If any required variable is missing, the process exits immediately with a clear error message.

```typescript
// src/shared/config/env.ts

import { IAppConfig } from '../interfaces/config.interface.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optionalEnv(name: string, defaultValue: string): string {
  return process.env[name] ?? defaultValue;
}

function intEnv(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (raw === undefined) return defaultValue;
  const parsed = parseInt(raw, 10);
  if (isNaN(parsed)) {
    throw new Error(`Environment variable ${name} must be an integer, got: ${raw}`);
  }
  return parsed;
}

export function loadConfig(): IAppConfig {
  return {
    env: optionalEnv('NODE_ENV', 'development') as 'development' | 'production' | 'test',
    port: intEnv('PORT', 4000),
    logLevel: optionalEnv('LOG_LEVEL', 'info'),

    database: {
      url: requireEnv('DATABASE_URL'),
      connectionLimit: intEnv('DB_CONNECTION_LIMIT', 10),
      poolTimeout: intEnv('DB_POOL_TIMEOUT', 10),
    },

    redis: {
      url: requireEnv('REDIS_URL'),
    },

    temporal: {
      address: requireEnv('TEMPORAL_ADDRESS'),
      namespace: optionalEnv('TEMPORAL_NAMESPACE', 'rogo'),
      taskQueue: optionalEnv('TEMPORAL_TASK_QUEUE', 'rogo-main'),
    },

    auth: {
      domain: requireEnv('AUTH0_DOMAIN'),
      audience: requireEnv('AUTH0_AUDIENCE'),
      clientId: optionalEnv('AUTH0_CLIENT_ID', ''),
      clientSecret: optionalEnv('AUTH0_CLIENT_SECRET', ''),
    },

    anthropic: {
      apiKey: requireEnv('ANTHROPIC_API_KEY'),
      model: optionalEnv('ANTHROPIC_MODEL', 'claude-sonnet-4-20250514'),
      maxTokens: intEnv('ANTHROPIC_MAX_TOKENS', 8192),
    },

    github: {
      appId: optionalEnv('GITHUB_APP_ID', ''),
      privateKeyPath: optionalEnv('GITHUB_PRIVATE_KEY_PATH', ''),
      webhookSecret: optionalEnv('GITHUB_WEBHOOK_SECRET', ''),
    },

    git: {
      workspaceRoot: optionalEnv('GIT_WORKSPACE_ROOT', './workspaces'),
    },
  };
}
```

### 9.3 Environment Variable Schema

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `NODE_ENV` | No | `development` | Environment mode |
| `PORT` | No | `4000` | HTTP server port |
| `LOG_LEVEL` | No | `info` | Minimum log level |
| `DATABASE_URL` | **Yes** | -- | PostgreSQL connection string |
| `DB_CONNECTION_LIMIT` | No | `10` | Prisma connection pool size |
| `DB_POOL_TIMEOUT` | No | `10` | Pool acquisition timeout (seconds) |
| `REDIS_URL` | **Yes** | -- | Redis connection string |
| `TEMPORAL_ADDRESS` | **Yes** | -- | Temporal gRPC address |
| `TEMPORAL_NAMESPACE` | No | `rogo` | Temporal namespace |
| `TEMPORAL_TASK_QUEUE` | No | `rogo-main` | Worker task queue name |
| `AUTH0_DOMAIN` | **Yes** | -- | Auth0 tenant domain |
| `AUTH0_AUDIENCE` | **Yes** | -- | Auth0 API audience identifier |
| `AUTH0_CLIENT_ID` | No | -- | Auth0 client ID (machine-to-machine) |
| `AUTH0_CLIENT_SECRET` | No | -- | Auth0 client secret |
| `CLAUDE_CODE_OAUTH_TOKEN` | No | -- | Claude Code on the operator's subscription; there is no Anthropic API key |
| `GITHUB_APP_ID` | No | -- | GitHub App ID |
| `GITHUB_PRIVATE_KEY_PATH` | No | -- | Path to GitHub App private key PEM |
| `GITHUB_WEBHOOK_SECRET` | No | -- | GitHub webhook signature secret |
| `GIT_WORKSPACE_ROOT` | No | `./workspaces` | Root dir for bare clones + worktrees |

### 9.4 Secret Management Rules

1. **API keys and secrets live in `.env` only** -- never in the database, never in git.
2. **`.env` is in `.gitignore`**. Only `.env.example` is committed (with placeholder values).
3. **Agent configuration in the DB** stores model parameters (model name, temperature, max tokens) but **never** API keys. The agent reads its API key from the injected config at runtime.
4. **GitHub App private key** is stored as a file on disk (path in `.env`), not as an environment variable value. This avoids multiline string issues in env vars.

---

## SOLID Principles Summary

This section maps each SOLID principle to concrete decisions in this document.

### Single Responsibility (SRP)

| Module | Responsibility |
|--------|---------------|
| `correlation.middleware.ts` | Establish correlation context for a request |
| `PinoLogger` | Write structured log entries |
| `PrismaDatabase` | Manage PostgreSQL connection lifecycle |
| `loadConfig()` | Load and validate environment variables |
| `DatabaseHealthChecker` | Check database connectivity |
| `seed.ts` | Populate initial data |

Each service file (`client.service.ts`, `change-request.service.ts`, etc.) owns the business logic for exactly one entity.

### Open/Closed (OCP)

- **Logger**: New log transports (file, remote sink) are added by configuring pino transports, not by modifying `PinoLogger`.
- **Health checks**: New dependency checks are added by implementing `IHealthChecker` and registering them -- the health route code never changes.
- **Agents**: New agent types implement the base agent interface -- the workflow code that invokes agents never changes.
- **Activity types**: New work types are rows in the `activities` table, not code changes.

### Liskov Substitution (LSP)

- Any `ILogger` implementation (Pino, console, test mock) can replace another without breaking callers.
- Any `IHealthChecker` implementation works in the health endpoint array.
- Any `IDatabase` implementation (Prisma, in-memory for tests) satisfies the same contract.
- Any `IEventBus` implementation (Redis Streams, in-memory for tests) is interchangeable.

### Interface Segregation (ISP)

| Interface | Does NOT include |
|-----------|-----------------|
| `ILogger` | Configuration, health checks, events |
| `IAppConfig` | Logging, database queries, health |
| `IDatabase` | Logging, configuration, caching |
| `ICache` | Logging, database, stream publishing |
| `IEventBus` | Caching, database, logging |
| `IHealthChecker` | Anything other than checking one dependency |

No interface forces an implementer to handle concerns outside its domain.

### Dependency Inversion (DIP)

Every service constructor receives interfaces, not concrete implementations:

```typescript
// Example: ChangeRequestService depends only on abstractions
class ChangeRequestService {
  constructor(
    private readonly db: IDatabase,
    private readonly temporal: ITemporalClient,
    private readonly eventBus: IEventBus,
    private readonly logger: ILogger,
  ) {}
}
```

The composition root (`main.ts`) wires concrete implementations to interfaces:

```typescript
// src/main.ts (composition root — the ONLY place concrete types are instantiated)

const config = loadConfig();
const logger = new PinoLogger({ level: config.logLevel, service: 'rogo' });
const db = new PrismaDatabase(logger);
const cache = new RedisCache(config.redis, logger);
const eventBus = new RedisEventBus(cache, logger);
const temporalClient = new TemporalClientImpl(config.temporal, logger);

// Wire services
const crService = new ChangeRequestService(db, temporalClient, eventBus, logger.child({ service: 'cr' }));

// Wire health checkers
const healthCheckers: IHealthChecker[] = [
  new DatabaseHealthChecker(db),
  new RedisHealthChecker(cache),
  new TemporalHealthChecker(temporalClient),
];

// Wire API
const healthRouter = createHealthRouter(healthCheckers);
// ... rest of app setup
```

No service imports a concrete class. No service reads `process.env`. All dependencies flow inward through constructor injection.
