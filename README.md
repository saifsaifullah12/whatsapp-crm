# WhatsApp CRM

A self-hostable **WhatsApp Business CRM** — split into a React frontend and a Node.js/Express backend, backed by **Neon Postgres**.

Shared inbox · Contacts · Sales pipelines · Broadcasts · No-code automations · Flow builder · AI reply assistant · Public REST API · Multi-language (en / es / ko / pt)

---

## Stack

| Layer | Tech |
|-------|------|
| **Frontend** | React 19 · Vite · TypeScript · Tailwind CSS v4 |
| **Backend** | Node.js · Express · TypeScript |
| **Database** | Neon Postgres (`pg` pool, 60 SQL migrations) |
| **Realtime** | WebSocket (`/ws/realtime`) |
| **Auth** | Custom JWT + HttpOnly cookie sessions |
| **Storage** | Local file storage (`/api/storage/*`) |
| **i18n** | `use-intl` — English, Spanish, Korean, Portuguese |

---

## Project Structure

```
whatsapp-ui-api/
├── api/              # Express backend  →  :3000
│   ├── src/
│   │   ├── routes/   # All API route handlers
│   │   ├── lib/      # Business logic (WhatsApp, AI, automations, …)
│   │   ├── db/       # Neon pg pool, migrations, paged-query
│   │   ├── auth/     # JWT signing, password hashing, request auth
│   │   └── realtime/ # WebSocket hub
│   └── messages/     # Locale JSON files (en / es / ko / pt)
│
├── ui/               # React + Vite frontend  →  :5173
│   ├── src/
│   │   ├── pages/    # Route pages (React.lazy code-split)
│   │   ├── components/  # Feature & UI components
│   │   ├── hooks/    # Custom React hooks
│   │   └── lib/      # API client, realtime client, utilities
│   └── messages/     # Locale JSON files (en / es / ko / pt)
│
├── supabase/
│   └── migrations/   # 60 SQL migration files (applied to Neon)
│
└── mcp-server/       # Model Context Protocol server
```

---

## Quick Start

### Prerequisites

- Node.js 20+
- A [Neon](https://neon.tech) Postgres database (free tier works)
- A Meta Developer App with WhatsApp Business Cloud API access

### 1 — Clone & install

```bash
git clone https://github.com/salmanbarsi8270/whatsapp-crm.git
cd whatsapp-crm

# Install backend deps
cd api && npm install

# Install frontend deps
cd ../ui && npm install
```

### 2 — Configure environment

```bash
cp api/.env.example api/.env
cp ui/.env.example  ui/.env
```

**`api/.env` — required keys:**

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | Neon Postgres connection string (`?sslmode=require`) |
| `AUTH_SECRET` | 64 hex-char JWT signing secret |
| `ENCRYPTION_KEY` | 64 hex-char AES-256-GCM key (WhatsApp token encryption) |
| `META_APP_SECRET` | Meta app secret (comma-separated for multiple) |
| `SITE_URL` | Public URL of the UI (e.g. `http://localhost:5173`) |
| `CORS_ALLOWED_ORIGINS` | Comma-separated allowed origins |

**`ui/.env` — required keys:**

| Variable | Description |
|----------|-------------|
| `VITE_API_URL` | Express API base URL (default: `http://localhost:3000`) |
| `VITE_APP_LOCALE` | UI locale: `en` \| `es` \| `ko` \| `pt` (default: `en`) |

### 3 — Run database migrations

```bash
cd api
npm run db:migrate
```

This applies all 60 SQL migrations to your Neon database.

### 4 — Start dev servers

```bash
# Terminal 1 — API backend on :3000
cd api && npm run dev

# Terminal 2 — UI frontend on :5173
cd ui && npm run dev
```

Open [http://localhost:5173](http://localhost:5173) and sign up for the first account.

---

## API Routes

The Express backend exposes:

| Prefix | Description |
|--------|-------------|
| `POST /api/auth/*` | Sign-up, login, logout, password reset, sessions |
| `GET/POST /api/account/*` | Account, members, invitations, API keys |
| `GET/POST /api/whatsapp/*` | WhatsApp config, send, templates, webhook, media |
| `GET/POST /api/ai/*` | AI config, knowledge base, auto-reply, playground |
| `GET/POST /api/automations/*` | Automation CRUD + engine + cron |
| `GET/POST /api/flows/*` | Flow builder CRUD + activate + runs |
| `GET/POST /api/contacts/*` | Contacts + tags |
| `GET/POST /api/broadcasts/*` | Broadcast CRUD + delivery |
| `GET/POST /api/pipelines/*` | Pipeline + deals |
| `GET/POST /api/quick-replies/*` | Quick replies |
| `GET/POST /api/dashboard/*` | Overview stats + activity feed |
| `GET/POST /api/notifications/*` | Notification read/unread |
| `GET/POST /api/storage/*` | File upload / serve / delete |
| `GET /ws/realtime` | WebSocket — real-time push events |
| `GET/POST /api/v1/*` | Public REST API (contacts, conversations, messages, webhooks, broadcasts) |

---

## Available Scripts

### Backend (`api/`)

| Command | Description |
|---------|-------------|
| `npm run dev` | Start Express with hot-reload (`tsx watch`) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run compiled production server |
| `npm run db:migrate` | Apply Neon database migrations |
| `npm test` | Run all backend tests (Vitest) |
| `npm run typecheck` | TypeScript type-check without emitting |

### Frontend (`ui/`)

| Command | Description |
|---------|-------------|
| `npm run dev` | Start Vite dev server on `:5173` |
| `npm run build` | Type-check + production Vite build |
| `npm run preview` | Preview the production build locally |
| `npm test` | Run all frontend tests (Vitest) |
| `npm run typecheck` | TypeScript type-check without emitting |

---

## Features

- **Shared Inbox** — multi-agent real-time inbox via WebSocket; assign conversations, reply with templates or rich interactive messages
- **Contacts** — full CRM contact list with custom fields, tags, CSV import
- **Sales Pipelines** — Kanban deal board with analytics
- **Broadcasts** — 4-step template campaign wizard with audience segmentation and delivery tracking
- **Automations** — no-code trigger/action automation builder with cron-based execution
- **Flow Builder** — visual conversation flow editor with node graph canvas
- **AI Assistant** — per-account AI config (OpenAI / Anthropic / OpenAI-compatible); auto-reply, draft suggestions, knowledge-base RAG
- **Settings** — WhatsApp phone config, template manager, quick replies, team members, API keys, appearance

---

## Production Deployment

1. Build both apps:
   ```bash
   cd api && npm run build
   cd ../ui && npm run build
   ```
2. Serve `api/dist/server.js` with Node (e.g. PM2):
   ```bash
   cd api && npm start
   ```
3. Serve `ui/dist/` from any static host (Nginx, Caddy, Netlify, etc.) or proxy it through the same Node server.
4. Set `SITE_URL` and `CORS_ALLOWED_ORIGINS` to your production domain.
5. Point your Meta App webhook to `https://your-domain.com/api/whatsapp/webhook`.

---

## MCP Server

The `mcp-server/` directory contains a Model Context Protocol server that exposes CRM read/write tools to AI coding assistants.

```bash
cd mcp-server && npm install && npm run build
```

---

## License

MIT
