# Resume Optimizer

AI-assisted LaTeX resume tailoring workspace. Resume Optimizer lets you manage
multiple templates and prompts, paste a job description, generate a tailored
resume, and get an Overleaf link, all in one UI.

## Overview

Resume Optimizer is built for rapid, repeatable resume customization:
- Manage LaTeX templates and prompt profiles per user
- Generate tailored resume content from a job description
- Store outputs in GitHub and open in Overleaf
- Track runs in a history view
- Securely store API credentials (encrypted)

## Usage

- Paste a job description and click Generate to get an Overleaf link.
- Manage templates, prompts, GitHub, and AI provider profiles in Settings.
- View and reopen past outputs in History.

## Website

- Deploy your own instance on Render, Vercel, or any Docker-capable host.

## Architecture

```mermaid
flowchart LR
    A["Client <br>(Next.js) "] -- REST API --> B["Server Routes<br>(Next.js API)"]
    B -- Reads/Writes --> C[("Database<br>(PostgreSQL - Neon)")]
    B -- Upload .tex --> D[("GitHub Repo")]
    B -- LLM Calls --> E["AI Provider API"]
    D -- Overleaf Snippets --> F["Overleaf"]
```

## Tech Stack

- Frontend: Next.js, React, TypeScript, Tailwind, shadcn/ui
- Backend: Next.js API routes, Drizzle ORM
- Auth: NextAuth (JWT)
- DB: PostgreSQL (Neon)
- Storage: GitHub (tex output), Overleaf link
- AI: OpenAI-compatible providers via the OpenAI SDK

## AI Assistant

Set these env vars:

- `OPENAI_API_KEY` (required if not storing per-user AI profiles)
- `OPENAI_MODEL` (optional, defaults to `gpt-4o-mini`)
- `AI_API_KEY` (optional neutral alias for non-OpenAI default providers)
- `AI_MODEL` (optional neutral alias for non-OpenAI default providers)
- `AI_PROVIDER` (optional, defaults to `openai`)
- `AI_BASE_URL` (optional, for OpenAI-compatible providers)
- `AI_REQUEST_TIMEOUT_MS` (optional, defaults to 240000; keep below your host function limit — Vercel Hobby caps at 300s)
- `AI_MAX_OUTPUT_TOKENS` (optional, defaults to 8192 for non-Kimi resume generation)
- `KIMI_MAX_OUTPUT_TOKENS` (optional, defaults to 65536; Kimi thinking tokens share this budget — keep high)
- `KIMI_REASONING_EFFORT` (optional, defaults to `low` for Kimi K3; use `high` or `max` for quality over speed)
- `AI_PROMPT_CACHE` (optional, defaults to off; set to `true` for Anthropic prompt caching when batching multiple resumes with the same template/prompt within a few minutes)
- `AI_PROMPT_CACHE_TTL` (optional; set to `1h` for a longer cache window when `AI_PROMPT_CACHE=true`. Default is Anthropic's 5-minute TTL)

## Local Setup (Brief)

1) Install dependencies
```bash
npm install
```

2) Configure env vars
```bash
# .env.local
DATABASE_URL=postgres://...
NEXTAUTH_URL=http://localhost:3000
NEXTAUTH_SECRET=your_secret
ENCRYPTION_KEY=base64_32_byte_key
OPENAI_API_KEY=your_openai_key
OPENAI_MODEL=gpt-4o-mini
AI_PROVIDER=openai
AI_REQUEST_TIMEOUT_MS=240000
AI_MAX_OUTPUT_TOKENS=8192
KIMI_REASONING_EFFORT=low
# AI_BASE_URL=https://openrouter.ai/api/v1
```

3) Run the app
```bash
npm run dev
```

## Key User Flows

- Templates: add/edit/delete templates, set default.
- Prompts: add/edit/delete prompt profiles, set default.
- Generation: paste JD, select template/prompt, generate, open Overleaf.
- History: review runs, open GitHub/Overleaf links, view JD.

## Notes

- New accounts seed a default template and prompt from `src/seed/`.
- GitHub/AI provider profiles are per-user and encrypted at rest.
- Built-in provider choices include OpenAI, OpenRouter, Groq, Together AI,
  DeepSeek, xAI, Gemini, Claude, Kimi (Moonshot), and custom OpenAI-compatible APIs.

---

**Last Updated:** January 22, 2026
**Version:** 1.0.0
