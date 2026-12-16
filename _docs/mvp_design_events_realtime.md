# Rogo MVP v1 — Events & Real-time Design

**Version**: 0.1  
**Date**: April 2, 2026; durable-history implementation updated October 25, 2026

---

## Table of Contents

1. [Event System Architecture](#1-event-system-architecture)
2. [IEventPublisher Interface](#2-ieventpublisher-interface)
3. [Domain Event Types](#3-domain-event-types)
4. [Redis Stream Configuration](#4-redis-stream-configuration)
5. [Socket.io Server](#5-socketio-server)
6. [IEventConsumer Interface](#6-ieventconsumer-interface)
7. [Agent Log Streaming](#7-agent-log-streaming)
8. [Durable Event History and Delivery](#8-durable-event-history-and-delivery)
9. [Notification Events](#9-notification-events)
10. [SOLID Compliance](#10-solid-compliance)
11. [Error Handling](#11-error-handling)
12. [Configuration](#12-configuration)

---

## 1. Event System Architecture

### Why Events?

Every state change in Rogo produces an event. Events are the connective tissue between the backend (Temporal workflows, API operations, agent execution) and the frontend (real-time CR detail view, notifications, workflow visualization). Without a reliable event system, the UI would need to poll, agents would run invisibly, and observability would be an afterthought.

### Why Redis Streams (not Pub/Sub)

Redis Pub/Sub is fire-and-forget. If no subscriber is listening, the message is lost. That is unacceptable for Rogo:

| Requirement | Pub/Sub | Streams |
|-------------|---------|---------|
| **Persistence** | Messages lost if no subscriber | Messages persist in the stream |
| **Replay** | Impossible | Read from any point (reconnection, debugging) |
| **Consumer groups** | Not supported | Built-in, with ack/pending tracking |
| **Ordering** | Best-effort | Guaranteed via stream IDs (timestamp-sequence) |
| **Backpressure** | Subscriber must keep up or lose messages | Consumer reads at its own pace |
| **At-least-once delivery** | No | Yes, via consumer groups + acknowledgment |

Redis Streams provide bounded transport replay, consumer groups and acknowledgement tracking.
Authoritative event history is committed to Postgres before transport; Redis is not its source.
Consumer groups provide at-least-once delivery, while current CR truth stays in its state projection.

### Event Flow

```text
API / activity / agent event
  → IEventPublisher / DurableEventPublisher
  → one transaction: IEventLog append + existing outbox's generic event delivery
  → EventDeliveryRelay (advisory-locked; retry at boot and periodically)
  → RedisStreamsEventPublisher (consumer readiness; retry deduplication)
  → rogo:events
  → independent Socket.io, notification, dispatch, signal and run-insights consumers
```

`PrismaEventLog` owns persistence. `EventDeliveryRelay` owns delivery attempts; consumers own
their projections. Transactional CR projection, setting and provider writers append through the
same log boundary. `cr.changed` is a transient exception. Session logs and work-signal streams
retain their own contracts. Audit facts keep their synchronous nonthrowing emitter, without an
outbox. The notification feature remains frozen and reads the same wire fields.

Sections 2, 4 and 8 describe the implemented durable boundary. Older agent, Socket.io and
notification illustrations elsewhere retain their design vocabulary; concrete current event
ports and adapters are listed in `_docs/storage-layer.md`.

---

## 2. IEventPublisher Interface

Current producers use `apps/api/src/shared/core/ports/EventPublisher.port.ts`:

```typescript
export interface IEventPublisher {
  publish(event: WorkflowEvent): Promise<void>;
}
```

`WorkflowEvent` is defined in `change-requests/core/domain/workflow.ts`. `DurableEventPublisher`
implements this port over `IEventLog` and the delivery relay. It preserves a deterministic event
id supplied by a workflow; a publisher without one receives an internal durable identity while
its original wire `eventId` remains empty. The internal identity is not injected into the wire.
There is no `publishBatch` method on the current port.

Persistence uses `shared/core/ports/EventLog.port.ts`:

```typescript
export interface IEventLog {
  append(stream: string, event: EventLogDraft): Promise<LoggedEvent>;
  read(stream: string, fromSeq: number, limit: number): Promise<LoggedEvent[]>;
}
```

`read` returns events strictly after `fromSeq`, in sequence order. Concrete `PrismaEventLog.appendIn`
and `appendEventIn` append in a caller-owned transaction; the caller retries its complete owner
mutation on serialization/deadlock failure. A CR owner lock precedes the stream-counter lock.

The composition root is `apps/api/src/infrastructure/wiring.ts`. It wires `PrismaEventLog`,
`PrismaSignalOutbox`, `DurableEventPublisher`, `EventDeliveryRelay` and raw
`RedisStreamsEventPublisher`. The latter implements `IEventTransport` from
`shared/core/ports/EventDelivery.port.ts`. Its `prepare` readiness callback creates consumer
groups and completes the legacy history handoff before queued delivery. Relay shutdown drains
the active pass before Redis disconnects.

The publisher depends on ports, not Redis. A transport replacement must preserve the existing
wire contract and durable queue semantics; consumers and domain services do not become storage
writers.

---

## 3. Domain Event Types

### Base Event Type

```typescript
// src/events/types.ts

export interface DomainEvent {
  /** Unique event identifier (UUID v4) */
  eventId: string;

  /** Event type discriminator — dot-separated namespace */
  type: EventType;

  /** ISO 8601 timestamp of when the event occurred */
  timestamp: string;

  /** Change request ID (present on all CR-scoped events) */
  crId?: string;

  /** Correlation ID for end-to-end tracing */
  correlationId?: string;

  /** Source component that produced the event */
  source: EventSource;

  /** Event-specific payload */
  payload: Record<string, unknown>;
}

export type EventSource =
  | 'api'
  | 'temporal-workflow'
  | 'temporal-activity'
  | 'agent'
  | 'system';

export type EventType =
  | 'cr.state.changed'
  | 'activity.status.changed'
  | 'activity.log'
  | 'workflow.phase.started'
  | 'workflow.phase.completed'
  | 'notification.created';
```

### Event Payloads

Each event type has a well-defined payload schema. These are TypeScript interfaces — runtime validation uses the same shape.

#### cr.state.changed

Published when a change request transitions between workflow states.

```typescript
export interface CRStateChangedPayload {
  crId: string;
  fromState: CRState;
  toState: CRState;
  reason?: string;        // Why the transition happened (e.g., "design_review passed")
  triggeredBy: 'system' | 'user';
  userId?: string;        // Present if user-triggered (pause, cancel)
}

// Example event:
{
  eventId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  type: "cr.state.changed",
  timestamp: "2026-04-02T14:30:00.000Z",
  crId: "cr-001-uuid",
  correlationId: "corr-xyz-123",
  source: "temporal-workflow",
  payload: {
    crId: "cr-001-uuid",
    fromState: "design",
    toState: "design_review",
    reason: "Design activity completed successfully",
    triggeredBy: "system"
  }
}
```

#### activity.status.changed

Published when an activity record's status changes (e.g., pending to active, active to success).

```typescript
export interface ActivityStatusChangedPayload {
  activityRecordId: string;
  crId: string;
  activityType: string;   // "solution_architect", "developer", "code_review_l1", etc.
  fromStatus: ActivityStatus;
  toStatus: ActivityStatus;
  agentId?: string;        // Agent assigned to this activity
  phaseId?: string;        // Present for phase-scoped activities
  phaseNumber?: number;
}

type ActivityStatus = 'pending' | 'active' | 'success' | 'failed' | 'blocked' | 'skipped';

// Example event:
{
  eventId: "b2c3d4e5-f6a7-8901-bcde-f12345678901",
  type: "activity.status.changed",
  timestamp: "2026-04-02T14:31:15.000Z",
  crId: "cr-001-uuid",
  correlationId: "corr-xyz-123",
  source: "temporal-activity",
  payload: {
    activityRecordId: "ar-001-uuid",
    crId: "cr-001-uuid",
    activityType: "solution_architect",
    fromStatus: "pending",
    toStatus: "active",
    agentId: "agent-claude-001"
  }
}
```

#### activity.log

Streaming log output from an executing agent. High frequency — one event per log line or buffered batch.

```typescript
export interface ActivityLogPayload {
  activityRecordId: string;
  crId: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  agentId?: string;
  metadata?: Record<string, unknown>;  // Structured data (token counts, tool calls, etc.)
}

// Example event:
{
  eventId: "c3d4e5f6-a7b8-9012-cdef-123456789012",
  type: "activity.log",
  timestamp: "2026-04-02T14:31:16.234Z",
  crId: "cr-001-uuid",
  correlationId: "corr-xyz-123",
  source: "agent",
  payload: {
    activityRecordId: "ar-001-uuid",
    crId: "cr-001-uuid",
    level: "info",
    message: "Reading requirements.md from worktree",
    agentId: "agent-claude-001",
    metadata: {
      filePath: "_docs/change-requests/CR-1-add-auth/requirements.md"
    }
  }
}
```

#### workflow.phase.started

Published when an implementation phase begins.

```typescript
export interface WorkflowPhaseStartedPayload {
  crId: string;
  phaseId: string;
  phase: string;          // Phase name/title
  phaseNumber: number;    // 1-indexed
  totalPhases: number;
}

// Example event:
{
  eventId: "d4e5f6a7-b8c9-0123-defa-234567890123",
  type: "workflow.phase.started",
  timestamp: "2026-04-02T15:00:00.000Z",
  crId: "cr-001-uuid",
  correlationId: "corr-xyz-123",
  source: "temporal-workflow",
  payload: {
    crId: "cr-001-uuid",
    phaseId: "phase-001-uuid",
    phase: "Add authentication middleware",
    phaseNumber: 1,
    totalPhases: 3
  }
}
```

#### workflow.phase.completed

Published when an implementation phase finishes (success or failure).

```typescript
export interface WorkflowPhaseCompletedPayload {
  crId: string;
  phaseId: string;
  phase: string;
  phaseNumber: number;
  totalPhases: number;
  result: 'success' | 'failed' | 'blocked';
  summary?: string;       // Human-readable summary of what was accomplished
}

// Example event:
{
  eventId: "e5f6a7b8-c9d0-1234-efab-345678901234",
  type: "workflow.phase.completed",
  timestamp: "2026-04-02T15:45:00.000Z",
  crId: "cr-001-uuid",
  correlationId: "corr-xyz-123",
  source: "temporal-workflow",
  payload: {
    crId: "cr-001-uuid",
    phaseId: "phase-001-uuid",
    phase: "Add authentication middleware",
    phaseNumber: 1,
    totalPhases: 3,
    result: "success",
    summary: "Auth middleware added with JWT validation and route protection"
  }
}
```

#### notification.created

Published when a notification is created for a user.

```typescript
export interface NotificationCreatedPayload {
  notificationId: string;
  type: NotificationType;
  severity: 'info' | 'warning' | 'error' | 'blocker';
  userId: string;         // Auth0 user ID of the recipient
  crId?: string;
  title: string;
  message: string;
}

type NotificationType =
  | 'workflow_blocked'
  | 'approval_required'
  | 'workflow_completed'
  | 'cr_failed'
  | 'cr_cancelled';

// Example event:
{
  eventId: "f6a7b8c9-d0e1-2345-fabc-456789012345",
  type: "notification.created",
  timestamp: "2026-04-02T15:46:00.000Z",
  crId: "cr-001-uuid",
  correlationId: "corr-xyz-123",
  source: "system",
  payload: {
    notificationId: "notif-001-uuid",
    type: "workflow_blocked",
    severity: "blocker",
    userId: "auth0|user-123",
    crId: "cr-001-uuid",
    title: "CR blocked: code review failed after 3 retries",
    message: "Code review L1 for phase 2 failed 3 times. Manual intervention required."
  }
}
```

### Event Factory

Helper to create properly-formed events without boilerplate:

```typescript
// src/events/EventFactory.ts

import { v4 as uuidv4 } from 'uuid';
import { DomainEvent, EventType, EventSource } from './types';

export class EventFactory {
  static create<T extends Record<string, unknown>>(
    type: EventType,
    payload: T,
    options: {
      crId?: string;
      correlationId?: string;
      source: EventSource;
    }
  ): DomainEvent {
    return {
      eventId: uuidv4(),
      type,
      timestamp: new Date().toISOString(),
      crId: options.crId,
      correlationId: options.correlationId,
      source: options.source,
      payload,
    };
  }
}
```

Usage in a Temporal activity:

```typescript
const event = EventFactory.create(
  'activity.status.changed',
  {
    activityRecordId: record.id,
    crId: record.crId,
    activityType: 'solution_architect',
    fromStatus: 'pending',
    toStatus: 'active',
    agentId: assignedAgent.id,
  },
  {
    crId: record.crId,
    correlationId: context.correlationId,
    source: 'temporal-activity',
  }
);

await this.eventPublisher.publish(event);
```

---

## 4. Redis Stream Configuration

### Stream Strategy: Single Stream with Type Field

**Decision**: Use a single stream `rogo:events` with a `type` field on each message.

**Tradeoff analysis**:

| Approach | Pros | Cons |
|----------|------|------|
| **Single stream** `rogo:events` | Simple consumer setup, global ordering, one consumer group per consumer type | All events mixed — consumers must filter by type; throughput ceiling on one key |
| **Per-type streams** `rogo:events:{type}` | Natural filtering per consumer, independent throughput per type | Many consumer groups to manage, no cross-type ordering guarantee, more complex setup |
| **Per-CR streams** `rogo:events:cr:{id}` | Perfect isolation per CR, natural room mapping | Unbounded stream count, consumer group per CR, cleanup complexity |

**Why single stream wins for MVP v1**:
- Rogo processes one CR per repository at a time. Event throughput is low-to-moderate (tens of events/second at peak during agent execution, not thousands).
- The single transport stream keeps consumer-group topology bounded. Durable ordering is per
  logical stream in Postgres, independent of Redis stream ids.
- Consumers filter by `type` and `crId` fields — this is trivial with in-memory filtering after `XREADGROUP`.
- One consumer group per consumer type — dead simple to operate.
- When throughput demands grow post-MVP, splitting into per-type or per-CR streams is a non-breaking change (the `IEventPublisher` abstraction hides stream topology).

### Stream Configuration

`shared/infrastructure/events/RedisStreamsEventPublisher.ts` publishes to `rogo:events` with
`MAXLEN ~ 100000`. `setupConsumerGroups.ts` defines the current groups and their start positions:
most start at `$`, while the run recorder starts at `0`. There is no current event-archiver
consumer group to create. A retained `rogo-archiver` group is an upgrade input handled by the
bounded importer in section 8.

### Stream Setup (Initialization)

Consumer groups exist before a queued event, or a non-transient raw orphan signal, can be
published. `RedisStreamsEventPublisher.prepare()` memoizes readiness per connection and resets
on close/end/ready; reconnect prepares groups again. `EventDeliveryRelay` calls readiness under
its advisory lock even when its queue is empty, so boot can finish the legacy handoff. A Redis
outage leaves preparation retryable and generic rows pending; it does not require blocking API
bootstrap on a successful delivery pass.

`cr.changed` retains its transient bypass. Consumer startup still uses `setupConsumerGroups`;
creating retained groups does not blindly destroy the old history group.

### Message Format in Redis

`shared/core/domain/workflow-event-log.ts` encodes the original ordered field-string array:

| Field | Value |
|---|---|
| `type` | Workflow event type |
| `correlationId` | Original correlation id |
| `changeRequestId` | CR id, or `''` when absent |
| `phaseId` | Phase id, or `''` when absent |
| `occurredAt` | Original ISO time string |
| `data` | `JSON.stringify(event.data)`, preserving its original key order |
| `eventId` | Original event id, or `''` when absent |

Generic delivery stores this array as TEXT, not JSONB. The existing notification consumer and
all other `rogo:events` consumers keep this wire contract. A durable internal id and a delivery
UUID remain separate from these fields.

### MAXLEN Behavior

Redis trimming bounds the transport buffer; it can trim an unacknowledged stream entry while
leaving a pending-list identity. It is not a retention guarantee for event history. New durable
history already exists in `shared.event_log`. The legacy importer refuses a trimmed pending
message rather than silently destroying its group. Reconnect/history readers use the database,
and CR pages use the revision/snapshot path below for current state.

---

## 5. Socket.io Server

### Server Setup

Socket.io is co-hosted with the Express API server on the same port. No separate process.

```typescript
// src/realtime/SocketIOServer.ts

import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { ILogger } from '../logging/interfaces/ILogger';
import { IAuthService } from '../auth/interfaces/IAuthService';

export interface SocketIOServerConfig {
  cors: {
    origin: string | string[];
    credentials: boolean;
  };
  pingTimeout: number;
  pingInterval: number;
}

export function createSocketIOServer(
  httpServer: HttpServer,
  config: SocketIOServerConfig,
  authService: IAuthService,
  logger: ILogger
): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    cors: config.cors,
    pingTimeout: config.pingTimeout,
    pingInterval: config.pingInterval,
    transports: ['websocket', 'polling'], // Prefer WebSocket, fallback to polling
  });

  // Authentication middleware — runs on every connection attempt
  io.use(async (socket: Socket, next) => {
    try {
      const token = socket.handshake.auth?.token
        ?? socket.handshake.headers?.authorization?.replace('Bearer ', '');

      if (!token) {
        return next(new Error('Authentication required'));
      }

      const user = await authService.verifyToken(token);
      socket.data.user = user;
      next();
    } catch (err) {
      logger.warn('Socket.io auth failed', { error: (err as Error).message });
      next(new Error('Authentication failed'));
    }
  });

  // Connection handler
  io.on('connection', (socket: Socket) => {
    const userId = socket.data.user?.sub;
    logger.info('Socket.io client connected', { socketId: socket.id, userId });

    // Join CR room
    socket.on('join:cr', (crId: string) => {
      const room = `cr:${crId}`;
      socket.join(room);
      logger.debug('Client joined CR room', { socketId: socket.id, crId, room });
    });

    // Leave CR room
    socket.on('leave:cr', (crId: string) => {
      const room = `cr:${crId}`;
      socket.leave(room);
      logger.debug('Client left CR room', { socketId: socket.id, crId, room });
    });

    // Join personal notification channel
    if (userId) {
      socket.join(`user:${userId}`);
    }

    // Disconnect
    socket.on('disconnect', (reason: string) => {
      logger.debug('Socket.io client disconnected', { socketId: socket.id, reason });
    });
  });

  return io;
}
```

### Authentication Flow

Socket.io uses the same Auth0 JWT that the REST API uses. The token is passed during the handshake:

```
Client                        Server
  │                              │
  ├─ io.connect(url, {          │
  │    auth: { token: jwt }     │
  │  })                          │
  │─────────────────────────────►│
  │                              ├─ io.use() middleware
  │                              ├─ authService.verifyToken(jwt)
  │                              ├─ Attach user to socket.data
  │                              │
  │◄─────── connection ack ──────┤
  │                              │
  ├─ emit('join:cr', crId) ─────►│
  │                              ├─ socket.join('cr:' + crId)
  │                              │
  │◄─── cr events flow ─────────┤
```

### Room Pattern

| Room | Format | Purpose |
|------|--------|---------|
| CR room | `cr:{crId}` | All events for a specific change request |
| User room | `user:{auth0UserId}` | Personal notifications for a user |

A user viewing a CR detail page joins `cr:{crId}`. When they navigate away, they leave the room. Multiple users can view the same CR simultaneously — they all receive the same events.

### Events Emitted to Clients

The server emits these Socket.io events to rooms:

```typescript
// Events emitted to cr:{crId} rooms:

// CR state transition
io.to(`cr:${crId}`).emit('cr:state:changed', {
  crId, fromState, toState, reason, timestamp
});

// Activity status update
io.to(`cr:${crId}`).emit('activity:status:changed', {
  activityRecordId, activityType, fromStatus, toStatus, agentId, timestamp
});

// Agent log line (real-time streaming)
io.to(`cr:${crId}`).emit('activity:log', {
  activityRecordId, level, message, timestamp, metadata
});

// Phase started
io.to(`cr:${crId}`).emit('workflow:phase:started', {
  phaseId, phase, phaseNumber, totalPhases, timestamp
});

// Phase completed
io.to(`cr:${crId}`).emit('workflow:phase:completed', {
  phaseId, phase, phaseNumber, totalPhases, result, summary, timestamp
});

// Events emitted to user:{userId} rooms:

// New notification
io.to(`user:${userId}`).emit('notification:created', {
  notificationId, type, severity, crId, title, message, timestamp
});
```

### Connection Lifecycle

```
1. CONNECT
   Client initiates Socket.io connection with JWT
   Server verifies token, accepts or rejects
   
2. AUTHENTICATE
   Middleware extracts user from JWT
   User auto-joins their personal notification room (user:{userId})
   
3. JOIN ROOMS
   Client emits 'join:cr' for each CR they want to watch
   Typically one CR at a time (CR detail view)
   
4. RECEIVE EVENTS
   Server pushes events to joined rooms
   Client updates UI state in real-time
   
5. LEAVE / NAVIGATE
   Client emits 'leave:cr' when navigating away
   Or client disconnects — Socket.io auto-cleans room membership
   
6. RECONNECT
   Socket.io has built-in reconnection with exponential backoff
   On reconnect, client re-authenticates (auth is a callback — the LATEST
   token, not the one the socket was created with) and re-joins rooms
   Once the join is acked, the client compares the CR's `revision` with the
   one it holds and refetches the snapshot only if it moved
```

### Reconnection Strategy

Socket.io handles reconnection automatically. What the client does around it
(`apps/web/src/change-requests/hooks/useLiveCrSnapshot.ts`, `apps/web/src/shared/lib/socketClient.ts`):

```typescript
// Client-side Socket.io configuration — `auth` is a CALLBACK, evaluated on
// every (re)connection attempt, so a token minted after the first connect is
// what the next handshake carries. A fixed `{ token }` pinned the first token
// for the life of the tab and every reconnect after it expired was rejected.
const socket = io(API_URL, {
  auth: (cb) => cb({ token: latestToken }),
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
  transports: ['websocket', 'polling'],
});

socket.on('connect', () => {
  socket.emit('join:cr', { crId }, () => {
    // Acked: the socket is really in the room, nothing from here on is
    // missed. What happened before is a revision compare away.
    // GET /api/change-requests/:crId  → { revision }
    // revision > highestSeen  → one coalesced GET …/snapshot
  });
});

socket.on('connect_error', (err) => {
  // `degraded` → the 20 s revision poll tightens to 5 s.
  // err.message === 'unauthorized' → the token expired. socket.io does not
  // retry a middleware rejection; one throttled (≥ 60 s) router.refresh()
  // mints a new token, the hook re-runs, and connect() goes again with it.
});
```

**Truth is the snapshot, not the event replay.** Every persisting write on the
server bumps `change_requests.revision` (atomic increment) and publishes a bare
`cr.changed { revision, reason }` on the same stream; the fan-out forwards it to
`cr:{id}` like any `cr.*`. On the client every `cr.*` event — rich or bare — is
folded as an instant overlay AND marks the snapshot dirty; a trailing 300 ms
debounce with a 1 s max wait turns a burst into one `GET …/snapshot`. A refetch
that comes back below the highest revision seen was read before the write
landed and is dropped and re-asked (at most three times). The same "did
anything move?" read runs on join, on tab-visible, and on a 20 s poll (5 s while
degraded) while the CR is non-terminal — the net under a socket that is down or
a room that was empty at the moment of a broadcast.

The replay endpoint (`GET /api/change-requests/:crId/events?since=`) still exists
for triage and the K3 replay guard; the page no longer depends on it. It reads
`shared.event_log`, now committed before durable event delivery. This removes the old
transport-before-history window; revision comparison still detects current-state changes,
including the transient `cr.changed` signals that are not history.

---

## 6. IEventConsumer Interface

```typescript
// src/events/interfaces/IEventConsumer.ts

export interface IEventConsumer {
  /**
   * Process a single domain event.
   * Implementations decide what to do: push to Socket.io, write to DB, etc.
   */
  consume(event: DomainEvent): Promise<void>;
}
```

### Consumer Loop (Shared Infrastructure)

Both consumers share the same Redis Stream reading loop. The loop is responsible for reading, dispatching to the consumer, and acknowledging:

```typescript
// src/events/StreamConsumerLoop.ts

import { Redis } from 'ioredis';
import { IEventConsumer } from './interfaces/IEventConsumer';
import { ILogger } from '../logging/interfaces/ILogger';
import { DomainEvent, EventStreamConfig } from './types';

export class StreamConsumerLoop {
  private running = false;

  constructor(
    private readonly redis: Redis,
    private readonly consumer: IEventConsumer,
    private readonly config: EventStreamConfig,
    private readonly groupName: string,
    private readonly consumerName: string,
    private readonly logger: ILogger
  ) {}

  async start(): Promise<void> {
    this.running = true;
    this.logger.info('Stream consumer started', {
      group: this.groupName,
      consumer: this.consumerName,
    });

    while (this.running) {
      try {
        const results = await this.redis.xreadgroup(
          'GROUP', this.groupName, this.consumerName,
          'COUNT', String(this.config.readCount),
          'BLOCK', String(this.config.readBlockTimeout),
          'STREAMS', this.config.streamKey,
          '>' // Only read new (undelivered) messages
        );

        if (!results) continue; // Timeout — no new messages

        for (const [, messages] of results) {
          for (const [messageId, fields] of messages) {
            try {
              const event = this.deserializeMessage(fields);
              await this.consumer.consume(event);

              // Acknowledge successful processing
              await this.redis.xack(this.config.streamKey, this.groupName, messageId);
            } catch (err) {
              this.logger.error('Failed to process event', {
                messageId,
                group: this.groupName,
                error: (err as Error).message,
              });
              // Message stays in PEL (Pending Entries List) for retry
              // A separate claim process can pick up stale PEL entries
            }
          }
        }
      } catch (err) {
        this.logger.error('Stream read error', {
          group: this.groupName,
          error: (err as Error).message,
        });
        // Back off on Redis connection errors
        await this.sleep(1000);
      }
    }
  }

  stop(): void {
    this.running = false;
  }

  private deserializeMessage(fields: string[]): DomainEvent {
    // Fields come as [key, value, key, value, ...]
    const fieldMap = new Map<string, string>();
    for (let i = 0; i < fields.length; i += 2) {
      fieldMap.set(fields[i], fields[i + 1]);
    }

    const data = fieldMap.get('data');
    if (!data) throw new Error('Event message missing "data" field');

    return JSON.parse(data) as DomainEvent;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
```

### SocketIOEventConsumer

Routes events to the appropriate Socket.io room:

```typescript
// src/realtime/SocketIOEventConsumer.ts

import { Server as SocketIOServer } from 'socket.io';
import { IEventConsumer } from '../events/interfaces/IEventConsumer';
import { DomainEvent } from '../events/types';
import { ILogger } from '../logging/interfaces/ILogger';

export class SocketIOEventConsumer implements IEventConsumer {
  // Maps domain event types to Socket.io event names
  private static readonly EVENT_MAP: Record<string, string> = {
    'cr.state.changed': 'cr:state:changed',
    'activity.status.changed': 'activity:status:changed',
    'activity.log': 'activity:log',
    'workflow.phase.started': 'workflow:phase:started',
    'workflow.phase.completed': 'workflow:phase:completed',
    'notification.created': 'notification:created',
  };

  constructor(
    private readonly io: SocketIOServer,
    private readonly logger: ILogger
  ) {}

  async consume(event: DomainEvent): Promise<void> {
    const socketEvent = SocketIOEventConsumer.EVENT_MAP[event.type];
    if (!socketEvent) {
      this.logger.debug('No Socket.io mapping for event type', { type: event.type });
      return;
    }

    // Route CR-scoped events to the CR room
    if (event.crId) {
      const room = `cr:${event.crId}`;
      this.io.to(room).emit(socketEvent, {
        ...event.payload,
        timestamp: event.timestamp,
      });
    }

    // Route notification events to the user's personal room
    if (event.type === 'notification.created') {
      const userId = (event.payload as any).userId;
      if (userId) {
        this.io.to(`user:${userId}`).emit(socketEvent, {
          ...event.payload,
          timestamp: event.timestamp,
        });
      }
    }
  }
}
```

### History is a producer-side responsibility

There is no current event archiver consumer. `IEventLog` append commits before generic Redis
delivery, and existing consumers continue to fan out, update projections or schedule their own
work. `IEventLogRepository` retains reconnect and batched query behavior. See section 8 for the
transaction boundary and the bounded retirement of the old consumer group.

---

## 7. Agent Log Streaming

### The Problem

When an agent (e.g., Claude Code doing solution architecture) is executing, it produces output over time — reading files, reasoning, generating content. This output must stream to the UI in real-time so the user can see what the agent is doing and catch issues early.

### IAgentLogger Interface

Agents use a dedicated logger interface that publishes log lines as events. This is separate from the system logger (`ILogger`) — agent logs are domain events destined for the UI, not operational logs destined for the log aggregator.

```typescript
// src/agents/interfaces/IAgentLogger.ts

export interface IAgentLogger {
  /**
   * Log a message from agent execution. Published as an activity.log event.
   */
  log(level: 'debug' | 'info' | 'warn' | 'error', message: string, metadata?: Record<string, unknown>): void;

  /**
   * Convenience methods
   */
  debug(message: string, metadata?: Record<string, unknown>): void;
  info(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
  error(message: string, metadata?: Record<string, unknown>): void;

  /**
   * Flush any buffered log entries. Call this before the agent completes.
   */
  flush(): Promise<void>;
}
```

### Why IAgentLogger is Separate from ILogger

| Concern | ILogger | IAgentLogger |
|---------|---------|--------------|
| **Audience** | Operators, developers | End users watching the CR |
| **Destination** | Log aggregator / stdout | Redis Stream → Socket.io → UI |
| **Content** | Operational (errors, performance, traces) | Domain (what the agent is doing, producing) |
| **Frequency** | Moderate | High (per agent output line) |
| **Buffering** | Typically async with write-behind | Must buffer and batch to avoid flooding Redis |

This is ISP in action — agents need a logging interface tailored to their use case, not a general-purpose system logger.

### Implementation — BufferedAgentLogger

```typescript
// src/agents/BufferedAgentLogger.ts

import { IAgentLogger } from './interfaces/IAgentLogger';
import { IEventPublisher } from '../events/interfaces/IEventPublisher';
import { EventFactory } from '../events/EventFactory';
import { ActivityLogPayload } from '../events/types';

export class BufferedAgentLogger implements IAgentLogger {
  private buffer: ActivityLogPayload[] = [];
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly eventPublisher: IEventPublisher,
    private readonly activityRecordId: string,
    private readonly crId: string,
    private readonly agentId: string,
    private readonly correlationId: string,
    private readonly bufferSize: number = 10,
    private readonly flushIntervalMs: number = 200
  ) {
    // Start periodic flush
    this.flushTimer = setInterval(() => this.flush(), this.flushIntervalMs);
  }

  log(level: 'debug' | 'info' | 'warn' | 'error', message: string, metadata?: Record<string, unknown>): void {
    this.buffer.push({
      activityRecordId: this.activityRecordId,
      crId: this.crId,
      level,
      message,
      agentId: this.agentId,
      metadata,
    });

    // Flush immediately if buffer is full
    if (this.buffer.length >= this.bufferSize) {
      void this.flush();
    }
  }

  debug(message: string, metadata?: Record<string, unknown>): void {
    this.log('debug', message, metadata);
  }

  info(message: string, metadata?: Record<string, unknown>): void {
    this.log('info', message, metadata);
  }

  warn(message: string, metadata?: Record<string, unknown>): void {
    this.log('warn', message, metadata);
  }

  error(message: string, metadata?: Record<string, unknown>): void {
    this.log('error', message, metadata);
  }

  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;

    const entries = this.buffer.splice(0); // Drain buffer

    const events = entries.map((entry) =>
      EventFactory.create('activity.log', entry, {
        crId: this.crId,
        correlationId: this.correlationId,
        source: 'agent',
      })
    );

    await this.eventPublisher.publishBatch(events);
  }

  /**
   * Stop the flush timer. Must be called when the agent completes.
   */
  async dispose(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush(); // Final flush
  }
}
```

### Buffering Strategy

Agent log lines can arrive at very high frequency (especially during Claude Code output streaming). Publishing each line individually would create unnecessary Redis overhead. The `BufferedAgentLogger` batches log entries:

- **Buffer size**: 10 entries. When 10 entries accumulate, flush immediately.
- **Flush interval**: 200ms. Even if fewer than 10 entries, flush every 200ms so logs appear in near-real-time.
- **Disposal**: When the agent completes, `dispose()` stops the timer and flushes remaining entries.

This gives the UI near-real-time updates (200ms max latency) while batching Redis writes efficiently.

### Usage in Agent Base Class

```typescript
// In the base Agent abstraction

abstract class BaseAgent {
  protected agentLogger: IAgentLogger;

  async execute(context: ActivityContext): Promise<ActivityResult> {
    this.agentLogger = new BufferedAgentLogger(
      this.eventPublisher,
      context.activityRecordId,
      context.crId,
      this.agentId,
      context.correlationId
    );

    try {
      this.agentLogger.info('Agent execution started');
      const result = await this.doWork(context);
      this.agentLogger.info('Agent execution completed', { status: result.status });
      return result;
    } catch (err) {
      this.agentLogger.error('Agent execution failed', { error: (err as Error).message });
      throw err;
    } finally {
      await (this.agentLogger as BufferedAgentLogger).dispose();
    }
  }

  protected abstract doWork(context: ActivityContext): Promise<ActivityResult>;
}
```

---

## 8. Durable Event History and Delivery

### History and sequence allocation

`shared/core/ports/EventLog.port.ts` defines `IEventLog`; its adapter is
`shared/infrastructure/data/prisma/PrismaEventLog.ts`. History lives in `shared.event_log`;
`shared.event_log_streams` holds counter rows. `streamForEvent` names a CR stream `cr/<id>` or
a platform stream `platform/<entity-type-or-workflow>/<entity-id-or-global>`. This sequence is
independent of `CrState.seq` and Redis stream ids.

A counter-row lock allocates sequence, with no gap for an idempotent duplicate or a losing
cross-stream identity race. Historical rows can retain a null event id and use their fixed
row identity. Standalone appends retry serialization/deadlock failures. A caller-owned
`appendIn` / `appendEventIn` shares the owner transaction and requires retry of that whole
transaction through `retryEventLogTransaction`, not retry inside an aborted transaction.
Owner locks precede counter locks. The CR projector commits its state and event together;
setting/provider writes and seeded history use the same append seam.

Migration `20261025090000_durable_event_log` backfills existing streams and sequence in
`(created_at, id)` order and initializes their counters. It preserves historical identities
and metadata. Existing `IEventLogRepository` / `PrismaEventLogRepository` readers retain their
batched, cross-CR and reconnect queries, including `latestOfType`, `allForCr` and `since`.

### Atomic delivery through the existing outbox

An event with a transport envelope appends history and queues delivery in the same transaction.
`PrismaSignalOutbox` implements the generic delivery port over the existing
`platform.agent_signal_outbox`; no second outbox is introduced. `delivery_kind = signal` keeps
scoped signal semantics, while `delivery_kind = event` carries a UUID, cause key
`event:<internal-event-id>` and TEXT envelope. Subject/customer columns may be null only for
generic rows. Every signal query and mark filters its discriminator, even without a type prefix.

The TEXT envelope holds the original ordered Redis field strings, including the already-encoded
`data`. JSON key order and absent wire event ids survive unchanged. Existing direct database-only
writers without an envelope do not acquire a new broadcast as a side effect.

`EventDeliveryRelay` runs at boot and every second under an advisory lock. It prepares consumer
readiness, drains at most 100 pending rows per pass and stops on a failure, preserving order.
It calls raw `RedisStreamsEventPublisher`, never the durable publisher recursively. Failed
transport leaves committed queue rows pending. Shutdown stops the timer and awaits the current
pass before disconnecting Redis.

Redis Lua appends with `XADD` before storing the delivery-id marker: a failed append cannot
create a false success marker. Retrying a delivery after a lost database acknowledgement does
not append another message while its marker remains. Markers expire after 30 days and remain
transport state, not authoritative history.

### Transient and deleted-owner exceptions

`cr.changed` bypasses the log and generic outbox. A known deleted CR cannot acquire a new history
row. Its event still uses the original raw transport, with consumer readiness first for a
non-transient signal; Redis failure propagates so the original signal outbox can retry. Other
persistence failures propagate. No phantom CR, stream counter or generic delivery is invented
for an orphan.

Audit facts remain synchronous and nonthrowing through `IAuditEmitter`, without an outbox.
Session logs, work-signal streams and immutable run records keep their existing contracts.

### Retiring the legacy transport-first group

`shared/infrastructure/events/retireEventArchiver.ts` is an upgrade handoff, not a running history
consumer. Readiness retains the old `rogo-archiver` group's pending and unread entries before
new generic delivery proceeds. Each entry is parsed and appended without an envelope, then
acknowledged after commit. An absent original id uses stable `redis:<stream-id>` identity.
`cr.changed` and known gone-CR history are explicit exclusions; imported messages are not
republished.

Each pass is bounded to 1,000 messages or 20 seconds. Remaining backlog throws
`EventArchiverRetirementPending`; the next readiness tick continues from acknowledged progress.
An atomic Lua guard checks pending work and claims a racing unread entry before it may destroy
the group. A racing old consumer therefore cannot lose a claimed entry. Malformed or trimmed
pending messages refuse retirement and keep readiness blocked for diagnosis. A missing group
means the handoff already completed.

---

## 9. Notification Events

### Notification Types for MVP v1

| Type | Trigger | Severity | Recipient |
|------|---------|----------|-----------|
| `workflow_blocked` | Activity failed after 3 retries | `blocker` | CR creator |
| `approval_required` | Human agent activity reached | `warning` | Assigned human agent |
| `workflow_completed` | CR workflow finished successfully | `info` | CR creator |
| `cr_failed` | Unrecoverable failure | `error` | CR creator |
| `cr_cancelled` | CR was cancelled | `info` | CR creator |

### Flow

```
Activity fails 3 times
       │
       ▼
Orchestrator detects max retries exceeded
       │
       ├──► Update CR state to 'blocked'
       │    (publishes cr.state.changed event)
       │
       └──► Create notification in DB
            (notifications table)
                 │
                 └──► Publish notification.created event
                      │
                      ├──► SocketIOEventConsumer
                      │    → io.to('user:{userId}').emit('notification:created', ...)
                      │    → User sees notification badge in UI
                      │
                      └──► History was committed with its delivery
                           before transport reached this consumer flow
```

### Notification Service

```typescript
// src/notifications/interfaces/INotificationService.ts

export interface INotificationService {
  /**
   * Create a notification and publish a notification.created event.
   */
  notify(params: CreateNotificationParams): Promise<void>;
}

export interface CreateNotificationParams {
  type: NotificationType;
  severity: 'info' | 'warning' | 'error' | 'blocker';
  recipientUserId: string;
  crId?: string;
  title: string;
  message: string;
  correlationId?: string;
}
```

```typescript
// src/notifications/NotificationService.ts

import { INotificationService, CreateNotificationParams } from './interfaces/INotificationService';
import { INotificationRepository } from '../repositories/interfaces/INotificationRepository';
import { IEventPublisher } from '../events/interfaces/IEventPublisher';
import { EventFactory } from '../events/EventFactory';

export class NotificationService implements INotificationService {
  constructor(
    private readonly notificationRepo: INotificationRepository,
    private readonly eventPublisher: IEventPublisher
  ) {}

  async notify(params: CreateNotificationParams): Promise<void> {
    // 1. Persist to notifications table
    const notification = await this.notificationRepo.create({
      changeRequestId: params.crId ?? null,
      recipientUserId: params.recipientUserId,
      notificationType: params.type,
      severity: params.severity,
      title: params.title,
      message: params.message,
      channels: ['in_app'], // MVP v1: in-app only
    });

    // 2. Publish event for real-time delivery
    const event = EventFactory.create(
      'notification.created',
      {
        notificationId: notification.id,
        type: params.type,
        severity: params.severity,
        userId: params.recipientUserId,
        crId: params.crId,
        title: params.title,
        message: params.message,
      },
      {
        crId: params.crId,
        correlationId: params.correlationId,
        source: 'system',
      }
    );

    await this.eventPublisher.publish(event);
  }
}
```

### DB Schema (Reference)

From `data-model-and-schema-design.md`:

```sql
CREATE TABLE notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    change_request_id UUID REFERENCES change_requests(id) ON DELETE CASCADE,
    workflow_step_id UUID REFERENCES workflow_steps(id) ON DELETE SET NULL,
    recipient_user_id VARCHAR(255) NOT NULL,
    notification_type VARCHAR(100) NOT NULL,
    severity VARCHAR(50) NOT NULL DEFAULT 'info',
    title VARCHAR(500) NOT NULL,
    message TEXT,
    channels TEXT[] NOT NULL,
    sent_at TIMESTAMP WITH TIME ZONE,
    read_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
```

For MVP v1, `channels` will always be `['in_app']`. Email and push channels are future additions — the schema already supports them.

---

## 10. SOLID Compliance

### Single Responsibility (SRP)

| Component | Responsibility | What it does NOT do |
|-----------|---------------|---------------------|
| `DurableEventPublisher` | Commit history and delivery before transport | Does not derive current CR state or replace audit facts |
| `RedisStreamsEventPublisher` | Prepare consumers and append exact wire fields | Does not append event history |
| `SocketIOEventConsumer` | Route events from stream to Socket.io rooms | Does not persist events, manage connections, or authenticate |
| `PrismaEventLog` | Ordered durable append and read | Does not deliver Redis messages or derive current state |
| `EventDeliveryRelay` | Retry committed generic deliveries | Does not append another event or own audit facts |
| `BufferedAgentLogger` | Buffer and publish agent log entries as events | Does not format logs for operators or write to stdout |
| `NotificationService` | Create notifications in DB and publish events | Does not deliver to email/push or manage UI state |
| `StreamConsumerLoop` | Read from Redis Stream, dispatch, acknowledge | Does not know what consumers do with events |
| `EventFactory` | Create well-formed `DomainEvent` objects | Does not publish or consume |

### Open/Closed (OCP)

Adding a new event type (e.g., `cr.comment.added`) requires:

1. Add the type string to the `EventType` union.
2. Define the payload interface.
3. Produce the event in the relevant service.

No modifications to the durable log, delivery relay, `StreamConsumerLoop`, or Socket.io fan-out (the Socket.io consumer maps unknown types gracefully — a new entry in `EVENT_MAP` is optional configuration, not a code change).

### Liskov Substitution (LSP)

Production wires `DurableEventPublisher` behind `IEventPublisher`; tests can inject
`shared/core/ports/__fakes__/FakeEventPublisher.ts` to collect publishes. A replacement durable
transport must keep the log/outbox transaction, original wire fields and retry behavior. Domain
callers continue to invoke only `publish(event)`.

### Interface Segregation (ISP)

| Interface | Purpose | Why it's separate |
|-----------|---------|-------------------|
| `IEventPublisher` | Publish events | Producers don't need consumer APIs |
| `IEventConsumer` | Consume events | Consumers don't need publisher APIs |
| `IAgentLogger` | Agent-facing log streaming | Agents don't need system logging APIs |
| `ILogger` | System operational logging | Operators don't need event publishing APIs |
| `IEventLog` | Durable append and sequence reads | Writers do not need notification repositories |
| `IEventLogRepository` | Existing batched/reconnect queries | Readers do not need transport delivery APIs |
| `IEventDeliveryOutbox` / `IEventTransport` | Pending delivery and raw transport | The relay does not re-enter durable publication |
| `INotificationRepository` | Notification CRUD | Notification service doesn't need event log repo |

### Dependency Inversion (DIP)

```
High-level                    Abstraction                    Low-level
─────────────────────────────────────────────────────────────────────
CR Service          ──►   IEventPublisher          ◄──  DurableEventPublisher
Temporal Activity   ──►   IEventPublisher          ◄──  DurableEventPublisher
Base Agent          ──►   IAgentLogger             ◄──  BufferedAgentLogger
Socket.io adapter   ──►   IEventConsumer           ◄──  SocketIOEventConsumer
History writer      ──►   IEventLog                ◄──  PrismaEventLog
History reader      ──►   IEventLogRepository      ◄──  PrismaEventLogRepository
Delivery relay      ──►   IEventDeliveryOutbox     ◄──  PrismaSignalOutbox
Notification svc    ──►   INotificationRepository  ◄──  PrismaNotificationRepository
Notification svc    ──►   IEventPublisher          ◄──  DurableEventPublisher
```

No high-level module imports Redis, Prisma, or Socket.io directly. All dependencies point inward toward abstractions.

---

## 11. Error Handling

### Publisher Errors

A durable append failure propagates to the caller; transactional writers retry serialization
or deadlock failures at their complete transaction boundary. After history and delivery commit,
a Redis outage leaves the generic row pending for boot/periodic retries. The relay records a
failed attempt and stops that pass. Consumer readiness and legacy-import failure likewise keep
queued delivery pending instead of publishing ahead of `$` consumers.

`cr.changed` remains transient. A known deleted-CR event skips history but keeps its original raw
publish; a transport error propagates to the source signal's retry path. These exceptions do not
invent generic history or suppress a retryable signal failure.

### Consumer Errors

If a consumer fails to process an event:

- The message is NOT acknowledged (`XACK` is not called).
- The message remains in the consumer group's Pending Entries List (PEL).
- On the next read iteration, the consumer picks up pending messages via `XAUTOCLAIM` or by reading the PEL.
- After configurable retries, the message is logged and acknowledged to prevent permanent blocking.

```typescript
// Periodic PEL cleanup (runs alongside the main consumer loop)

async function claimStalePendingMessages(
  redis: Redis,
  config: EventStreamConfig,
  groupName: string,
  consumerName: string,
  minIdleTimeMs: number = 60_000
): Promise<void> {
  const result = await redis.xautoclaim(
    config.streamKey,
    groupName,
    consumerName,
    String(minIdleTimeMs),
    '0-0',      // Start scanning from the beginning
    'COUNT', '10'
  );

  // result contains claimed messages — process and ACK them
}
```

### Socket.io Delivery Failures

Socket.io emit is fire-and-forget to connected clients. If a client is disconnected:

- Socket.io silently drops the message (room has no members).
- Nothing is replayed. When the client reconnects (or the tab becomes visible, or
  the 20 s / 5 s-degraded poll fires) it reads the CR row's `revision` and, if it
  is past the one it holds, refetches the whole snapshot once. The snapshot is
  the source of truth; the events are only ever an instant overlay on top of it.
- A server write that persists without bumping `revision` is invisible to this
  path — that is why the bump lives below the call sites (the CR store's phase
  writes in `core/pipeline/cr-store-phases.ts`, `PrismaInteractiveTicketService`, the
  activity executor), each through `ICrChangeNotifier`.
- This is by design — real-time delivery is best-effort, the DB is the source of truth.

---

## 12. Configuration

### Redis and delivery settings

`REDIS_URL` supplies the Redis connection. Current stream/group setup and read-loop defaults live
in `shared/infrastructure/events/setupConsumerGroups.ts` and `StreamConsumerLoop.ts`; the raw
publisher uses `MAXLEN ~ 100000`. The generic relay's default interval is 1,000 ms, its pass reads
100 rows, Redis deduplication lasts 30 days, and the legacy importer defaults to 1,000 messages /
20 seconds per pass. These are implementation defaults, not archiver batching environment knobs.
The retired background archiver has no current batching or group-setting variables.

### Monitoring

Key metrics to track for the event system:

| Metric | Type | Description |
|--------|------|-------------|
| `rogo_events_published_total` | Counter | Total events published, by type |
| `rogo_events_publish_duration_ms` | Histogram | Time to publish an event to Redis |
| `rogo_stream_length` | Gauge | Current Redis Stream length |
| `rogo_consumer_lag` | Gauge | Number of unread messages per consumer group |
| `rogo_consumer_pel_size` | Gauge | Pending Entries List size per consumer group |
| `rogo_socketio_connections` | Gauge | Active Socket.io connections |
| `rogo_socketio_rooms` | Gauge | Active Socket.io rooms |
| `rogo_socketio_events_emitted_total` | Counter | Events emitted to rooms, by event type |

Consumer lag and pending entries still describe transport consumers. For durable delivery,
inspect the generic outbox lane and `events.delivery.failed` / `events.delivery.relay_failed`
logs. `events.archiver.retired` records the legacy handoff; a refusal leaves that group intact.
No new archiver batching metrics are implied by this implementation.

### Health Check Integration

The event system contributes to the `/health` endpoint:

```typescript
// Event system health check
async function checkEventSystemHealth(redis: Redis): Promise<HealthStatus> {
  try {
    // Check Redis connectivity
    await redis.ping();

    // Check stream exists
    const streamInfo = await redis.xinfo('STREAM', 'rogo:events');

    // Check consumer groups exist
    const groups = await redis.xinfo('GROUPS', 'rogo:events');

    return {
      status: 'healthy',
      stream: {
        length: streamInfo[1],
        consumerGroups: groups.length,
      },
    };
  } catch (err) {
    return {
      status: 'unhealthy',
      error: (err as Error).message,
    };
  }
}
```

---

## Summary

| Component | Interface | Implementation | Responsibility |
|-----------|-----------|----------------|----------------|
| Event Publisher | `IEventPublisher` | `DurableEventPublisher` | Commit history and transport queue, then attempt delivery |
| Socket.io Consumer | `IEventConsumer` | `SocketIOEventConsumer` | Route events to Socket.io rooms |
| Durable history | `IEventLog` | `PrismaEventLog` | Append ordered history before delivery |
| Durable delivery | `IEventDeliveryOutbox` / `IEventTransport` | `PrismaSignalOutbox`, `EventDeliveryRelay`, `RedisStreamsEventPublisher` | Retry exact wire envelopes from the existing outbox |
| Consumer Loop | (internal) | `StreamConsumerLoop` | XREADGROUP + dispatch + XACK |
| Agent Logger | `IAgentLogger` | `BufferedAgentLogger` | Buffer + publish agent log events |
| Notification Service | `INotificationService` | `NotificationService` | Create notification + publish event |
| Event Factory | (static) | `EventFactory` | Create well-formed DomainEvent objects |
| Socket.io Server | (setup fn) | `createSocketIOServer` | Auth, rooms, connection lifecycle |

All services depend on interfaces. All implementations are injectable. New event types, new consumers, and new transports are additions, not modifications. The event system is the backbone of Rogo's observability and real-time experience.
