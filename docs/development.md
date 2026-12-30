# Development and testing

Use Node 24 LTS with npm, stable Rust via rustup with clippy and rustfmt, and [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). Check `rustc -vV` for the correct host.

- Windows 10/11 x64 needs MSVC x64 Build Tools with Desktop development with C++, Windows SDK and WebView2 Evergreen. Preinstall WebView2 from the offline installer for disconnected machines. NSIS skips the runtime download.
- Apple Silicon needs native arm64 Node and Rust, current macOS with Safari 16.4+ for Tailwind 4, and Xcode command line tools. Avoid Rosetta.
- At repository root run `npm ci` and `npx playwright install chromium`. Cargo uses src-tauri/Cargo.lock. Use `cargo fetch --locked --manifest-path src-tauri/Cargo.toml` to prefetch. Keep both lockfiles in Git. Check platform-specific npm optional packages after dependency updates.

| Command                                        | Purpose                                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| npm run desktop                                | Native dev window and loopback Vite server on 1420                                                |
| npm run dev                                    | Browser preview without native APIs                                                               |
| npm run format / npm run format:check          | Write or verify Prettier formatting                                                               |
| npm run lint / npm run typecheck               | ESLint and strict TypeScript                                                                      |
| npm test                                       | Vitest + RTL in jsdom with mocked IPC, error and recovery paths                                   |
| npm run build / npm run e2e                    | Build then test local production assets in Chromium, disconnect and exercise controls             |
| npm run validate                               | All frontend checks above except dev and formatting writes, plus bundle and interaction benchmark |
| npm run rust                                   | Rustfmt, strict Clippy, storage, migration, concurrency, IPC, FTS5 and small dataset tests        |
| npm run tauri -- build --no-bundle -- --locked | Optimized native binary with embedded UI                                                          |
| npm run package                                | Native release bundles under src-tauri/target/release/bundle                                      |

## Codex Cloud

In the existing checkout on Debian Linux use `bash scripts/setup.sh`, then `source scripts/cloud-env.sh` per shell. The optional environment install command is `cd /workspace/visual-knowledge-manager && bash scripts/setup.sh`. No worktree or persistent server is needed. Provide Node 24, curl, Git, a writable home and package network access for Debian, rustup, crates.io, npm and Playwright if Chromium is missing. No app secrets are needed. Allow package cache writes outside the sandbox when prompted.

Setup uses apt with available privileges or signed Debian 13 amd64 packages extracted under ~/.cache/vkm on the standard rootless image with GCC and pkg-config. It reuses installed Chromium, Cargo caches and matching npm installations. For a system WebKit install use a graphical session for desktop dev. The rootless image needs WebKit helper paths mounted at runtime. Use the [offline production smoke](performance.md) there, or develop the UI with Vite. Linux is a development host.

## Native verification checklist

On clean Windows and macOS test machines, disconnect with WebView2 already present. Install NSIS or mount the DMG and copy the app into Applications. Check launch from Start or Finder with no dev server, workspace, Local version matching Cargo.toml, navigation by Tab/Enter, theme via header and Settings, window resize and relaunch. Wait for Saving to clear, relaunch and verify the theme. Create a workspace, nested folder and board. Reopen the app and check breadcrumbs, sidebar width and selection. Check workspace.sqlite3 at the app data location, schema version 11 and WAL. Repeat with disposable version 1, 2, 3, 4, 5, 6, 7, 8, 9 and 10 profiles and verify the preserved preferences and backup. See [storage](storage.md) and [benchmark commands](performance.md). Test a non-writable data directory in an isolated profile, expect a sanitized warning, restore access and retry. Uninstall and check the executable is gone. Use disposable machines for unsigned builds, record OS, hardware, commit and results. Do not bypass platform security on production machines.

Browser interaction tests cannot exercise native permissions or IPC. The Windows runner uses WebView2 CDP, or the native UI Automation tree if CDP is unavailable. WKWebView has no equivalent supported Tauri WebDriver on macOS. The macOS job checks a running process and database migration from the renderer. Perform the UI checklist manually there, including M1, and repeat for Windows 10/11 before distribution.

For canvas verification, open two boards, pan and zoom to different positions and toggle the grid on one. Switch rapidly, resize the sidebar, move between standard and high-DPI displays and relaunch offline. Verify views independently. On a populated test profile check Fit, extreme zoom and trackpad pinch anchoring. Check WebGL2 drawing, fallback and memory on real target GPUs. In a browser preview the local development server must be reachable for the first lazy engine import. The native build bundles that chunk for offline use.

Create text and note cards while offline. Check title, body, color, grouping, marquee across a viewport edge and resize handles at 50%, 100% and 200%. Test Space-drag, pinch, Shift resize, Alt/Option bypass, typing with an IME, clipboard isolation and gesture cancellation. Undo a group move, redo and reopen after restart. Confirm placement persistence and empty session history. Repeat with two boards sharing items. The Linux offline smoke verifies bold document JSON, derived text and the rendered title across restart.

Repeat with formatted notes in WebView2 and WKWebView. Compose Japanese and Arabic with a native IME, paste formatted text, change a link and close during typing. Verify the last text after reopening. Confirm note undo stays local while editing and one board undo reverses the saved session. With a competing instance, verify a stale save retains a recoverable draft and Save as copy keeps both versions.

For advanced notes, check checkbox toggling during selection, Tab and Shift+Tab inside tasks and tables, drag selection and column resizing, code indentation, clipboard permissions and offline grammar loading. Test Markdown switch and undo with nested tasks and a merged table. Follow a reference after renaming the target on another board. Close with pending source changes, restart and check the formatted note and lightweight preview.

### Local file verification

Use disposable local originals in two workspaces. With the desktop offline, pick multiple files, drop from Explorer or Finder at two zoom and DPI settings, cancel a large import and verify navigation and note autosave during transfer. Check the first card centers under the pointer, board organization still works and duplicate cards survive undo, redo and restart. Verify the unique managed byte total, missing link after moving an original, changed-content confirmation, relink, conversion and reveal. Confirm a denied or symlinked file fails safely. Try oversized or malformed images and expect generic cards. Keep originals unchanged. Playwright dispatches simulated ticket events. It cannot verify OS drag delivery, native dialogs or shell reveal.

### Preview verification

Use disposable linked and managed files offline. Check the [format matrix](previews.md), rotation and EXIF, high-DPI pointer zoom, Space versus Space-drag, relink and rename. Seek across multiple 512 KiB ranges. Change assets during playback and while a PDF opens. Check for silence after closing, revocation, a missing original, PDF text selection, a locked PDF, bad input and an unsupported codec. Try keyboard, fullscreen and focus restoration on both target systems. Record OS, webview, container, codec, duration and actual seek results separately.

The full desktop workflow probes a standalone WKWebView on macOS. On Windows it exercises a generated WAV through the app on the disposable runner. CDP also reports WebView2 hints. When only UI Automation is available, the test relaunches with a synthetic linked asset in the clean profile and checks duration and clock advancement after seeking. Playwright simulates asset delivery and tests actual Chromium decoders separately. MIME hints alone do not establish playback.

For bookmark checks on Windows and macOS, import an HTTP(S) link by pasting and by dragging from the browser. Native file drag handling can consume some browser drags before the webview receives a URI. Verify that an ordinary note paste stays text, a board paste offers a bookmark, and a file drop still opens the file workflow. Test settings, explicit external opening and system clipboard permissions on each target. Use disposable URLs. Automated tests use generated metadata, images and simulated browser IPC.
