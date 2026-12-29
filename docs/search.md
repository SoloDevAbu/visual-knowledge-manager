# Phase 12 · Local search

The desktop application uses schema 11. Open Search in the sidebar or press Ctrl/Cmd+K outside an editor. Smart collections are available alongside manual collections. Run these checks at the repository root after the standard setup.

```sh
source scripts/cloud-env.sh
npm run validate
npm run rust
node benchmarks/search.mjs
(cd src-tauri && cargo test --release --locked --test search scale -- --ignored --nocapture)
```

The panel check starts Vite on loopback port 5198, injects a test entry into a private Chromium page and uses a child Rust test over standard input. It regenerates the two screenshots with synthetic data. No production IPC or profile is involved. Production screenshots use the built application with synthetic IPC fixtures in tests/search.spec.ts. The separate scale test builds a temporary database. Both ignored test targets are run explicitly above.

![Search results](screenshots/search-production.png)

![Fields and bulk tagging](screenshots/search-production-fields.png)

## Behavior and limits

- Ctrl/Cmd+K opens a modal outside editable controls. Unquoted tokens use prefix matching. Double quotes require an ordered phrase. The main text, workspace and board constrain the entire rule group. Choose all or any for up to twelve conditions. Dates use local day boundaries and file sizes use bytes. Metadata conditions compare the exact stored field name and value. Saved searches and smart collections store live query definitions scoped to a workspace. Manual collection membership stays independent.
- Search uses a separate external-content FTS5 index with Unicode tokenization, two- and three-character prefix indexes and weighted BM25. The bookmark trigram index stays intact. One hit represents an entity. The board filter selects a matching placement, otherwise the first available placement is returned. Files resolve through card references. Breadcrumbs include up to twelve ancestors. Unplaced records have no placement target.
- Queries debounce for 75 ms. AbortSignal drops obsolete responses. Rust checks cancellation before execution and via SQLite's progress handler on a dedicated connection. Search returns 20 rows per page, with counts and pagination capped at 1,000. Refine larger result sets. Catalog pages contain up to 40 of each kind. Recent history retains eight distinct successful opens per workspace. The UI uses plain text and highlighted spans.
- The migration backfills source projections. SQL triggers refresh them in the writer transaction, including the full validated note plain_text. Metadata and tag links reference scoped search rows independently of placement geometry. A record supports 32 tags and 16 typed fields. Batch tagging accepts 100 targets. Tag removal cascades only to mappings. Rebuilding FTS preserves tag links and extracted text.
- A durable queue tracks eligible local file hashes and revisions. One consumer opens a separate verified descriptor, checks the current asset between chunks and commits only a matching outstanding job. Restart resumes pending documents from the beginning of that document. UTF-8 text, Markdown, CSV, JSON and PDF inputs are limited to 16 MiB, 500 PDF pages and 160 KiB of extracted text. Encrypted or malformed PDFs may fail. No OCR, remote lookup or model is involved. Use Retry document indexing to requeue failed parses after addressing access or content problems. A read failure leaves work pending for a later wake. PDF.js loads its existing local worker lazily.
- Long bodies use a bounded excerpt near the first literal match. This avoids scoring every possible snippet in a repetitive document. Unicode tokenization can find matches that the ASCII case-insensitive excerpt lookup misses. The ranked hit still appears.

## Desktop integration

The verified migration runs search::install once after schema 10 in the same transaction as the schema version increment. Backup precedes the backfill. Relationships, mentions, wire indexes and bookmark trigram search stay independent. The existing writer sends a coalesced change notification after successful jobs affecting search records and placement locations. A dedicated bounded reader runs searches, catalogs and target resolution. Maintenance is explicit and occupies the writer during FTS integrity checks and rebuilds. Use Search index inside the panel when diagnosing an index failure.

The main window is the only authorized caller. Native code selects a pending job and issues an opaque capability. Verification and streaming run on a separate bounded blocking lane. A single consumer starts after initialization, wakes on change notifications or explicit retry and revokes its ticket on teardown. Document data never goes through the active preview ticket. The PDF worker uses local assets and system fonts.

The lazy panel waits for the active editor to acknowledge its save. Opening an item resolves its current placement again in a read transaction, preferring the selected placement. The same destination path as the graph centers it without launching the editor. Unplaced files and bookmarks open their libraries. Deleted targets leave the panel open.

No new dependencies. SQLite is public domain, rusqlite and React are MIT, PDF.js is Apache-2.0 and Lucide is ISC with upstream notices. Existing package locks, CI workflows and platform permissions are unchanged.
