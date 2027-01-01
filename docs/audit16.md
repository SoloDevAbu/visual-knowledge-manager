# Phase 16 rendering and resource audit

## Measurements

Linux headless Chromium with simulated IPC and software rendering. The baseline is the Phase 14 build. The second run isolates the graph changes before final shell integration. Both use the 1310 × 850 dense fixture in `node benchmarks/graph.mjs` with 60 cards, 1,000 connectors, 400 graph nodes and 300 edges. Time pairs are median / p95 in milliseconds.

| Workload                                                   |        Before |         After |
| ---------------------------------------------------------- | ------------: | ------------: |
| Drag, 60 Playwright moves with frame waits                 | 33.36 / 37.44 | 33.61 / 41.30 |
| Worker layout across 21 opens                              |   0.50 / 0.80 |   0.60 / 2.40 |
| Selection through two frame callbacks                      |   21.2 / 31.7 |   25.0 / 34.9 |
| Additional JS heap after 20 reopen/close cycles, forced GC |     599,680 B |     530,080 B |

The measured timing regressions remain open. These single runs include scheduling noise. The connected worker calculation is unchanged. Neither native presentation latency nor 60 FPS is established. The test waits for zero active workers after every close. A smaller JS heap delta cannot establish native memory recovery. WebView process memory also includes rendering surfaces and allocator reserves.

A separate instrumented pass counted Canvas 2D calls on the same fixture. Eighteen stationary card clicks submitted **18,000 → 0** connector strokes. Elapsed click-loop time was 502 → 497 ms including frame waits. After zooming the graph in 17 increments, 18 right-arrow selections submitted **7,218 → 18** arcs. Five opens with no edges started **5 → 0** layout workers. Counts measure avoided drawing work, not frame delivery.

## Changes and permanent checks

- Retain the connector surface and hit paths during selection-only invalidation. Redraw on camera, size, scale, theme, active connection, context restoration or fresh wire data. Gestures bypass reuse. Reverse hit tests no longer clone the path list.
- Skip drawing offscreen graph nodes and segments wholly beyond a common viewport boundary. Keep crossing segments, arrowheads and label margins. Place isolated nodes directly. Connected sets still use a finite worker. Clear callbacks before termination and cancel queued draws on disposal.
- Drop late grammar results before allocating decorations for a replaced or closed editor. Release the partially painted backing surface immediately when an image read fails.
- Run `npx vitest run src/graph src/editor src/preview` for deterministic checks. Tests cover camera and wire invalidation, viewport crossings, teardown, delayed grammar completion and interrupted raster cleanup. Hardware profiling and native memory attribution remain outstanding.

## Desktop and accessibility

[Desktop integration](native-desktop.md) covers native menus, window behavior and file grants. The settings route and tour share shell tokens for foreground, background, accent, selection, borders and focus. The theme switch exits system mode. Quick capture follows the OS independently. Restore defaults resets appearance, canvas defaults and sidebar geometry while retaining the active workspace, board, privacy choices and library sort. Defaults apply to new notes, connectors and boards without recoloring existing objects or changing recorded cameras. Appearance is optional in the existing layout JSON. Rust validates palette and path indexes before writing. There is no migration.

Opening a separate window for every board would multiply live editors and contexts. Keep the single foreground editor, existing tabs and restricted capture window. Navigation uses a mounted portal target and waits for the editor guard. Desktop route code loads on demand. Localhost browser preview prepares the core library and settings routes before reporting ready so they remain usable after disconnecting.

- [Settings before](screenshots/refinement/settings-before.png) and [after](screenshots/refinement/settings-after.png). The [optional tour](screenshots/refinement/tour.png) creates no content. Escape returns focus to its trigger.
- [Minimum window before](screenshots/refinement/compact-before.png) and [after](screenshots/refinement/compact-after.png). Long multilingual titles squeezed the primary action and short windows left the drawing rail behind zoom and connection controls. Reserve action widths and constrain the rail against the real canvas height. Double-scale Playwright checks verify button clipping and toolbar intersections.
- Check modal names, focus order, keyboard shortcuts, contrast and motion with native assistive technologies before sign-off. Browser semantics and simulated package events do not verify installed shell associations or screen-reader announcements.

## Linux release comparison

Isolated Xvfb, network disabled, WebKitGTK, disposable profiles. Local Phase 14 baseline and Phase 16 commit 7579529 before the small-window CSS follow-up. Single runs, with some concurrent validation. CPU is percent of one core. PSS apportions shared pages. RSS can count them repeatedly.

| Observation                         |        Before |         After |
| ----------------------------------- | ------------: | ------------: |
| Launch to nonempty SQLite file      |       1426 ms |       1333 ms |
| Empty shell RSS / PSS MiB           | 261.5 / 171.8 | 261.0 / 168.2 |
| Empty board RSS / PSS MiB           | 284.5 / 191.1 | 289.6 / 196.2 |
| Restored board RSS / PSS MiB        | 277.3 / 185.3 | 277.1 / 185.1 |
| Restored board idle CPU             |         0.33% |         0.20% |
| Graph open / closed PSS MiB         | 207.6 / 207.0 | 205.9 / 205.6 |
| Cold capture Save painted           |      953.0 ms |       94.4 ms |
| Median warm capture across 12 opens |      75.35 ms |      57.55 ms |
| Warm hidden capture RSS / PSS MiB   | 397.9 / 227.0 | 290.5 / 196.8 |
| After retirement RSS / PSS MiB      | 271.4 / 175.6 | 284.5 / 190.7 |

GTK capture uses a related local webview, reducing the warm process count from five to four. Each view retains its own script manager, label and command authorization. Retirement releases the window and cancels stale timers. Sharing a process also retains more memory after retirement. The idle shell's main process accounted for 67.6 MiB PSS, network process 20.8 and web process 79.6. This breakdown cannot isolate application heap or GPU memory. Summed RSS and post-graph PSS still exceed target. The original Phase 14 report had 279.7 / 187.7 MiB idle board, 0.47% CPU, 204.4 MiB post-graph PSS and 704.5 / 45.6 ms cold and warm capture. Warm capture is slower against that historical sample.

Run `benchmarks/linux.py` and `benchmarks/capture.py` separately under Xvfb and D-Bus with the production binary. Use the latter's painted workspace probe for normal restart. The former's window-name probe can match a dying window.

## Workload checks

Chromium 156 software rendering with generated fixtures, simulated IPC unless specified. Measurements from the same Phase 16 build, before compact CSS. Use `node benchmarks/<name>.mjs` to repeat.

- **canvas / drawing**. At 100,000 stored and 2,970–3,672 visible, WebGL2 frame median/p95 changed from 49.9/50.1 to 50/83.3 ms. Canvas 2D changed from 83.3/100 to 66.6/83.3 ms. At 50,000 stored strokes and 1,148 visible elements, drawing submission took 2.3/5.4 ms. Neither establishes hardware frame rates.
- **notes / productivity / navigation**. 120 KiB typing 2.2/4.5 ms and Node serialization 0.429/0.579 ms. First editor open 829 ms, subsequent session opens 43.5/69.8 ms. Across 96 tab cycles, switches took 33.3/38.2 ms, listeners stayed at 881 and workers at zero, with 374,396 additional JS heap bytes after GC. Fifty navigation cycles added 593,220 bytes. Cold editor and palette loading remain noticeable.
- **previews / search**. PDF first display 1324 → 870 ms, raster 305 → 544 ms and preview cycle p95 734 → 992 ms. All 66 grants released, 12 PDF canvases, post-multimedia JS heap 7.68 → 7.71 MB. Concurrent PDF extraction and canvas movement completed with frame p95 19.7 ms in the search fixture.
- **boardExport / documents**. Synthetic PNG and PDF output completed in 1637 and 1215 ms with zero remaining workers, including a cancellation exercise. Conversion of 1,000 documents took 160 ms. Excludes native destination disk latency.

Phase 15 integration uses the existing schema 14 and recovery service. Settings opens Backups, history and trash in a separate modal so appearance switches cannot restyle recovery confirmations. The recovery navigation supports arrow keys and returns focus on dismissal. An Open With request cannot displace the dialog. Native quick capture waits for a decision on an unfinished draft and clears the journal on save or explicit discard.

## Build costs

Before Phase 15 integration the compact-window build used 94,888 bytes for the shell and 7,413 bytes for the engine, a combined 102,301 of 102,400 gzip bytes (Phase 14 local 102,184). Editing uses 12,232 of 12,288. The new desktop routes for appearance and onboarding use 2,725 of 3,072 bytes, and the library view, covers and management panels use 5,393 of 6,144. The browser-only offline preload includes the library and settings before ready. The total frontend grew from 1,202,662 to 1,212,325 gzip bytes. The Linux binary grew from 14,665,000 to 14,718,888 bytes, leaving 18,856 bytes against the existing cap.

The final compact-window release passed the extended capture smoke. Workspace form paint was 1,317 ms on a fresh profile and 412.5 ms on restart, restoring an 850 × 620 window at (78, 46). The follow-up cold capture took 626.2 ms and warm median 36.95 ms. This variability leaves the 300 ms first-use target unresolved. After retirement PSS was 190.5 MiB. These are X11 pixel probes, including scheduling and sampling time. They do not measure Windows or macOS input-to-display latency.

With Phase 15 integrated, the shell and engine total 102,076 bytes gzip. Editing uses 12,246 bytes, settings and tour 3,016, recovery 6,825, drafts 2,207 and capture 5,093. Total frontend size is 1,221,910 bytes gzip. The earlier Linux memory numbers exclude the Phase 15 recovery service.
