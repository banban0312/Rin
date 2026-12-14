# AGENTS.md - Rin Project Guidelines

本仓库是 banban 的个人博客（Rin，Cloudflare Workers + D1 + R2），线上地址 https://zebra.banban0312.workers.dev ，仓库 banban0312/Rin（fork 自 openRin/Rin，upstream 为官方仓库，本地克隆在 E:\program\Rin）。

## 本地开发约定（优先级最高）

### 部署机制
- 推送到 main 分支会自动触发 GitHub Actions：Build 成功后自动 Deploy，几分钟后线上博客更新。没有手动确认环节，推 main = 上线。
- 推送到其他分支不会部署，线上不受影响。
- 提 Pull Request 到 main 只跑 Build 检查，不部署。
- 改了 GitHub Secrets / Variables 后需要手动跑一次 Actions 的 Build 才会生效。

### 分支开发习惯
- 优先在新分支开发，不要直接在 main 上改。main 只用来合并已验证的功能和紧急修复。
- 每次开始做新功能时，先向用户提问：是沿用某一个已有分支继续开发，还是开一个新分支？等用户确认后再动手，不要自作主张。
- 开新分支时命名要有意义，如 mod/ui、feat/md-import、fix/oauth。
- 功能在本地验证通过（bun run test + bun run check + 本地运行）后再合并到 main 推送；合并前先 git pull origin main 避免冲突。
- 改动尽量集中、少动上游核心文件，方便以后 git fetch upstream 合并官方更新。

### 浏览器操作交给 Muse（奶蛙）
- 本地 agent 没有浏览器。遇到需要浏览器里完成的操作，不要自己硬凑，也不要让用户手动点，而是整理成一段清晰的任务说明交给 Muse（奶蛙，用户在 Muse 里对话的个人 agent，它能在用户已登录的 Chrome 里操作）。
- 适合交给 Muse 的浏览器操作包括：
  - GitHub 网页操作：改 Secrets / Variables、触发 Actions、建 OAuth App、改仓库设置
  - Cloudflare 控制台操作：Workers / D1 / R2 设置、查看日志、绑定域名、D1 数据库查询与数据修正
  - 博客后台操作：站点设置、个人资料、发布/修改文章
  - 任何需要登录态的网页配置、核对线上页面实际效果
- 交给 Muse 的任务说明要写清：
  - 目标和背景（为什么做）
  - 具体步骤和要填的值（涉及密钥时只说去哪里复制，不要把密钥写进说明或聊天）
  - 完成标准（怎么算成功）和停止条件（遇到密码、验证码、付款就停下来报告）
  - 哪些东西不要动
- 以下操作属于用户本人，不要交给任何 agent：输入密码、扫码、实名认证、绑定银行卡、付款、点击 OAuth 授权同意。

### 安全约定
- 密钥（API Token、Client Secret、JWT_SECRET、管理员密码）只存在于 GitHub Secrets / Cloudflare，不进代码、不进聊天、不进提交记录。
- 博客数据在云端 D1 数据库（文章、评论、用户），本地仓库只有程序代码。改数据库前先说明影响，逐条执行并验证。
- 管理员账号已合并为一个：密码登录和 GitHub 登录是同一个管理员（昵称 banban，暹罗猫头像），GitHub 登录不再覆盖昵称/头像，不要再新建用户或改 users 表的 openid 绑定。

### 项目现状备忘
- Worker 名 zebra，账号子域 banban0312；R2 桶 rin-images（图片上传）；D1 数据库 rin。
- 已配置：GitHub 一键登录、RSS、关于页（/about）、昵称 banban、每页 10 篇、博客简介「人除生死无大事」。
- 已实现的魔改（勿重复做）：管理员写作入口（导航栏 + 悬浮按钮）、编辑器 .md 拖拽导入、站点顶部背景图（site.banner）、游客评论 Turnstile 防刷（opt-in，需 Cloudflare 侧配置密钥）、PWA（manifest + sw.js + 图标）、文章定时发布（feeds.publish_at + 每分钟 cron 自动转正）。
- 定时发布机制：未来时间存 draft=1 + publish_at，cron 每分钟跑 publishDueFeeds 把到点的翻成 draft=0；重活 crontab（friend/rss/sitemap）用 info.last_crontab_run_at 节流到每 20 分钟一次。
- 待魔改方向：SVG 上传、主题色。

## Build Commands

```bash
# Development (using Rin CLI)
bun dev                    # Start both client and server
bun dev:client            # Client only (Vite + React)
bun dev:server            # Server only (Wrangler dev server on port 11498)
bun dev:cron              # Server with cron triggers enabled

# Building
bun run build             # Build all workspaces (turbo)
bun run check             # TypeScript type check (turbo)

# Database (using Rin CLI)
bun run db:generate       # Generate Drizzle migrations
bun run db:migrate        # Run local database migrations

# Formatting
bun run format:check      # Check formatting
bun run format:write      # Fix formatting

# Deployment (using Rin CLI)
bun run deploy            # Deploy both frontend (Pages) and backend (Workers)
bun run deploy:server     # Deploy backend only
 bun run deploy:client     # Deploy frontend only

# Release (using Rin CLI)
bun run release <version> # Create a new release (patch/minor/major/x.y.z)

# Testing
bun run test              # Run all tests (client + server)
bun run test:client       # Run client tests only
bun run test:server       # Run server tests only
bun run test:coverage     # Run tests with coverage report
```

## Rin CLI

The project uses a unified CLI tool located at `cli/bin/rin.ts`. Command implementations live under `cli/src/{commands,tasks,lib}`.

### CLI Commands
- `bun cli/bin/rin.ts dev [options]` - Start development server
- `bun cli/bin/rin.ts deploy [options]` - Deploy to Cloudflare
- `bun cli/bin/rin.ts db migrate` - Run database migrations
- `bun cli/bin/rin.ts release <version>` - Create a new release

## Architecture Status

This repository is a product monorepo, not a framework monorepo.

- `rin` should learn from `~/projects/rine` on module boundaries and type discipline.
- `rin` should NOT blindly copy `rine`'s `contracts/core/renderer/adapters/apps` layout.
- The current repository still centers around a concrete app: React frontend, Cloudflare Worker backend, shared API package, and local CLI tooling.
- If a change improves directory symmetry but does not improve dependency boundaries, it is usually the wrong refactor.

### Current Reality

- `client/` is the web application, not a reusable package.
- `server/` is the Worker application, not a generic framework core.
- `packages/api/` is the only stable shared package today.
- `packages/ui/` exists in the tree but is not yet a real workspace package; treat it as incomplete work until it has its own `package.json`, tsconfig, exports, and consumers.
- `cli/` is an engineering tool for this repo, not a runtime dependency of the product.

### Refactor Direction

When restructuring, prefer this target shape over a direct clone of `rine`:

```text
rin/
├── apps/
│   ├── web/            # current client app
│   └── worker/         # current server app
├── packages/
│   ├── api/            # shared request/response types and schemas
│   ├── ui/             # real reusable UI primitives and markdown-related UI
│   ├── web-core/       # app shell, providers, routing, layout composition
│   ├── server-core/    # app assembly, middleware, route registration, env typing
│   └── config/         # shared config keys, defaults, parsing, client-safe views
├── tools/
│   └── cli/            # current CLI moved only when boundaries are stable
```

This is a direction, not a mandate to rename everything immediately.

## Refactor Guardrails

All agents must follow these rules for architecture work:

1. Do not start by renaming `client/` to `apps/web` or `server/` to `apps/worker`.
2. Do not create empty framework-style packages just to mirror `rine`.
3. Do not introduce a `renderer` package unless the app actually gains SSR or shared rendering orchestration.
4. Do not split every server utility into `adapters/*` packages unless there are at least two credible implementations or an immediate runtime boundary that justifies it.
5. Do not move code across the repo solely for aesthetics if imports, tests, and ownership get worse.

### Required Refactor Order

For any substantial restructure, agents should work in this order:

1. Stabilize boundaries.
   - Create real workspace packages before migrating code into them.
   - Add missing package manifests, tsconfig files, and explicit exports.
   - Introduce a root TypeScript base config before broad moves.
2. Extract shared logic.
   - Move truly shared UI into `packages/ui`.
   - Move shared config models and parsing into a dedicated shared package.
   - Keep app-specific composition in the app layer.
3. Simplify application entrypoints.
   - Split frontend bootstrap, providers, routes, and layout composition.
   - Split backend app assembly, middleware registration, and runtime entry handling.
4. Rename directories only after the dependency graph is cleaner.

If a proposed refactor skips step 1 and jumps to step 4, it should be treated as suspect.

## Layering Rules

### Frontend

- `client/src/App.tsx` should trend toward composition only: providers, routes, and top-level layout wiring.
- Page initialization, session loading, config hydration, and permission gating should move into dedicated modules when touched.
- Reusable presentational components belong in `packages/ui` only when they are app-agnostic.
- Components that depend on `client` state containers, Wouter routing, or app-specific permissions should remain in the app layer.

### Backend

- `server/src/core` currently acts as app assembly, not framework core. Keep that distinction explicit.
- Route registration, middleware wiring, error mapping, and runtime entrypoints should be separated when refactoring.
- Business services stay close to the app until a stable abstraction clearly exists.
- Shared contracts and config types should move out before shared behavior moves out.

### Shared Packages

- `packages/api` is for shared API contracts, schemas, validators, and transport-facing types.
- Shared packages must not depend on `client/` or `server/` application modules.
- Shared packages should expose explicit entrypoints and avoid deep relative imports from consumers.

## Required Checks Before Structural Changes

Before any non-trivial reorganization, agents must do all of the following:

1. Read this `AGENTS.md`.
2. Inspect the current package/workspace manifests.
3. Search for all imports of the modules being moved.
4. Verify whether the target package already has a real manifest and public entrypoint.
5. Explain why the destination layer is better than the current one.

If those checks are not done, the refactor is not ready.

## Anti-Patterns

Avoid these common mistakes:

- Copying `rine` abstractions into `rin` without a product need.
- Moving files into `packages/` while still importing app internals from them.
- Creating `core` modules that actually contain product-specific assembly.
- Mixing sensitive server-only configuration logic with client-safe config views.
- Leaving half-migrated directories that look shared but are not buildable or imported anywhere.

## Testing

The project has comprehensive test coverage for both client and server:

### Client Tests (Bun + jsdom)
- **Location**: `client/src/**/__tests__/*.test.ts`
- **Runner**: Bun's native test runner (`bun:test`); DOM tests import the shared jsdom setup
- **Commands**:
  ```bash
  bun run test:client          # Run tests once
  bun run test:client:watch    # Watch mode
  bun run test:client:coverage # With coverage report
  ```

### Server Tests (Bun)
- **Location**: `server/src/**/__tests__/*.test.ts`, `server/tests/`
- **Runner**: Bun's native test runner (`bun:test`)
- **Commands**:
  ```bash
  bun run test:server          # Run tests once
  bun run test:server:coverage # With coverage report
  ```

### Test Structure
- All test files import from `bun:test`; do not add another test runner.
- Unit tests for services, utilities, and core functionality
- Integration tests for API endpoints
- Security tests for mock isolation
- Fixtures and mocks in `server/tests/fixtures/`

## Code Style Guidelines

### TypeScript

- **Target**: ESNext with ESNext modules
- **Strict mode**: Enabled
- **Module resolution**: `bundler` mode
- **JSX**: `react-jsx` transform
- Allow importing `.ts` extensions directly
- Skip lib check for faster builds
- Unused locals/parameters: NOT enforced (set to false in server, true in client)

### Imports

```typescript
// External imports first (alphabetical)
import { eq, and } from "drizzle-orm";
import React from 'react';

// Internal imports (alphabetical)
import { Router } from "../core/router";
import { feeds } from "../db/schema";
```

### Naming Conventions

- **Files**: kebab-case (e.g., `feed_card.tsx`, `ai-config.ts`)
- **Components**: PascalCase (e.g., `FeedCard`, `ErrorBoundary`)
- **Functions**: camelCase (e.g., `FeedService`, `createClient`)
- **Types/Interfaces**: PascalCase (e.g., `ServiceLoader`, `Context`)
- **Constants**: UPPER_SNAKE_CASE for true constants
- **Database tables**: snake_case in schema

### React Components

- Use functional components with hooks
- Props interface defined inline or as separate type
- Use `useMemo` for expensive computations
- Use `useTranslation()` hook for i18n
- Error boundaries wrap the app

### Server (Cloudflare Workers)

- Service pattern: Each feature is a service function that takes a `Router`
- Lazy loading for heavy dependencies (WordPress import modules)
- Database via Drizzle ORM with D1
- Caching via custom CacheImpl utility

### Commit Messages

Must follow conventional commits format:
```
feat: add new feature
chore: update dependencies
fix: resolve bug
docs: update documentation
ci: update CI configuration
style: formatting changes
test: add tests
pref: performance improvements
```

Setup the commit hook:
```bash
ln -s ../../cli/templates/git-commit-msg.sh .git/hooks/commit-msg
```

### Error Handling

- Server: Return appropriate HTTP status codes via `set.status`
- Client: Use error boundaries (`GlobalErrorBoundary`)
- TypeScript strict null checks enabled

### Project Structure

```
/home/xeu/projects/rin/
├── client/          # React + Vite frontend
│   ├── src/
│   │   ├── components/   # React components
│   │   ├── page/        # Page components
│   │   ├── api/         # API client
│   │   └── utils/       # Utilities
├── server/          # Cloudflare Workers backend
│   ├── src/
│   │   ├── services/    # API route handlers
│   │   ├── db/         # Database schema
│   │   ├── core/       # Router and types
│   │   └── utils/      # Utilities
├── packages/        # Shared packages
│   └── api/         # @rin/api - Shared API types
├── cli/             # Rin CLI tool
│   └── bin/
│       └── rin.ts   # CLI entry point
├── docs/            # Rspress documentation
├── cli/             # Rin CLI entrypoints, commands, tasks, templates
└── scripts/         # Compatibility wrappers around CLI tasks
```

### Key Technologies

- **Client**: React 18, Vite, TailwindCSS, Wouter (routing), i18next, Vitest
- **Server**: Hono-like router, Drizzle ORM, Cloudflare Workers/D1, bun:test
- **Shared Types**: @rin/api package for type-safe API communication
- **Package Manager**: Bun
- **Build**: Turbo for monorepo orchestration
- **Testing**: Vitest (client), Bun native test runner (server)
