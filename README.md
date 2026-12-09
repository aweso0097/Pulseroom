# PulseRoom ⚡

> A real-time collaborative workspace backend with a live, shared `@ai` co-pilot.

PulseRoom lets authenticated users join rooms and chat in real time, with a shared AI assistant
that streams its replies live to everyone in the room.

## Tech Stack

- **Backend:** Node.js, Express, Socket.io, Redis (ioredis), MongoDB (Mongoose), Gemini API
- **Frontend:** React + Vite test client
- **Infra:** Docker Compose

## Repository Structure

```
pulseroom/
├── backend/
│   ├── src/
│   │   ├── config/
│   │   ├── models/
│   │   ├── routes/
│   │   ├── controllers/
│   │   ├── middleware/
│   │   ├── sockets/
│   │   ├── services/
│   │   └── utils/
│   ├── .env.example
│   └── package.json
├── frontend/
├── docker-compose.yml
└── README.md
```

## Getting Started

**Prerequisites:** Node.js ≥ 20.6, Docker Desktop.

```bash
# Start MongoDB + Redis
docker compose up -d
docker compose ps          # both services should show "healthy"

# Configure the backend
cd backend
cp .env.example .env       # then fill in values
```
