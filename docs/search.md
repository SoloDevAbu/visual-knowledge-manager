# Phase 12 · Local search

This branch targets the Phase 9.1 checkout. The normal app still uses schema 9. Run these checks at the repository root after the standard setup.

```sh
source scripts/cloud-env.sh
npm run validate
npm run rust
node benchmarks/search.mjs
(cd src-tauri && cargo test --locked --test search scale -- --ignored --nocapture)
```

The panel check starts Vite on loopback port 5198, injects a test entry into a private Chromium page and uses a child Rust test over standard input. It regenerates the two screenshots with synthetic data. No production IPC or profile is involved. The separate scale test builds a temporary database. Both ignored test targets are run explicitly above.

![Search results](screenshots/search.png)

![Fields and bulk tagging](screenshots/search-fields.png)

## Behavior and limits

- Ctrl/Cmd+K opens a modal outside editable controls. Unquoted tokens use prefix matching. Double quotes require an ordered phrase. The main text, workspace and board constrain the entire rule group. Choose all or any for up to twelve conditions. Dates use local day boundaries and file sizes use bytes. Metadata conditions compare the exact stored field name and value. Saved searches and smart collections store live query definitions scoped to a workspace. Manual collection membership stays independent.
- Search uses a separate external-content FTS5 index with Unicode tokenization, two- and three-character prefix indexes and weighted BM25. The bookmark trigram index stays intact. One hit represents an entity. The board filter selects a matching placement, otherwise the first available placement is returned. Files resolve through card references. Breadcrumbs include up to twelve ancestors. Unplaced records have no placement target.
- Queries debounce for 75 ms. AbortSignal drops obsolete responses. Rust checks cancellation before execution and via SQLite's progress handler on a dedicated connection. Search returns 20 rows per page, with counts and pagination capped at 1,000. Refine larger result sets. Catalog pages contain up to 40 of each kind. Recent history retains eight distinct successful opens per workspace. The UI uses plain text and highlighted spans.
- The migration backfills source projections. SQL triggers refresh them in the writer transaction, including the full validated note plain_text. Metadata and tag links reference scoped search rows independently of placement geometry. A record supports 32 tags and 16 typed fields. Batch tagging accepts 100 targets. Tag removal cascades only to mappings. Rebuilding FTS preserves tag links and extracted text.
- A durable queue tracks eligible local file hashes and revisions. One consumer opens a separate verified descriptor, checks the current asset between chunks and commits only a matching outstanding job. Restart resumes pending documents from the beginning of that document. UTF-8 text, Markdown, CSV, JSON and PDF inputs are limited to 16 MiB, 500 PDF pages and 160 KiB of extracted text. Encrypted or malformed PDFs may fail. No OCR, remote lookup or model is involved. Failed parses are marked until content changes. A read failure leaves work pending for a later wake. PDF.js loads its existing local worker lazily.
- Long bodies use a bounded excerpt near the first literal match. This avoids scoring every possible snippet in a repetitive document. Unicode tokenization can find matches that the ASCII case-insensitive excerpt lookup misses. The ranked hit still appears.

## Integration after Phase 10

1. Update only this branch from merged main. Reconcile shared declarations and determine the next free schema number. Call search::install once inside the existing backed-up writer migration transaction. Advance the shared version there. Exercise fresh, populated, rollback, backup and restart cases, including Phase 10 data. Measure initial backfill and write amplification before release.
2. Register typed commands in src/native and the authorized main-window Rust dispatcher. Preserve request and response limits, sanitized errors and queue bounds. Bind SearchPort.search and catalog to a dedicated read connection, route change through the writer, connect AbortSignal to a per-request AtomicBool and run maintain on explicit diagnostics or rebuild. Never pass SQL or paths across IPC.
3. Connect Queue.next to next_document, resolve Store::file from the native job, and use Document::open and chunk on a separate transfer lane with a reader. Authorize only the active job. Release descriptors on cancellation, completion and shutdown. Bind Queue.finish to finish_document. Start one indexer on startup, wake on relevant commits and stop on shutdown. Coalesce notifications to SearchPort.subscribe to refresh open results without polling.
4. Lazy-load UniversalSearch from shell navigation. Bind navigate to the existing save/leave guard, recheck workspace, record and placement, switch the library route and focus the current placement only after acknowledgement. Open the relevant library for unplaced files and bookmarks. Expose the smart subset of saved views alongside manual collections. Verify failed saves, IME, editor link shortcuts, cross-board selection and canvas focus with the real host.
5. Rerun the checks above, selective CI, bundle budgets and native profiling on Windows x64 and Apple Silicon macOS. Verify live worker cancellation, linked-file changes, PDF font coverage, idle CPU and whole-process memory. Keep the PR in draft until combined validation.

No new dependencies. SQLite is public domain, rusqlite and React are MIT, PDF.js is Apache-2.0 and Lucide is ISC with upstream notices. Existing package locks, CI workflows and platform permissions are unchanged.
