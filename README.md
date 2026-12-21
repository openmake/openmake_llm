<h1 align="center">OpenMake</h1>

<p align="center">
  <strong>Open-source AI workspace and agent runtime for local, open-weight, and OpenAI-compatible models.</strong>
</p>

<p align="center">
  OpenMake orchestrates specialized models, agents, MCP tools, research, and sandboxed execution<br/>
  through a single self-hosted workspace.
</p>

<p align="center">
  <a href="https://chat.openmake.cc"><b>Live Demo</b></a> ·
  <a href="https://openmake.cc/en/docs/"><b>Documentation</b></a> ·
  <a href="https://openmake.cc/en/roadmap/"><b>Roadmap</b></a> ·
  <a href="https://openmake.cc/en/blog/"><b>Engineering Log</b></a>
</p>

<p align="center">
  Local-first · Self-hosted · Multi-model · Agents · MCP · BYOK
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/openmake/openmake_llm?color=blue" alt="License: Apache-2.0" /></a>
  <a href="https://github.com/openmake/openmake_llm/releases"><img src="https://img.shields.io/github/v/release/openmake/openmake_llm?color=green" alt="Latest release" /></a>
  <a href="https://github.com/openmake/openmake_llm/actions/workflows/ci.yml"><img src="https://github.com/openmake/openmake_llm/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/openmake/openmake_llm"><img src="https://img.shields.io/github/stars/openmake/openmake_llm?style=flat" alt="GitHub stars" /></a>
</p>

<p align="center">
  <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.de.md">Deutsch</a>
</p>

<p align="center">
  <img src="assets/demo-orchestration.gif" alt="One request in OpenMake: the Planner splits it into a web search, a reasoning task, and image generation, then the chat model answers with sources and the generated cover image" width="860" />
</p>

<p align="center">
  <sub>One request, several models: the Planner runs a web search, a reasoning task, and image generation; the chat model then checks the sources and answers with citations and the generated image. Recorded from the running app (sped up).</sub>
</p>

---

## Quick Start

```bash
curl -fsSL https://raw.githubusercontent.com/openmake/openmake_llm/main/install.sh | bash
```

On a fresh machine the installer sets up the prerequisites and the full stack (details below). With `bash -s -- --minimal` it installs only the app: it checks your toolchain (Node.js 26, Docker, PM2), writes a `.env` with fresh secrets, starts PostgreSQL and Redis, builds OpenMake, launches it under PM2, and runs a health check.

Then open the URL it prints, sign in as the administrator, and connect a model — a local vLLM or Ollama server, or any OpenAI-compatible endpoint.

The server runs on Linux and macOS, and under WSL2 on Windows. OpenMake Companion runs directly on Windows as a local execution client. Manual setup, flags, updates, and reverse-proxy notes are in the **[self-hosting guide](https://openmake.cc/en/docs/)**.

The one-liner hands off to the installer for your OS — `install_linux.sh` on Linux/WSL2, `install_mac.sh` on macOS. On a fresh machine it asks its questions once, then sets up the prerequisites (macOS: Xcode Command Line Tools, Homebrew, Colima (Docker) · Linux: distro packages, Docker Engine) and the full stack through `scripts/env/omk.sh`: LiteLLM gateway, SearXNG, sandbox images, internal HTTPS, backups, and auto-start after reboot. For a non-interactive install, pass the model backend too: `--yes --dgx-host <host> --vllm-api-key <key>` or `--yes --llm-provider <name> --llm-model <id> --llm-api-key <key>`.

---

## Why OpenMake?

Most self-hosted AI interfaces help you **talk to a model**. OpenMake is designed to **coordinate models, tools, and agents so they can do the work** — on infrastructure you control, with every step inspectable.

| Project | Primary role |
|---|---|
| Ollama / vLLM | Run models |
| Open WebUI | Use models through a self-hosted interface |
| Dify | Build AI apps and workflows |
| OpenHands | Agents for software development |
| **OpenMake** | **Orchestrate models, agents, and tools for general AI work** |

These projects sit at different layers, and they are not mutually exclusive: OpenMake serves local models through vLLM and can use an Ollama server as its model endpoint.

---

## How It Works

```mermaid
flowchart TB
    R["Your request"] --> O["OpenMake<br/>plan · route · approve"]
    O --> M["Models<br/>text · vision · image · speech · embedding"]
    O --> A["Agents<br/>tasks · sub-agents · research"]
    O --> T["Tools<br/>MCP · browser · files · code sandbox"]
    M --> X["Answer · code · report · artifact"]
    A --> X
    T --> X
```

A simple question goes straight to your chat model. A request that needs more — an image, a transcript, a web search, a multi-step task — is split into tasks that run on the models and tools you assigned, and your chat model writes the final answer around the results.

**You choose the models. OpenMake coordinates how they work together.**

---

## What You Can Do

- **Research a topic** across several search sources and get a cited report you can export to PDF or DOCX.
- **Chat with a local model** while a separate vision model reads the images you attach.
- **Ask for an image, a voice reading, or a transcript** — each request goes to the model assigned to that capability.
- **Hand an agent a goal** — it plans, browses, edits files, runs code in a Docker sandbox, and stops for approval before risky steps.
- **Connect external services through MCP** or install Claude Code–style plugins and skills.
- **Run agent work on a folder on your own machine** through OpenMake Code (macOS), OpenMake Companion (Windows), or the OpenMake Code CLI.

| Domain | What it covers |
|---|---|
| **Models** | vLLM + LiteLLM gateway, Ollama or any OpenAI-compatible endpoint, BYOK providers, ChatGPT subscription login |
| **Orchestration** | Planner, model roles, per-capability models, parallel capability tasks |
| **Agents** | Multi-turn tasks, sub-agents, approvals, schedules, templates, local execution |
| **Research & Tools** | Deep research, up to 23 built-in tools, MCP catalog, skills, extensions |
| **Output** | Streaming answers, artifacts, HTML/PDF/DOCX reports, files, generated media |

The task-by-task guide lives in the **[user manual](https://openmake.cc/en/manual/)**.

<p align="center">
  <img src="assets/demo-tour.gif" alt="Tour of the OpenMake app: chat, multimodal tasks, agent tasks, settings, languages" width="760" />
</p>

---

## Models & Routing

**OpenMake does not require one model to do everything.**

```
OpenMake
 ├── LiteLLM gateway (OpenAI-compatible)
 │    ├── vLLM ─────────── your local / open-weight models
 │    └── BYOK providers (when enabled in `LLM_GATEWAY_PROVIDERS`)
 │         OpenRouter · NVIDIA NIM · Ollama Cloud
 │         Open AI Service Hub · B.AI · Gemini API · OrcaRouter
 ├── Direct ────────────── ChatGPT subscription login
 └── Specialized models, assigned per capability
      ├── Text & code
      ├── Vision & OCR
      ├── Image generation & editing
      ├── Speech-to-text · text-to-speech · video
      └── Embedding
```

- **Model roles** — pick a model for `agent`, `judge`, `research`, `spawn`, `review`, `summary`, and `planner`. Users choose their own; administrators set defaults and can share server keys with daily and monthly token budgets.
- **Model per capability** — assign the model that handles vision, image generation, speech, video, and code. Capabilities without an assignment are reported as unavailable instead of silently falling back.
- **Bring your own keys** — provider keys are stored AES-256-GCM encrypted and sent through the gateway per request. Rate limits, insufficient credit, and restricted models are reported as such, not as a generic upstream error.
- **Context-fit safety net** — prompts (images included) are measured against the model's context window; oversized input is trimmed before the call, and an impossible request returns `413` with an audit record.
- **Local model discovery** — models behind the gateway are discovered at boot, so swapping a model on the inference host does not require a code change.
- **Compare mode** — send one prompt to two models and read the answers side by side.

---

## Agent Runtime

An agent task pursues a goal across many tool-calling turns. Agents can:

- keep task state across turns, with a checkpoint at the end of each turn
- use tools under an approval policy — Manual, Auto, or Skip
- work with attached files and produce deliverables such as Excel and PDF files
- execute shell and Python code in an isolated Docker workspace
- browse the web from a separate browser container with an egress allowlist
- split independent work across parallel sub-agents
- report *not achieved* through a goal judge instead of a false "done"

**Available now**

- ✓ Persisted tasks with pause, resume, cancel, and recovery after a server restart
- ✓ An **Approvals** inbox for agent steps, skills, extensions, and MCP servers
- ✓ Tasks can wait for approval and resume after a decision
- ✓ Templates, scheduled runs, and shareable task results
- ✓ Local execution through OpenMake Code (macOS), OpenMake Companion (Windows), or the OpenMake Code CLI, with path scoping, command confirmation, and Git worktree isolation
- ✓ Sub-turn durability through a persistent tool-call journal. Resumed turns reuse completed results and can request confirmation before retrying a call with an unknown outcome.
- ✓ Plan steps can name prerequisite steps and a completion criterion, and the goal judge checks the result against those criteria. The task itself still runs one turn at a time.

**Runtime settings**

The agent task queue is enabled by default in production and disabled in development and test. Set `AGENT_TASK_QUEUE_ENABLED` explicitly to override the default. The app defaults both the task sandbox and local executor to off. After successfully building the runtime images, a full `omk` install sets `TASK_SANDBOX_ENABLED=true` if unset and respects an explicit `false`.

| Setting | Enables | Prerequisite |
|---|---|---|
| `TASK_SANDBOX_ENABLED=true` | Persistent Docker workspace per task | Build `infra/mcp-runtime`, then `infra/task-runtime` |
| `LOCAL_EXECUTOR_ENABLED=true` | Tool calls on a user's own machine | OpenMake Code, OpenMake Companion, or the CLI with a `bridge`-scoped API key |
| `AGENT_TASK_QUEUE_ENABLED=true` | Global and per-user concurrency limits | — |

```bash
# macOS uses Colima; on Linux/WSL use `docker build` without `--context colima-openmake`.
docker --context colima-openmake build -t openmake-mcp-runtime:latest infra/mcp-runtime
docker --context colima-openmake build -t openmake-task-runtime:latest infra/task-runtime
```

**Planned**

- ○ **Execution graph** — per-node permissions and retry policies, and declarative conditional branches. We will consider them once demand is confirmed.
- ○ **Declarative policy engine** — server-enforced permission levels beyond today's approval gate.
- ○ **Scoped memory** — working, episodic, and semantic memory with source and expiry.

---

## Research, Tools & Artifacts

**Deep Research** — breaks a question into sub-topics, searches them in parallel, reads the sources, summarizes in chunks, and writes a cited report. Wikipedia, Google News, and DuckDuckGo work without keys; SearXNG, Google Custom Search, Naver, and Kakao add coverage once configured.

**Built-in tools** — 16 base tools, plus 2 skill tools and 5 MCP tools when both standard add-ons are enabled, for a total of 23. They cover web search and fact-checking, page extraction and crawling, image analysis and OCR, planning, code and security review, skill loading, and Git imports. Which tools are available depends on permissions and the current turn.

**MCP** — install servers from the catalog or register your own. Each stdio server can run in its own Docker container with dropped capabilities, a non-root user, and an optional read-only filesystem; remote servers sign in with OAuth.

**Skills & extensions** — install plugins, skills, custom agents, and MCP servers from Git, a zip, or a marketplace. Claude Code conventions — tool names, `$ARGUMENTS`, `commands/`, `agents/`, bundled scripts — are adapted on install, and anything that needs review lands in the Approvals inbox.

**Artifacts** — answers can render into sandboxed live previews; report requests become HTML artifacts exportable to PDF and DOCX, and a separate-origin viewer serves shared artifacts.

**Integrations** — an OpenAI-compatible API (`/api/v1/chat/completions`) with scoped API keys, a Discord gateway bot, and [OpenMake Bench](https://bench.openmake.cc) for comparing models before assigning them.

---

## Architecture

```mermaid
flowchart TB
    subgraph clients["Clients"]
        WEB["Web app · Next.js"]
        NATIVE["OpenMake Code (macOS)<br/>OpenMake Companion (Windows)<br/>OpenMake Code CLI"]
        APIC["OpenAI-compatible API · Discord bot"]
    end
    clients -->|"REST · WebSocket"| API["API server · Express 5 + TypeScript"]
    API --> PIPE["Message pipeline<br/>auth · policy · prompt & tool assembly"]
    PIPE --> PLAN["Planner"]
    PLAN --> CAP["Capability tasks"]
    PIPE --> AGT["Agent runtime<br/>tasks · approvals · checkpoints"]
    PIPE --> TOOLS["Tools · MCP"]
    CAP --> LLM["LLMClient<br/>context-fit safety net"]
    AGT --> LLM
    TOOLS --> LLM
    LLM --> GW["LiteLLM gateway"]
    GW --> VLLM["vLLM · local models"]
    GW --> EXT["BYOK providers"]
    API --- PG[("PostgreSQL")]
    API --- RD[("Redis")]
    AGT --- SB["Docker sandboxes<br/>task · MCP · artifact"]
    TOOLS --- SB
```

- **One execution path** — local and external models share the same streaming dispatch and tool loop. Discussion and Deep Research are separate modes, intercepted before dispatch.
- **Planner → capabilities → synthesis** — a `simple` plan adds no extra model call. A `multi` plan is checked up front (assignments, key status, quotas), its tasks run in parallel as soon as the tasks they depend on finish, and only successful media is attached to the answer.
- **Model resolution** — every model-calling subsystem resolves its model through a role or capability: user setting → administrator default → built-in default.
- **Resilient streaming** — if a browser tab goes to the background or a socket drops, generation keeps running and the client re-attaches to the same answer.
- **Single-host design** — the application runs under PM2; PostgreSQL, Redis, and every sandbox run in Docker.

| Layer | Technologies |
|---|---|
| Backend | Node.js 26, Express 5, TypeScript (strict), Zod, Winston |
| Frontend | Next.js 16, React 19, Zustand, Tailwind CSS 4, `next-intl` (ko · en · ja · zh · de) |
| Data | PostgreSQL through raw parameterized SQL (no ORM), Redis |
| LLM | vLLM, LiteLLM gateway, `openai` SDK |
| Agents & tools | Model Context Protocol client v2, Docker-isolated sandboxes |
| Native clients | OpenMake Code for macOS uses SwiftUI with the Rust `omk-ffi` crate in `apps/openmake-code` through UniFFI. Development of the Rust workspace has moved to [openmake/openmake_code](https://github.com/openmake/openmake_code); `apps/openmake-code` is a frozen copy kept only to rebuild the macOS app 0.7.2. The Node CLI and Electron-based OpenMake Companion for Windows use `packages/local-bridge-core`. The SwiftUI iOS client is in progress. |

### Design principles

**Calling a model is easy. Operating AI reliably is not.** The hard parts are keeping state, enforcing permissions, executing safely, recovering from failure, and proving what happened. OpenMake is built around those:

- **State** — tasks, steps, and checkpoints are persisted, so work survives a restart.
- **Permissions** — RBAC, scoped API keys, approval policies, and credential-file guards on agent tools.
- **Isolation** — agent code, MCP servers, and artifacts run in Docker with capability, memory, and network limits.
- **Recovery** — clear failure reasons, retries for transient errors, and resumable tasks.
- **Auditability** — an audit log wired to alerts, plus step-level task history.
- **Few extra calls before the answer** — the model picks tools inside the same turn instead of a separate classifier; the pre-answer calls that remain (the Planner and LLM agent routing) are measured and kept under review.

---

## Deployment

A reference deployment is a single application host plus an inference host:

```
Application host                                   Inference host (GPU)
┌──────────────────────────────────────────┐       ┌──────────────────────┐
│ PM2: API · web                           │       │ vLLM                 │
│ Docker: PostgreSQL · Redis · sandboxes   │ ────► │ chat · embedding ·   │
│ LiteLLM gateway (OpenAI-compatible)      │       │ image models         │
└──────────────────────────────────────────┘       └──────────────────────┘
```

Everything can also run on one machine, or the model endpoint can be a hosted provider.

Day-to-day operation goes through `openmake_llm.sh`:

```bash
./openmake_llm.sh start     # PostgreSQL → Redis → app, then stream logs
./openmake_llm.sh status    # ports, containers, and PM2 state
./openmake_llm.sh update    # git pull (fast-forward only) → build → migrate → restart
./openmake_llm.sh deploy    # build → migrate → restart (with OMK_LITELLM_CONFIG in .env, also syncs the DGX model name)
./openmake_llm.sh stop
```

The installer writes a working `.env`. The essentials:

| Variable | Purpose |
|---|---|
| `LLM_BASE_URL` · `LLM_API_KEY` · `LLM_DEFAULT_MODEL` | OpenAI-compatible model endpoint |
| `LLM_GATEWAY_PROVIDERS` | BYOK providers routed through the gateway |
| `DATABASE_URL` · `REDIS_URL` | Data stores |
| `JWT_SECRET` · `API_KEY_PEPPER` · `TOKEN_ENCRYPTION_KEY` | Secrets (generated on first boot if missing) |

`.env.example` is the full reference, and many operational settings can be changed at runtime in **Admin → System settings**. Database migrations apply automatically on boot. For a public address, pass `--minimal --public-url https://chat.example.com` to the installer or run `omk env install online --public-url https://chat.example.com`. With the full installer, pass `--host chat.example.com` and configure HTTPS for that public host. See the Caddy configuration under `scripts/caddy/`.

**Upgrading an existing install** — installation-specific addresses no longer have built-in defaults. Check these before `update`/`deploy`:

- `VAPID_SUBJECT` (`mailto:` or `https:` contact) — empty means web push stays off even with VAPID keys set.
- `SSO_BENCH_REDIRECT_URI` together with `NEXT_PUBLIC_BENCH_URL` — both are needed for the bench link and its sign-in hand-off.
- `NEXT_PUBLIC_HOMEPAGE_URL` — empty hides the homepage link. `NEXT_PUBLIC_*` values are read at web build time.
- iOS: set the `OPENMAKE_SERVER_URL` build setting (Info.plist `OpenMakeServerURL`); empty falls back to localhost. See `apps/ios/README.md`.
- Caddy: create the host's `Caddyfile.d/<site>.caddy` for any host-specific site before deploying the updated `scripts/caddy/Caddyfile`.

---

## Development

Use Node.js 26.

```bash
git clone https://github.com/openmake/openmake_llm.git
cd openmake_llm
npm install
npm run build:packages
[ -f .env ] || cp .env.example .env

# Start PostgreSQL and Redis before running the app.
```

Configure `DATABASE_URL` and `REDIS_URL` in `.env` for your running PostgreSQL and Redis instances, and set the model endpoint variables from the deployment section. In a newly copied `.env`, replace the example values of `JWT_SECRET`, `API_KEY_PEPPER`, and `TOKEN_ENCRYPTION_KEY` with distinct secrets. Generate each one separately with `openssl rand -hex 32`.

```bash
npm run dev                 # API + web
npm test                    # build packages, then run infrastructure, local bridge core, and API Jest tests
npm run lint                # ESLint
```

Playwright requires a running test API backed by a dedicated database. Copy the example below, set `E2E_BASE_URL` to the test API, and set `TEST_DATABASE_URL` to the dedicated PostgreSQL database for the fixtures. The database name must end in `_test`. See Appendix B of the [add-on platform runbook](docs/architecture/addon-platform-runbook.md#부록-b-로컬-e2e-대상-api-띄우기) (Korean) to start the isolated API.

```bash
[ -f tests/e2e/.env.e2e ] || cp tests/e2e/.env.e2e.example tests/e2e/.env.e2e
```

After the test API is running and the configuration is set, install the browsers and run the tests.

```bash
npx playwright install chromium webkit
npm run test:e2e
```

```
apps/
├── api/             Express 5 API — chat pipeline, orchestrator, agents, MCP, data
├── web/             Next.js web app
├── cli/             OpenMake Code — local bridge CLI
├── desktop-native/  OpenMake Code — SwiftUI menu-bar app (macOS)
├── desktop-windows/ OpenMake Companion — Electron (Windows)
├── openmake-code/   Rust workspace, including the macOS UniFFI crate omk-ffi (frozen copy — developed at https://github.com/openmake/openmake_code)
├── ios/             SwiftUI iOS client (in progress)
└── discord-bot/     Discord gateway bot
packages/            shared types, API contracts, config, API client, local-bridge core, and add-on contracts (plugin-contracts)
db/                  baseline schema and migrations
infra/               Docker images and compose files for sandboxes and data stores
scripts/             environment setup, CI, release, and maintenance scripts
```

---

## Roadmap

| Current — shipped | Next | Later |
|---|---|---|
| Multi-model gateway with role and capability routing | Execution graph: per-node permissions & retries, conditional branches (on confirmed demand) | Scoped memory |
| Durable task runtime: checkpoints, pause/resume, restart recovery, sub-turn durability, approval waits | Declarative policy engine | Organizations, projects, and multi-tenancy |
| Add-on contracts & manifests, tools, MCP gateway, approvals, Docker sandboxes | Reusable workflows & knowledge spaces | SSO (OIDC, SAML), budgets, deployment approvals |
| Deep research, artifacts, local execution bridge, independent Knowledge Worker | Multi-segment task review & verification harness | Air-gapped installs, HA, Kubernetes |

The direction is set; the schedule is not a promise — if a capability is not in a [release](https://github.com/openmake/openmake_llm/releases), treat it as a plan. Details: **[openmake.cc/roadmap](https://openmake.cc/en/roadmap/)**.

---

## Engineering Log

OpenMake is built in the open. We publish implementation notes, failures, trade-offs, and production lessons as we go:

- [Six months serving vLLM on a DGX Spark](https://openmake.cc/en/blog/six-months-vllm-dgx-spark/)
- [We built isolation, and in production it did nothing](https://openmake.cc/en/blog/mcp-sandbox-docker/)
- [All four times, the tests were green](https://openmake.cc/en/blog/green-tests-four-gaps/)
- [Connecting the plan to the execution, in three increments](https://openmake.cc/en/blog/execution-graph-increments/)
- [Swapping the inference backend in a day, then paying for it](https://openmake.cc/en/blog/ollama-to-vllm-migration/)
- [There was nothing you could do after it failed](https://openmake.cc/en/blog/recovery-paths-and-audit-trail/)
- [Uploading beyond the proxy limit without bypassing the proxy](https://openmake.cc/en/blog/chunked-agent-task-uploads/)

Each week is also summarized in the [weekly development log](https://openmake.cc/en/blog/) — latest: [W42](https://openmake.cc/en/blog/weekly-log-2026-w42/).

---

## Contributing

Contributions are welcome — bug reports, fixes, documentation, and new skills or MCP integrations.

- Open a branch and send a pull request against `main` using [Conventional Commits](https://www.conventionalcommits.org/) (`feat`, `fix`, `refactor`, `docs`, `test`, `chore`).
- Follow the conventions: TypeScript strict mode, Zod validation, raw parameterized SQL (no ORM), and externalized configuration — no hardcoded model names, magic numbers, or inline prompts.
- Before opening a PR: `npm run lint` and `npm test` pass; schema changes include a migration; new environment variables are documented in `.env.example`; UI changes include a screenshot.

**CI Gate** runs on pushes to `main` and `dev` and on pull requests targeting either branch. It checks contracts and installers, audits dependencies, and runs unit and database tests, builds, file size checks, lint, i18n checks, and runtime evaluations.

**Community & contact** — questions and self-hosting help: support@openmake.cc. If OpenMake is useful to you, a star helps other developers find it.

## License

Released under the [Apache License 2.0](LICENSE).
