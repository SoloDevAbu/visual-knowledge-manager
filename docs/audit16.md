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
