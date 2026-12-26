# PulseRoom ⚡

**A horizontally scalable real-time collaborative chat backend with a shared, token-streaming `@ai` co-pilot.**

Built with **Node.js, Express, Socket.io, Redis (`ioredis` + Pub/Sub Adapter + Lua), MongoDB (Mongoose), and Google Gemini** — paired with a two-pane React test client designed to demonstrate multi-user, multi-instance WebSocket behavior side by side in a single browser tab.

- **Live Demo (Two-Pane Client):** https://pulseroom-phi.vercel.app
- **Backend Health Check:** https://pulseroom-iepx.onrender.com/health

> **Note on free-tier cold start:** The backend is hosted on Render's free tier and sleeps after 15 minutes of inactivity. The first request may take ~30 seconds to wake the container; subsequent WebSocket and REST operations run at normal speed.

---

## Try the Live Demo in 30 Seconds

The frontend renders **Pane A** and **Pane B** side by side so you can test real-time multi-user collaboration without opening an incognito window:

1. **Register** User 1 in **Pane A** (e.g. `alice`) and User 2 in **Pane B** (e.g. `bob`).
2. Create a room in **Pane A**, click **Copy ID**, paste it into **Join by Room ID** in **Pane B**, and click **Join**.
3. Type in either pane to verify **ephemeral typing indicators**, **multi-tab presence (`Online (2)`)**, and **instant message delivery**.
4. Send `@ai explain Redis Pub/Sub in 3 bullet points` — watch **both panes receive the live token stream simultaneously**, or click **Cancel** from *either* user's pane mid-stream to abort generation across the room.

---

## System Architecture

```mermaid
flowchart LR
    subgraph Clients["Browser Clients"]
        CA["Client A (WebSocket + REST)"]
        CB["Client B (WebSocket + REST)"]
    end

    subgraph Backend["Stateless REST + Stateful WebSocket Tier"]
        N1["Node.js + Socket.io (:3001)"]
        N2["Node.js + Socket.io (:3002)"]
    end

    subgraph Data["Shared State & Persistence"]
        R[("Redis 7 — Pub/Sub, Cache, Presence, Locks, Lua")]
        M[("MongoDB 7 — Users, Rooms, Messages")]
    end

    G["Google Gemini API (Streaming)"]

    CA <-->|"JWT Handshake + Events"| N1
    CB <-->|"JWT Handshake + Events"| N2

    N1 <-->|"Redis Adapter + serverSideEmit"| R
    N2 <-->|"Redis Adapter + serverSideEmit"| R

    N1 <-->|"MULTI/EXEC • HINCRBY • SET NX • EVAL"| R
    N2 <-->|"MULTI/EXEC • HINCRBY • SET NX • EVAL"| R

    N1 <-->|"Compound-Indexed Queries"| M
    N2 <-->|"Compound-Indexed Queries"| M

    N1 -->|"Async Token Stream + AbortController"| G
    N2 -->|"Async Token Stream + AbortController"| G
```

### Shared `@ai` Streaming & Cross-Instance Cancellation Flow

```mermaid
sequenceDiagram
    participant A as Alice (:3001)
    participant N1 as Node :3001
    participant R as Redis
    participant N2 as Node :3002
    participant B as Bob (:3002)
    participant G as Gemini API

    A->>N1: message:send ("@ai explain ACID")
    N1->>R: Lua EVAL rate limit (rl:msg + rl:ai + rl:ai:global)
    N1-->>A: message:new + ack { ok: true } (non-blocking)
    N1->>R: PUBLISH message:new (relayed to N2 and Bob)

    N1->>R: SET room:{id}:ai:lock {streamId} EX 45 NX
    R-->>N1: "OK" (lock acquired)
    N1->>R: LRANGE room:{id}:recent 0 -1 (20-msg context)
    N1-->>A: ai:start { roomId, streamId }
    N1->>R: PUBLISH ai:start (relayed to N2 and Bob)

    N1->>G: generateContentStream (with AbortSignal)
    loop For each streamed token chunk
        G-->>N1: chunk.text
        N1-->>A: ai:chunk { streamId, text }
        N1->>R: PUBLISH ai:chunk (relayed to N2 and Bob)
    end

    opt Bob clicks Cancel on :3002 mid-stream
        B->>N2: ai:cancel { roomId }
        N2->>R: io.serverSideEmit("ai:cancel", roomId)
        R->>N1: serverSideEmit("ai:cancel", roomId)
        N1->>N1: controller.abort() throws AbortError
        N1-->>A: ai:error { reason: "cancelled" }
        N1->>R: PUBLISH ai:error (relayed to N2 and Bob)
    end

    N1->>R: Lua compare-and-delete room:{id}:ai:lock (finally)
```

---

## Core Engineering & HLD Decisions

### 1. Horizontal WebSocket Scaling (`@socket.io/redis-adapter`)
WebSocket servers are stateful: a default Socket.io instance tracks rooms in an in-process JavaScript `Map`, isolating users connected to `:3001` from users on `:3002`.
- PulseRoom attaches `@socket.io/redis-adapter` using a dedicated **`pubClient` / `subClient`** TCP connection pair (since a Redis connection in `SUBSCRIBE` mode is protocol-locked from running regular commands) alongside a separate `redis` client for application commands.
- Adapter broadcasts run in $O(K)$ across $K$ subscribed server instances, and `SIGINT`/`SIGTERM` handlers drain Socket.io, Redis, and MongoDB connections cleanly on shutdown.

### 2. Cache-Aside Room History & Partial-Cache Prevention (`RPUSHX`)
Room history is read-heavy (every room open, tab switch, and `@ai` context lookup reads recent messages).
- **Read path (`GET /api/rooms/:id/messages`):** Verifies room membership (`403`) *before* touching Redis to prevent unauthorized cache reads. Checks `LRANGE room:{id}:recent 0 -1` (~0.2 ms); on a cache miss, queries the newest 50 messages from MongoDB via the `{ roomId: 1, createdAt: -1 }` compound index and rebuilds the list atomically (`MULTI: DEL → RPUSH → LTRIM -50 -1 → EXPIRE 3600`).
- **Write path (`message:send`):** Uses **`RPUSHX`** (push *only if key exists*) + `LTRIM -50 -1` + `EXPIRE 3600` in a pipeline. If an idle room's cache key expired, `RPUSH` would create a 1-message list that causes the next reader to see a false cache hit with 1 message instead of 50; `RPUSHX` safely no-ops so the next read refills all 50 from MongoDB.

### 3. Multi-Tab Reference-Counted Presence (`Set` + `Hash`)
Tracking online users with a single Redis `Set` breaks when a user opens two tabs and closes one (`SREM` marks them offline while Tab 1 is still active).
- PulseRoom pairs `room:{id}:online` (**Set** of serialized `{ id, username }` objects — zero MongoDB lookups on read) with `room:{id}:online:counts` (**Hash** of `userId → openSocketCount` updated via atomic $O(1)$ `HINCRBY`).
- `SADD` and `presence:update` broadcasts fire only on the `0 → 1` transition; `HDEL` + `SREM` fire only when the count drops to `≤ 0`.
- Tab-close cleanup runs in Socket.io's **`disconnecting`** hook (before Socket.io clears `socket.rooms` on `disconnect`), taking a synchronous snapshot `[...socket.rooms]` prior to the first `await` so room membership isn't mutated mid-iteration.

### 4. Non-Blocking Shared `@ai` Co-Pilot, Distributed Lock & Cross-Instance Cancel
- **Non-blocking trigger:** `@ai <prompt>` messages are saved and acknowledged as normal chat messages in ~5 ms; `runAiStream` executes asynchronously in the background without blocking the sender's ack or Node's event loop.
- **Zero-duplicate ID design:** A MongoDB `ObjectId` is pre-generated as `streamId` before `ai:start`, then reused as `_id` when persisting the finished AI document, making client deduplication between the live streaming bubble and cached/stored history deterministic.
- **Distributed room lock:** `SET room:{id}:ai:lock <streamId> EX 45 NX` enforces one active stream per room across all instances with a 45-second crash-recovery TTL. Lock release in `finally` uses an atomic Lua compare-and-delete (`GET == streamId`) so a delayed stream can never delete a newer stream's lock.
- **Cross-instance `AbortController`:** Each stream registers a local `AbortController` + `AI_TIMEOUT_MS` timer (`clearTimeout` guaranteed in `finally`). If User B on `:3002` cancels a stream running on `:3001`, `:3002` relays `io.serverSideEmit("ai:cancel", roomId)` over Redis Pub/Sub so `:3001` aborts the live Gemini HTTP stream immediately.

### 5. Atomic Redis Lua Rate Limiting ($O(1)$)
Implementing fixed-window rate limiting with two separate Node calls (`INCR` followed by `EXPIRE`) has a crash race: if Node crashes between `INCR` (`count = 1`) and `EXPIRE`, the key persists with `TTL = -1` and permanently locks out the user.
- PulseRoom executes `INCR` + `TTL` check + `EXPIRE` inside a single atomic Redis **Lua script (`EVAL`)**:
  - **Chat messages (`rl:msg:{userId}`):** 15 messages / 10s per user
  - **`@ai` per-user (`rl:ai:{userId}`):** 4 prompts / 60s per user
  - **`@ai` global shield (`rl:ai:global`):** 20 prompts / 60s across all users (protects LLM quota against multi-account scripted abuse)

### 6. Graceful Redis Degradation
All three `ioredis` clients (`app`, `pub`, `sub`) attach `error` and `reconnecting` listeners so transient Redis drops never crash the Node process with unhandled `EventEmitter` exceptions. When Redis is unavailable, history reads fall back to MongoDB, rate limiters fail open for chat, and message persistence continues uninterrupted.

---

## Data Layer & Redis Key Schema

### Redis Keys

| Key Pattern | Type | TTL | Commands ($O$-Complexity) | Purpose |
|---|---|---|---|---|
| `room:{roomId}:recent` | List | `3600s` (sliding) | `LRANGE` $O(N)$, `RPUSHX`/`LTRIM` $O(1)$ | Newest 50 serialized messages (`N ≤ 50`) |
| `room:{roomId}:online` | Set | — | `SADD`/`SREM` $O(1)$, `SMEMBERS` $O(N)$ | Currently online users in room |
| `room:{roomId}:online:counts` | Hash | — | `HINCRBY`/`HDEL` $O(1)$ | Open socket/tab count per `userId` |
| `room:{roomId}:typing:{userId}` | String | `5s` | `SET EX`/`DEL` $O(1)$ | Self-expiring typing state |
| `room:{roomId}:ai:lock` | String | `45s` | `SET NX EX` $O(1)$, Lua `EVAL` $O(1)$ | Distributed per-room `@ai` stream lock |
| `rl:msg:{userId}` | String | `10s` | Lua `EVAL` (`INCR` + `EXPIRE`) $O(1)$ | Per-user chat rate limit (`15 / 10s`) |
| `rl:ai:{userId}` | String | `60s` | Lua `EVAL` (`INCR` + `EXPIRE`) $O(1)$ | Per-user `@ai` rate limit (`4 / 60s`) |
| `rl:ai:global` | String | `60s` | Lua `EVAL` (`INCR` + `EXPIRE`) $O(1)$ | Global `@ai` quota shield (`20 / 60s`) |

### MongoDB Collections & Indexes

- **`users`** — `username` (unique), `email` (unique, lowercase), `passwordHash` (`select: false`, `bcrypt`).
- **`rooms`** — `name`, `createdBy`, `members[]`; indexed on **`{ members: 1 }`** for fast user-room lookups and membership authorization (`Room.exists`).
- **`messages`** — `roomId`, `senderId` (`ObjectId | null`), `senderType` (`"user" | "ai"`), `content` (`maxlength: 4000`), `createdAt`; compound index **`{ roomId: 1, createdAt: -1 }`** supporting newest-50 history fetches without in-memory collection scans.

---

## API & Event Reference

### REST Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | Public | Server liveness check (`{ ok: true }`) |
| `POST` | `/api/auth/register` | Public | Register `{ username, email, password }` → `{ token, user }` (`201` / `409`) |
| `POST` | `/api/auth/login` | Public | Login `{ email, password }` → `{ token, user }` (`200` / `401`) |
| `GET` | `/api/auth/me` | Bearer JWT | Return current authenticated user |
| `POST` | `/api/rooms` | Bearer JWT | Create room `{ name }` (creator added to `members`) |
| `GET` | `/api/rooms` | Bearer JWT | List rooms where current user is a member |
| `POST` | `/api/rooms/:id/join` | Bearer JWT | Idempotently join room via `$addToSet` |
| `GET` | `/api/rooms/:id/messages` | Bearer JWT | Fetch newest 50 messages in chronological order (`403` if non-member) |

### Socket.io Events

Handshake authentication accepts the JWT via `io(URL, { auth: { token } })` or an `Authorization: Bearer <token>` header.

**Client → Server**

| Event | Payload | Ack Response | Behavior |
|---|---|---|---|
| `room:join` | `{ roomId }` | `{ ok, roomId, onlineUsers }` | Verifies Mongo membership, joins room, updates reference-counted presence |
| `room:leave` | `{ roomId }` | `{ ok, roomId }` | Leaves room, clears typing state, decrements presence count |
| `message:send` | `{ roomId, content }` | `{ ok, message }` | Enforces Lua rate limits, persists to Mongo, broadcasts `message:new`, updates Redis cache, triggers `@ai` if prefixed |
| `typing:start` | `{ roomId }` | — | Sets 5s Redis TTL key and broadcasts `typing:update` via `socket.to(roomId)` |
| `typing:stop` | `{ roomId }` | — | Deletes typing key and broadcasts `isTyping: false` |
| `ai:cancel` | `{ roomId }` | `{ ok, roomId }` | Aborts active stream locally or across instances via `io.serverSideEmit` |

**Server → Client**

| Event | Payload |
|---|---|
| `message:new` | `{ _id, roomId, sender: { id, username }, senderType: "user", content, createdAt }` |
| `presence:update` | `{ roomId, users: [{ id, username }] }` |
| `typing:update` | `{ roomId, user: { id, username }, isTyping }` |
| `ai:start` | `{ roomId, streamId, triggeredBy: { id, username } }` |
| `ai:chunk` | `{ roomId, streamId, text }` |
| `ai:done` | `{ roomId, streamId, message }` |
| `ai:error` | `{ roomId, streamId, reason: "busy" \| "cancelled" \| "timeout" \| "empty" \| "error" }` |

---

## Tech Stack & Repository Layout

- **Backend:** Node.js (≥ 20.6), Express 5, Socket.io 4, `@socket.io/redis-adapter`, `ioredis`, Mongoose 9, `@google/genai`, `jsonwebtoken`, `bcryptjs`
- **Frontend:** React 19, Vite 6, `socket.io-client`
- **Infrastructure:** Docker Compose (MongoDB 7 + Redis 7 locally), Render, Vercel, MongoDB Atlas, Redis Cloud

```text
pulseroom/
├── backend/
│   ├── src/
│   │   ├── config/
│   │   │   ├── db.js                     # Mongoose connection bootstrap
│   │   │   └── redis.js                  # Dedicated app, pub, and sub ioredis clients
│   │   ├── controllers/
│   │   │   ├── auth.controller.js        # Register & login + JWT signing
│   │   │   └── room.controller.js        # Room CRUD + cache-aside message history
│   │   ├── middleware/
│   │   │   ├── auth.middleware.js        # Express Bearer JWT guard
│   │   │   └── socketAuth.middleware.js  # Socket.io handshake JWT guard
│   │   ├── models/
│   │   │   ├── user.models.js
│   │   │   ├── room.models.js            # Indexed on { members: 1 }
│   │   │   └── message.models.js         # Compound index { roomId: 1, createdAt: -1 }
│   │   ├── routes/
│   │   │   ├── auth.routes.js
│   │   │   └── room.routes.js
│   │   ├── services/
│   │   │   ├── messageCache.services.js  # RPUSHX + LTRIM cache-aside service
│   │   │   ├── presence.services.js      # Multi-tab HINCRBY presence & TTL typing
│   │   │   ├── ai.services.js            # Gemini streaming, context window, SET NX lock, AbortController
│   │   │   └── rateLimiter.services.js   # Atomic Redis Lua rate limiter
│   │   ├── sockets/
│   │   │   └── room.socket.js            # Real-time room, chat, presence, typing & @ai events
│   │   └── server.js                     # HTTP + Socket.io setup, Redis adapter & graceful shutdown
│   ├── .env.example
│   └── package.json
├── frontend/                             # Two-pane React + Vite real-time test client
├── docker-compose.yml                    # Local MongoDB 7 + Redis 7 with healthchecks
└── README.md
```

---

## Local Setup & Multi-Instance Scaling Verification

**Prerequisites:** Node.js ≥ 20.6, Docker Desktop, and a free [Google AI Studio](https://aistudio.google.com/apikey) Gemini API key.

### 1. Start MongoDB & Redis

```bash
docker compose up -d
docker compose ps   # wait until pulseroom-mongo and pulseroom-redis show "healthy"
```

### 2. Configure Backend Environment

```bash
cd backend
npm install
cp .env.example .env
```

| Variable | Example | Description |
|---|---|---|
| `PORT` | `3001` | HTTP & WebSocket listen port |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Allowed CORS origin (no trailing slash) |
| `MONGO_URI` | `mongodb://localhost:27017/pulseroom` | MongoDB connection URI |
| `REDIS_URL` | `redis://localhost:6379` | Redis connection URI |
| `JWT_SECRET` | `replace-with-32-char-secret` | Secret used to sign and verify JWTs |
| `JWT_EXPIRES_IN` | `1d` | JWT expiration window |
| `GEMINI_API_KEY` | `AIza...` | Google Gemini API key |
| `GEMINI_MODEL` | `gemini-3.1-flash-lite` | Gemini model ID supporting streaming |
| `AI_TIMEOUT_MS` | `30000` | Max duration (ms) before an `@ai` stream auto-aborts |

### 3. Run Two Backend Instances + Frontend Client

Open three terminals:

```bash
# Terminal 1 — Backend Instance A (:3001)
cd backend
npm run dev
```

```bash
# Terminal 2 — Backend Instance B (:3002)
cd backend
PORT=3002 npm run dev          # Windows PowerShell: $env:PORT=3002; npm run dev
```

```bash
# Terminal 3 — Two-Pane React Client (:5173)
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`, keep **Pane A** pointed to `http://localhost:3001` and set **Pane B** to `http://localhost:3002` (before logging in), then join the same room to verify cross-instance messaging, cache-aside hits, multi-tab presence, typing indicators, shared `@ai` token streaming, and cross-instance stream cancellation.
