# Project guidance

- Inspect the current implementation and relevant docs selectively. Work in the existing isolated checkout. Reuse components, tests and scripts. Avoid whole-repo scans, unrelated refactoring and speculative abstractions.
- Use Tauri 2, strict TypeScript, React, Vite, Tailwind, Zustand, Rust and bundled SQLite/FTS5. Keep React for UI, engines independent of React, IPC in src/native and persistence and privileged operations in Rust. See docs/architecture.md.
- Use relative imports, type-only imports, named exports, Prettier, ESLint, rustfmt and Clippy. Keep lockfiles current. Prefer maintained commercial-compatible dependencies, check licenses and notices, and defer heavy packages until needed.
- Keep user data local. No telemetry, embedded secrets or unsolicited network access. Validate all IPC in Rust. Keep permissions, CSP and file scopes narrow.
- Preserve and extend tests and benchmarks each phase. Target 60 FPS, search within 100 ms, cold/warm starts under 2/1 seconds, idle CPU below 1% and memory below 200 MB. Cull by viewport, page storage, bound caches and IPC, update incrementally, offload slow work, dispose resources and avoid idle polling.
- Use npm ci, npm run desktop and targeted Vitest or Cargo checks during development. Run npm run validate and npm run rust as applicable before completion. See docs/development.md for browser and platform prerequisites. Do not repeat costly builds without a reason, weaken tests, suppress failures or claim unrun checks.
- Keep common CI on Linux. Preserve change detection, cancellation, the aggregate gate and manual installer/performance workflows. No automatic deployment.
- Use a dedicated branch and PR. Describe scope, tradeoffs, dependencies, security, measurements and verification by platform including failures and outstanding checks. Keep docs concise and current.
