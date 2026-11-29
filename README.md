# whatsapp-crm

Split architecture of **wacrm** — self-hostable WhatsApp Business CRM with shared inbox, contacts, sales pipelines, broadcasts, no-code automations/flows, AI reply assistant, and public REST API.

## Architecture

- **`api/`** — Node.js + Express + TypeScript backend (`http://localhost:3000`)
  - Neon Postgres (`pg`) database layer + migrations (`npm run db:migrate`)
  - Custom JWT + session auth (`/api/auth/*`)
  - WebSocket realtime (`/ws/realtime`)
  - Local file storage (`/api/storage/*`)
  - WhatsApp Business Cloud API, webhooks, flows, automations, AI, and `/api/v1` endpoints
- **`ui/`** — React 19 + Vite + TypeScript + Tailwind CSS v4 frontend (`http://localhost:5173`)
  - Route-level code splitting (`React.lazy` + `Suspense`)
  - REST + WebSocket client connecting exclusively to the Express backend
- **`supabase/`** — SQL migrations (`001`–`060`) applied to Neon via `api/src/db/migrate.ts`
- **`mcp-server/`** — Model Context Protocol server

## Quick Start

1. Configure environment variables:
   ```bash
   cp api/.env.example api/.env
   cp ui/.env.example ui/.env
   ```
2. Install dependencies & run database migrations:
   ```bash
   cd api && npm install && npm run db:migrate
   cd ../ui && npm install
   ```
3. Start backend (`:3000`) and frontend (`:5173`):
   ```bash
   # Terminal 1
   cd api && npm run dev

   # Terminal 2
   cd ui && npm run dev
   ```
