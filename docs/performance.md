# Performance

## Phase 0 samples

One development-host observation per row, Debian 13 x86_64 cloud VM (4 CPU quota, 32 GiB limit), Node 24, Rust stable, WebKitGTK 2.52.6 under Xvfb, software rendering, Chromium 156 headless. These are smoke measurements, not Windows or macOS results.

| Measurement                                       | Observation                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------- |
| Production web assets                             | 234,732 bytes raw, 73,765 bytes individually gzipped in total                   |
| Browser navigation to observed status             | 220 ms including automation overhead                                            |
| Browser theme change through two animation frames | 33.35 ms median of 20, includes frame waits                                     |
| Linux launch through first nonempty SQLite file   | 1,415 ms including namespace creation, fresh profile with uncontrolled OS cache |
| Linux idle process tree                           | 0.20% of one core over 15 s, 301.5 MiB summed RSS                               |
| Stripped Linux executable                         | 10,181,360 bytes                                                                |

A repeat after formatting measured 1,378 ms to the database signal, 0.80% idle CPU, 302.1 MiB summed RSS and 190.1 MiB proportional set size (PSS). PSS allocates shared pages proportionally.

The RSS result exceeds the 200 MB goal and double counts shared pages. Investigate on both targets with OS-specific tools before drawing conclusions. The DB signal proves a native call started and wrote data, not time to first usable paint. Cold and warm target hardware timings remain unmeasured.

## Reproduce and extend

Run `npm run build && npm run bench`. A deterministic 100 KiB gzip ceiling catches accidental heavy imports. Review measured deltas before changing the budget. Browser and native timings are informational on shared runners.

For the Codex image after setup, source scripts/cloud-env.sh, build the optimized binary without bundling, then run `xvfb-run -a dbus-run-session -- python3 benchmarks/linux.py`. Requires bubblewrap with user namespaces, ImageMagick, Tesseract English, xdotool, Python psutil and an isolated X server. The test uses a disposable data directory, disables network in the child namespace, verifies the rendered workspace and settings using OCR and reports the process tree including WebKit. It may need execution outside the restricted command sandbox to create the mount namespace.

Measure on fixed Windows x64 and M1 machines at fixed resolution and power settings. Record OS, hardware, webview, commit, profile, dataset and run count. Use WPR/WPA and Instruments for process-tree memory, CPU, frame times and launch to first interactive paint. Collect fresh-boot and repeated warm launches separately, idle for a minute after settling and report median and p95 across runs. Use the installed release build. Targets are cold under 2 s, warm under 1 s, idle below 1% CPU and 200 MB memory.

Every phase adds representative fixtures and keeps prior regressions runnable. Vary stored and visible counts independently, e.g. 10k and 100k board elements with 100, 1k and 10k visible. Track frame pacing at 60 FPS (16.7 ms budget), allocations, texture pressure and cleanup after navigation. Seed 100k+ stored items and 50k+ edges, benchmark limited neighborhoods independently and measure query to first page for typical searches within 100 ms. Never eagerly load the full library. Lazy-load heavy modules, cap caches, batch IPC, apply incremental changes, use background workers, scope React subscriptions, clean up resources and avoid idle polling.

## Phase 1 storage

Run from the repository root on a configured development machine with Cargo. All workloads use disposable directories. The normal Rust suite exercises 200 items, 100 placements and 200 edges, checks indexed seeks for all ten cursor queries and tests conflicts. The manual Performance samples workflow also runs the following release workload.

```sh
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --test scalability scale -- --ignored --exact --nocapture
```

Debian 13 x64 cloud host, 4 CPU quota, 32 GiB limit. Each run uses sequential synthetic IDs, 256-byte bodies, 10,000 placements on one board and 50,000 directed relationships. Timings include Rust data access and validation. Inserts include generation and commit in batches of 100. Each latency sample set has 100 operations. DB sizes after closing connections include indexes and exclude transient WAL. Initial size was 135,168 bytes.

|   Items | Init / reopen ms | Items/s | Placements/s | Edges/s |   DB bytes | Test RSS KiB |
| ------: | ---------------: | ------: | -----------: | ------: | ---------: | -----------: |
|   1,000 |     11.83 / 1.72 |  52,223 |       28,198 |  22,771 | 27,029,504 |        5,268 |
|  10,000 |      5.81 / 0.50 |  99,074 |      116,058 |  71,464 | 31,272,960 |        5,468 |
| 100,000 |      7.00 / 0.72 |  87,466 |      104,227 |  84,152 | 77,000,704 |        5,536 |

| Operation, median / p95 in µs |          1k |         10k |        100k |
| ----------------------------- | ----------: | ----------: | ----------: |
| Metadata, 50 rows             |    72 / 259 |    72 / 147 |    74 / 153 |
| Detail                        |   2.8 / 5.7 |  4.6 / 10.3 |   4.9 / 6.8 |
| Single update                 | 319 / 1,415 | 489 / 2,459 | 283 / 1,336 |
| Outgoing                      |    67 / 139 |     14 / 19 |      9 / 10 |
| Incoming                      |    65 / 132 |     14 / 17 |      9 / 17 |
| Placement page                |   110 / 192 | 110 / 1,269 |   110 / 229 |
| Concurrent read               |       2 / 8 |       2 / 5 |      2 / 32 |
| Concurrent write              | 457 / 1,925 |   326 / 851 |   343 / 888 |

The fixed edge count reduces fan-out as item count increases. Concurrent tests start a reader and writer together on a hot item. Reader and writer loops can finish at different times. These samples exclude IPC, UI and rendering. Test process RSS excludes WebKit. Validate realistic ID distributions, body sizes and sustained load on target hardware as features land.

### Shell comparison

The offline production smoke now checks a committed theme, terminates the process, relaunches the same profile and verifies the rendered dark workspace. On the same cloud environment the two successful Phase 1 runs produced the following samples. The second followed a fix to read-only connection handling.

| Sample         | Launch to nonempty DB |   CPU | Summed RSS |       PSS |
| -------------- | --------------------: | ----: | ---------: | --------: |
| Phase 0 repeat |              1,378 ms | 0.80% |  302.1 MiB | 190.1 MiB |
| Phase 1        |              2,341 ms | 0.60% |  248.2 MiB | 158.9 MiB |
| Phase 1 repeat |              1,594 ms | 0.93% |  248.4 MiB | 159.1 MiB |

An earlier build measured 1,775 ms, 1.13% CPU, 245.3 MiB RSS and 156.1 MiB PSS before OCR failed to read the dark theme. Some samples exceeded the CPU or startup goals. Version 2 publishes only a migrated database, so the file signal also includes that work. It remains a launch proxy.

Summed RSS was about 54 MiB lower than Phase 0 and PSS about 31 MiB lower. Summed RSS still exceeds the target. WebKit web and network processes contributed 74.4 and 21.6 MiB PSS, versus 62.8 MiB in the main process. Readers are unopened at idle, each open page cache targets 1 MiB, and no dataset or polling loop is retained by React. The observations do not establish a causal memory improvement. Profile the webview and host separately before tuning caches.

The Linux binary was 10,609,744 bytes. Vite assets were 236,859 bytes raw and 74,731 gzip (+966 compressed bytes over Phase 0). Headless Chromium observed browser status after 204–302 ms and median two-frame toggles at 33.3 ms. The 100 KiB compressed budget is unchanged. None of these measurements establishes desktop performance on Windows or macOS.

## Phase 2 navigation

Run the following after building the frontend. The manual Performance samples workflow includes both. Rust uses a temporary database with 100 workspaces, 1,000 projects and folders including a 48-level path, 10,000 boards and 10,000 memberships in one collection. CI uses smaller fixtures and plan checks without timing gates.

```sh
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --test scalability hierarchy -- --ignored --exact --nocapture
node benchmarks/navigation.mjs
```

Debian x64 cloud VM, 100 iterations each. Storage times include validation and the requested metadata or committed preferences. Each list returns 18 rows. The collection measurement uses an ordered workspace index and indexed membership probes. A sparse collection can require more probes.

| Operation                            | Median µs | p95 µs |
| ------------------------------------ | --------: | -----: |
| Branches                             |      40.3 |   69.4 |
| Deep breadcrumb trail                |     118.1 |  182.4 |
| Collection page                      |      67.3 |  151.7 |
| Manual order                         |      28.7 |  198.9 |
| Name                                 |      27.7 |   50.0 |
| Created                              |      35.1 |   71.2 |
| Modified                             |      35.2 |   64.2 |
| Name prefix                          |      30.6 |   57.3 |
| Switch workspace and read trail      |     170.8 |  478.5 |
| Select then close board, two commits |     343.1 |  604.6 |

The production web bundle measured 278,847 bytes raw and 87,613 bytes gzip (+12,882 over Phase 1, within the same 102,400-byte cap). Chromium 156 observed status after 177 ms and theme changes after 33.15 ms median including two frame waits.

A separate Chromium benchmark used synthetic IPC pages for a virtual 10,000-board workspace, six warmups and 50 switch/open/close cycles. From click through DOM update and another frame, median/p95 latencies were 33.4/39.4 ms switching, 33.0/33.9 ms opening and 33.5/36.8 ms closing. Post-GC JS heap went from 4,147,176 to 4,437,600 bytes. This short run measures rendering and scheduling, excludes real SQLite latency and cannot rule out slow leaks.

The Linux release binary was 10,782,288 bytes. The offline Xvfb test observed a nonempty fresh database at 1,574 ms and 0.60% of one core over 15 seconds idle. The process tree measured 252.4 MiB summed RSS and 163.0 MiB PSS (+4.0 and +3.9 MiB versus the Phase 1 repeat). Main, network and web processes contributed 63.7, 21.6 and 77.6 MiB PSS. An earlier run with an automatically focused input reached 1.60% CPU. Removing initial autofocus avoids an idle blinking caret. Summed RSS exceeds the 200 MB target. These samples cannot establish cold/warm launch or Windows and macOS performance.

## Phase 3 canvas

Run `npm run build`, then `node benchmarks/canvas.mjs` and `node benchmarks/navigation.mjs`. For native storage run `cargo test --release --locked --manifest-path src-tauri/Cargo.toml --test canvas spatial -- --ignored --exact --nocapture`. These are part of the existing manual Performance samples workflow. Regular validation checks correctness, cleanup, culling and sizes without timing gates.

### Renderer choice

A disposable Vite 8.4.4 comparison used PixiJS 8.24.0 (MIT) WebGLRenderer, Container and white tinted Sprite instances versus the direct renderer. Chromium 156 with SwiftShader panned 3,000 8×8 rectangles on an 856×599 surface, 12 warmup frames then 60 samples. This isolates the draw path from the grid, UI and database.

| Approach                    |   JS gzip | Post-GC JS heap after draw | Frame median / p95 ms | CPU median / p95 ms |
| --------------------------- | --------: | -------------------------: | --------------------: | ------------------: |
| PixiJS WebGL2               | 105,754 B |                5,752,832 B |           16.7 / 16.8 |           0.2 / 0.7 |
| Direct instancing prototype |   2,136 B |                1,173,888 B |           33.2 / 66.6 |           0.1 / 0.2 |
| Direct indexed batch        |   2,258 B |                1,184,932 B |           16.7 / 16.7 |           0.1 / 0.3 |

JS totals include the comparison harness and all generated chunks. Heap excludes native GPU allocations. Pixi supports both target webviews and offers useful sprite, text and asset management for later phases. Direct WebGL2 met this geometry-only need with less code shipped, matching the isolated frame median after switching from instancing. Canvas 2D shares the same retained model. No packages added to the app.

### SQLite spatial queries

Linux x64 release, grid at 64-unit intervals, indexed query plus projection, no IPC. Samples include keyset traversal and 100 moving first pages for each size. The 100,000-visible workload fetched only the first 12,000. All other windows fetched every hit.

|  Stored | Small visible / median / p95 µs | Medium visible / median / p95 µs | Dense visible / median / p95 µs |
| ------: | ------------------------------: | -------------------------------: | ------------------------------: |
|   1,000 |                9 / 71.5 / 112.8 |               63 / 161.9 / 239.4 |           1,000 / 159.2 / 297.3 |
|  10,000 |                9 / 75.7 / 119.3 |              441 / 444.9 / 693.9 |          10,000 / 101.4 / 130.4 |
| 100,000 |                 9 / 50.8 / 84.7 |              441 / 496.2 / 888.8 |         100,000 / 126.7 / 335.5 |

### Whole application

Software-rendered headless Chromium 156, Linux x64, 1100×720, DPR 1. Synthetic IPC pages around 10¹¹ world units. Each run pans, reverses direction and zooms for 12 warmups and 120 measured animation intervals. CPU cost covers JS culling, packing and draw submission. Frame intervals include browser scheduling and presentation work. Missed counts estimate lost 60 Hz refresh slots from those intervals. These are **not** hardware frame rates.

| Backend            |  Stored |     Visible | Peak retained | Frame median / p95 ms | CPU median / p95 ms | Missed |
| ------------------ | ------: | ----------: | ------------: | --------------------: | ------------------: | -----: |
| WebGL2 SwiftShader |   1,000 |       70–88 |           180 |             50 / 66.7 |           0.4 / 1.1 |    231 |
| WebGL2 SwiftShader |  10,000 |     425–532 |         1,102 |             50 / 66.7 |           0.4 / 0.6 |    209 |
| WebGL2 SwiftShader | 100,000 |       63–88 |           180 |             50 / 50.1 |           0.3 / 0.6 |    197 |
| WebGL2 SwiftShader | 100,000 | 2,970–3,672 |         7,623 |             50 / 66.6 |           0.9 / 1.1 |    213 |
| Forced Canvas 2D   | 100,000 | 2,970–3,672 |         7,623 |            66.7 / 100 |           1.0 / 1.4 |    416 |

Full software rendering missed the 16.7 ms target despite low submission costs. In the dense WebGL2 case post-GC JS heap was 4.33 MB initially, 5.50 MB after ten reopens and 4.52 MB after closing. All five samples stopped drawing at rest and released their canvas nodes. These short runs cannot exclude slower leaks. The existing 50-cycle navigation fixture measured 33.3 / 50 / 33.3 ms median switch, board open and close respectively. Opening now waits for the first canvas frame.

### Phase 2 comparison

Same Linux x64 release smoke method with a fresh offline profile. One sample per state, with 15 seconds of idle observation. RSS sums processes and double-counts shared pages. PSS apportions them. The idle board was empty and did not allocate a WebGL surface.

| Measurement               | Phase 2 shell | Phase 3 shell | Phase 3 idle board |
| ------------------------- | ------------: | ------------: | -----------------: |
| RSS, MiB                  |         252.4 |         252.5 |              254.0 |
| PSS, MiB                  |         163.0 |         163.1 |              163.6 |
| CPU, % of a core          |          0.60 |          0.07 |               0.40 |
| Launch to nonempty DB, ms |         1,574 |         1,445 |                  — |

Summed RSS exceeds the 200 MB target. CPU and startup vary on shared machines, and the database proxy excludes time to first paint. The Linux binary measured 10,860,688 bytes. Production assets totaled 298,263 bytes, 94,837 gzip (+7,224 from 87,613). The shell accounts for 89,842 gzip and the lazy canvas 4,995. The original 100 KiB gate still covers **all** assets. An additional 8 KiB limit on the engine chunk allows about 3 KiB of headroom while catching larger renderer additions. Measure hardware frame pacing and memory separately on WebView2 and WKWebView.

## Phase 4 editing

Run `npm run build && npm run bench`, then `node benchmarks/canvas.mjs` and `node benchmarks/editing.mjs`. From src-tauri run `cargo test --locked --release --test canvas spatial -- --ignored --exact --nocapture`. The manual performance workflow runs these alongside older suites. No shared-runner timing threshold.

Production assets measured 328,402 raw bytes and 107,600 gzip (+12,763 vs Phase 3). The shell rose from 89,842 to 90,133 gzip. Shell plus engine still has the 100 KiB gate and engine chunks together cost 6,765 of 8,192 bytes. Editing JS and CSS are 10,702 bytes gzip. A separate 12 KiB gate allows about 1.5 KiB growth for the toolbar, gestures, history and text layer. Both modules are requested only on board open. The benchmark fails if loaded at startup. Unknown assets count toward the shell.

### Interaction measurements

Linux x64, headless Chromium 156, 1100 × 720, software rendering, synthetic IPC. Measure 60 animation intervals after eight drag warmups and 30 nudge/undo pairs per case. Input is dispatched pointer movement through the next preview animation callback, excluding physical display latency. Ack measures JS through the fixture response, excluding real storage. Times show median / p95 in ms. Missed estimates 60 Hz refresh slots. Heap is post-GC JS MB before interaction, after cycles and after leaving the board.

|  Stored | Visible | Renderer             |     Frame |       Input |       Ack | Missed |            Heap MB |
| ------: | ------: | -------------------- | --------: | ----------: | --------: | -----: | -----------------: |
|   1,000 |      20 | Canvas 2D            | 50 / 66.7 | 48.4 / 62.9 | 0.7 / 1.2 |    118 | 3.35 / 3.95 / 4.10 |
|  10,000 |      24 | Canvas 2D            | 50 / 66.8 | 50.4 / 59.3 | 0.7 / 1.1 |    119 | 3.32 / 3.96 / 4.10 |
| 100,000 |      35 | SwiftShader          | 50 / 66.7 | 47.5 / 75.2 | 0.8 / 1.0 |    116 | 3.47 / 4.09 / 4.24 |
| 100,000 |   3,312 | SwiftShader, 9% zoom | 50 / 50.1 | 43.9 / 55.7 | 0.7 / 1.3 |     99 | 4.83 / 5.44 / 4.24 |

No static batch rebuilds or commits during steady drag, no idle base frames and no canvas nodes after exit. History survives board switches. Short samples cannot rule out leaks. The dense sample uses silhouette detail. Real hardware, long sessions and dense readable text still need measurement.

The Phase 3 pan/zoom benchmark with 2,970–3,672 visible and 7,623 retained measured 49.9 / 66.6 ms on SwiftShader vs 50 / 66.6 previously. JS submission remained 0.9 / 1.1 ms. Estimated misses were 201 vs 213 over 120 intervals. Forced Canvas 2D slowed from 66.7 / 100 to 83.3 / 133.3 ms. Shared cloud load varied. Neither backend met the 16.7 ms target here. Profile composition, text masking and fallback cost on devices before drawing hardware conclusions.

### Native storage and idle resources

Linux release SQLite timings in µs, median / p95. Each dataset includes 100 alternating moves and reversals with exact index checks. These measure actual single-placement transactions outside the IPC and UI layers. Dense queries page up to 100 hits at a time, stopping at 12,000 retained.

|  Stored | Nine-hit query |    Dense page | Move or reverse |
| ------: | -------------: | ------------: | --------------: |
|   1,000 |    56.8 / 80.4 | 123.7 / 163.7 |   280.8 / 432.0 |
|  10,000 |    58.3 / 75.4 | 142.7 / 190.2 |   185.1 / 515.5 |
| 100,000 |   64.7 / 108.6 | 167.0 / 317.7 |   266.9 / 966.7 |

Phase 3 at 100,000 measured 50.8 / 84.7 µs for nine hits and 126.7 / 335.5 µs for dense pages. Phase 4 projects additional fields and joins items for cards. The native scale fixture uses existing legacy placements.

A Linux offline WebKitGTK software run with a single card initially allocated WebGL and reached 338.7 MiB summed RSS / 244.5 MiB PSS. Starting card-only scenes with Canvas 2D reduced that to 263.9 / 172.1 MiB with 0.27% idle CPU. Promotion to WebGL is one-way after 32 visible cards, an initial heuristic for device testing. The same run measured 252.5 / 162.8 MiB and 0.20% in the shell. Phase 3 measured 252.5 / 163.1 MiB and 0.07% for the shell and 254.0 / 163.6 MiB and 0.40% on an empty board. RSS remains above target. These process-tree measures include shared pages in RSS and apportion them in PSS.

## Phase 4.1 audit

Repeat the Phase 4 commands above plus `node benchmarks/navigation.mjs`, `node --expose-gc benchmarks/history.mjs` and `node benchmarks/canvas.mjs --trace`. Run each workload separately. Use `AUDIT_DIST` to point the canvas and editing harnesses at a saved production build. The manual workflow runs the stress cases. CI checks invariants and gzip budgets without wall-clock gates.

### Rendering and input

Same cloud Linux x64 host, Chromium 156.0.8078.79, 1100 × 720, DPR 1, synthetic pages at 10¹¹, SwiftShader or forced Canvas 2D. Baseline is merge ce39fad. Both builds used the same stored counts, pitch, viewport and warmup. Times are median / p95 ms. Misses estimate skipped 60 Hz slots. Software timings moved substantially between runs even before code changes. Earlier Phase 4 medians for dense WebGL, fallback and drag were 49.9, 83.3 and 50 ms.

| Pan + zoom, 120 intervals |     Visible |  Frame before → after | JS incl. submission before → after | Missed before → after |
| ------------------------- | ----------: | --------------------: | ---------------------------------: | --------------------: |
| GL 1k                     |       70–88 |   33.4/50 → 33.4/66.6 |                  0.3/0.4 → 0.2/0.5 |             156 → 157 |
| GL 10k                    |     425–532 | 33.4/66.7 → 33.3/50.1 |                  0.4/0.6 → 0.3/0.7 |             158 → 147 |
| GL 100k                   |       63–88 |   33.4/50 → 33.4/50.1 |                  0.3/0.5 → 0.2/0.4 |             162 → 151 |
| GL 100k dense             | 2,970–3,672 | 33.4/50.1 → 33.4/50.1 |                  0.8/1.2 → 0.5/0.8 |             161 → 156 |
| 2D 100k dense             | 2,970–3,672 | 66.6/66.7 → 66.6/66.7 |                  0.9/1.2 → 0.6/0.8 |             311 → 307 |

Dense scenes peaked at 7,623 retained. Sorting once per changed window and avoiding repeated fill-style assignments reduced submission work. An instanced strip trial cost 50.1/66.7 ms dense with 295 misses. Keep indexed quads. For the 54-card view, cumulative vertex and index allocations fell from 1,104,000 to 5,888 bytes. Repeated promotion near the cutoff would risk context churn. Keep the 32-card one-way heuristic pending device data. At 35 visible cards the final drag measured 49.9/50.1 ms on GL and 33.4/50.1 forced 2D, but the stationary layer stays fixed during drag. That comparison cannot determine a general crossover.

The Phase 3 → 4 fallback regression did not recur here. The legacy case retains the same rectangle path and has no labels. The separate 40-pan Chrome trace measured dispatch to animation callback at 8.9/25.8 → 8.1/26.2 ms GL and 9.8/55.6 → 12.9/57 ms 2D. JS including submission was 0.7/1.1 → 0.3/0.5 and 1/1.4 → 0.6/1.1 respectively. Median compositor DrawAndSwap event durations were 0.235 → 0.210 and 0.216 → 0.232 ms. 2D raster-task p95 increased from 0.125 to 0.215 ms. Trace events can overlap and exclude time waiting on other processes. They cannot be summed into physical presentation latency. The 16.7 ms frame goal remains unmet.

| Drag, 60 intervals  | Visible | Frame before → after | Input to callback before → after | Missed before → after |
| ------------------- | ------: | -------------------: | -------------------------------: | --------------------: |
| 2D 1k               |      20 |  50/50.1 → 49.9/50.1 |            45.6/56.9 → 41.8/51.6 |              105 → 95 |
| 2D 10k              |      24 |  49.9/50 → 33.4/50.1 |              41.8/49.3 → 41.6/49 |               93 → 88 |
| GL 100k             |      35 |  50/50.1 → 49.9/50.1 |              44.2/53 → 41.9/49.6 |              100 → 92 |
| GL 100k zoomed out  |   3,312 |  33.4/50.1 → 33.4/50 |            39.1/53.7 → 38.6/46.2 |               84 → 77 |
| GL 1k grouped notes |      54 |  66.6/66.7 → 50/66.7 |            58.9/66.6 → 54.1/64.4 |             155 → 138 |
| 2D 1k grouped notes |      54 |    50/66.7 → 50/66.7 |              55.8/66.5 → 56/61.6 |             141 → 139 |

Group runs used identical extended instrumentation on both builds. They move all 1,000 notes at 65% zoom, then run 30 nudge/undo pairs and 120 ungroup/regroup operations. In GL, drag measurement calls fell from 10,872 to 18. Total edit requests halved from 3,620 to 1,810. Browser main-thread task time fell from 2.67 to 1.45 s and synthetic nudge/undo acknowledgement from 5/19.2 to 2/5.1 ms. Post-GC heap after cycles fell from 8.16 to 6.40 MB. Guides and oversized groups still require full feedback clears. For the forced 35-card case, drag clears fell from 34.9 to 11.8 million logical pixels. Instrumentation adds some overhead to the original single-card scenarios.

### Storage and memory

Release SQLite, 100k stored, µs median / p95. Nine hits cost 64/92 → 64.5/93.7, 441 hits (paged) 571.7/798.7 → 582.5/1140.2, dense pages 158.5/182.5 → 173.7/282.7 and single movement 166.7/318.9 → 171.7/280.9. Query tails worsened on this sample. The query path is unchanged. Repeat on stable storage before attributing the difference. New 1,000-member transactions across ten chunks took 10.18/12.70 ms for motion and 4.07/5.04 ms for color changes (30 each, including input construction, excluding IPC).

Node 24, six successive boards × 110 moves of 1,000 cards. Both versions retained 16 large commands per board under the existing limits. Heap growth after GC including objects and revision maps was 27.27 → 13.22 MB after board four and 27.32 → 13.06 MB after board six. After invalidation 0.01 → 0.13 MB remained. Highest sampled pre-GC growth fell from 153.34 to 80.37 MB. A detached 300-card clipboard averaged about 0.17 MB. These are heap samples and exclude native memory. History processing with a no-op submit fell from 1.758/8.159 to 0.406/2.291 ms. Marquee validation rose from 0.012 to 0.043 ms median. After medians were 0.189 ms for an 800-card layer shift, 0.072 for resize, 0.020 for snap, 0.248 for align, 0.268 for distribute and 1.742 for a 300-card clipboard round trip. Resize p95 rose from 0.191 to 0.773 ms. These isolate algorithms with in-memory data.

No idle frame changes or mounted canvases after closing. Dense GL post-GC JS heap measured 4.61 MB initially, 5.70 after ten reopens and 4.63 after closing. Fifty navigation cycles measured 33.3/50/33.4 ms median switch/open/close vs 33.3/50/33.3. This covers short-term stability only. Continue extended GPU and detached-node profiling on target devices.

Production assets rose 107,600 → 108,600 gzip bytes. Shell 90,132, engine 6,958 and editing 11,510 remain within unchanged gates. No dependency changes.

Linux WebKitGTK production binary, network namespace offline, 15 seconds idle per state. The shell measured 252.1 → 252.5 MiB summed RSS, 162.8 → 163.2 MiB PSS and 0.13 → 0.20% of one core. A new empty-board sample measured 273.6 / 182.6 MiB and 0.07% before restart. With one persisted card after restart, RSS measured 263.8 → 263.7 MiB and PSS 169.6 → 171.8 MiB. CPU rose from below tick resolution to 0.20%. RSS double-counts shared pages and remains over 200 MB. PSS apportions shared pages. The states span different process lifetimes and cannot isolate the cost of one card. Launch to nonempty DB measured 1,331 → 1,166 ms, excluding time to first paint. Binary size rose from 10,962,896 to 10,971,536 bytes. No Windows or macOS hardware inference.

## Phase 5 rich notes

Build once with `npm run build`. Run `npm run bench`, `node benchmarks/notes.mjs`, `node benchmarks/canvas.mjs` and `node benchmarks/editing.mjs` sequentially. For native storage run `cargo test --locked --release --manifest-path src-tauri/Cargo.toml --test canvas note_latency -- --ignored --exact --nocapture`. These stress samples are manual. Ordinary validation checks lazy loading, budgets and deterministic editor behavior.

Gzip bytes per production asset, summed by category. The 96 KiB rich budget covers the editor, schema, sanitization, controls and CSS with about 11 KiB headroom. The existing 100 KiB combined shell and engine, 8 KiB engine and 12 KiB editing limits still apply. No editor network or initialization cost on startup or inactive board open.

| Category       | Phase 4.1 | Phase 5 |
| -------------- | --------: | ------: |
| Shell          |    90,132 |  90,307 |
| Canvas         |     6,958 |   7,258 |
| Canvas editing |    11,510 |  12,042 |
| Rich editor    |         — |  87,318 |
| Total          |   108,600 | 196,925 |

Linux x64, Chromium 156.0.8078.79, 1100 × 720, one long ASCII paragraph per sample. Milliseconds p50/p95. Typing captures 80 synthetic insertions including the observer microtask. Formatting toggles bold 20 times. Node times 100 serializations. Rust times 50 validated SQLite transactions and detail reads in release mode, excluding IPC. These processing times exclude physical input and display latency.

| Text bytes |  Typing | Formatting |   Serialize | SQLite write | SQLite read |
| ---------: | ------: | ---------: | ----------: | -----------: | ----------: |
|      1,024 | 0.5/1.0 |    0.3/1.0 | 0.011/0.024 |  0.257/0.376 | 0.009/0.015 |
|     16,384 | 0.6/1.4 |    0.3/0.5 | 0.022/0.041 |  0.439/1.247 | 0.038/0.055 |
|    122,880 | 2.3/5.3 |    0.4/0.7 | 0.108/0.216 |  0.718/3.480 | 0.213/0.258 |

Playwright observed the first lazy editor after 817 ms including double-click, load and locator wait. Saved appeared 780–831 ms after typing including debounce, preview acknowledgement and locator wait. Across 36 alternating reopens, open took 37.8/57.3 ms and close 11.4/24.5 ms. DOM editor count returned to zero each time. Post-GC JS heap at 0/12/24/36 cycles was 6.23/6.21/6.30/6.34 MB. This short test cannot rule out slow leaks. Browser preview uses volatile storage.

### Inactive previews

Software pan and zoom at 55% with 48–70 visible projections of 320 characters each, 120 intervals. Virtual storage serves intersecting rows only. No editor assets loaded. All samples became idle and released their canvases after ten reopens.

|  Stored | Backend     |  Frame ms | JS including submission ms | Missed 60 Hz slots |
| ------: | ----------- | --------: | -------------------------: | -----------------: |
|   1,000 | SwiftShader |   50/66.7 |                    1.1/1.9 |                230 |
|  10,000 | SwiftShader |   50/50.1 |                    1.1/1.6 |                195 |
| 100,000 | SwiftShader | 49.9/50.1 |                    1.2/1.9 |                186 |
| 100,000 | Forced 2D   | 66.6/66.7 |                    1.2/1.6 |                323 |

The Linux offline WebKitGTK smoke measured 1,254 ms to a nonempty database (previously 1,166 ms, excludes paint). The shell measured 252.9 MiB summed RSS, 163.5 MiB PSS and 0.20% of a core. The empty board measured 274.0/182.9 MiB and 0.20%. With a saved bold note after restart, RSS rose 263.7 → 264.5 MiB, PSS 171.8 → 172.6 MiB and idle CPU fell 0.20 → 0.07% across 15 seconds. RSS double-counts shared pages and remains over target. PSS apportions them. These single samples cannot establish small differences or predict hardware performance on target platforms.

### Paired regression check

An initial shared-host pass overlapping other jobs measured 49.9/66.7 ms for dense WebGL and 133.4/233.3 ms for grouped WebGL drag. Rebuilt Phase 4.1 merge 201e6a5 against the same installed toolchain, then ran each pair sequentially without concurrent builds. Set AUDIT_DIST to the absolute baseline dist directory for the first run. Use `node benchmarks/canvas.mjs --dense` and `AUDIT_ONLY=1 node benchmarks/editing.mjs`. Same datasets as Phase 4.1.

| Software frame ms p50/p95        | Phase 4.1 rerun |   Phase 5 |
| -------------------------------- | --------------: | --------: |
| Dense WebGL, 2,970–3,672 visible |         33.4/50 | 33.5/50.1 |
| Dense forced 2D                  |       66.6/66.8 | 66.6/83.3 |
| WebGL group of 1,000             |       66.6/66.7 | 50.1/66.8 |
| Forced 2D group of 1,000         |       66.6/83.3 | 50.1/66.8 |

Dense 2D p95 worsened even with similar submission time (0.7/1 → 0.7/0.9 ms). Group drag measured 18 text widths on each build. WebGL group input to callback measured 59/66.7 → 57.3/67.9 ms. Shared software rendering remains variable and misses 16.7 ms. Verify on physical WebView2 and WKWebView hardware before drawing speed conclusions.

## Phase 6 advanced notes

Repeat the Phase 5 build, shell benchmark and `node benchmarks/notes.mjs` on Linux. The existing manual workflow runs the notes benchmark. Same Chromium version, viewport, ASCII fixtures and units as Phase 5. Median/p95 in milliseconds from the final local run.

| Text bytes |  Typing | Formatting | Node save serialization |
| ---------: | ------: | ---------: | ----------------------: |
|      1,024 | 0.5/1.2 |    0.6/1.1 |             0.045/0.086 |
|     16,384 | 0.6/1.2 |    0.4/0.6 |             0.098/0.153 |
|    122,880 | 2.3/5.0 |    0.6/0.8 |             0.154/1.272 |

At 120 KiB, Phase 5 p95 was 5.3/0.7/0.216 ms respectively. The first Phase 6 pass measured 5.8/1.0/0.508. Both show higher formatting and serialization costs, with substantial shared-host variation. Typing remained below the 16 ms processing target in both. Serialization includes reference checks and runs at save time. A 400-cell Markdown table with 25,000 code characters took 2.204/11.474 ms to parse and 0.497/2.067 ms to serialize over 30 Node samples. This excludes DOM layout and highlighting. These timings do not measure physical input-to-display latency.

First editor observed after 851 ms including interaction and locator wait (Phase 5 817). Save feedback took 786–793 ms including debounce. Over 36 reopens, open took 46.4/71.8 ms (previously 37.8/57.3), close 13.6/21.5 ms. Editor count returned to zero. Post-GC JS heap at 0/12/24/36 cycles measured 6.47/6.45/6.55/6.59 MB. Longer device sessions still need profiling.

Linux WebKitGTK offline smoke on the implementation build before final Markdown and table styling refinements measured 1,395 ms to nonempty DB, up from 1,254 ms. After relaunch with a saved task, summed RSS was 264.2 MiB (previously 264.5), PSS 170.8 MiB (172.6), sampled idle CPU 0.00% of one core over 15 seconds (0.07%). RSS remains above target. This sample excludes an active editor.

| Gzip bytes             | Phase 5 | Phase 6 | Gate                |
| ---------------------- | ------: | ------: | ------------------- |
| Shell                  |  90,307 |  90,586 | 100 KiB with engine |
| Engine                 |   7,258 |   7,297 | 8 KiB               |
| Editing                |  12,042 |  12,091 | 12 KiB              |
| Rich note              |  87,318 |  97,690 | 96 KiB              |
| Markdown               |       — |  47,327 | 50 KiB              |
| Table commands and CSS |       — |  11,587 | 13 KiB              |
| Syntax and 11 grammars |       — |  30,492 | 32 KiB              |
| Total                  | 196,925 | 297,070 |                     |

The initial shell grew 279 bytes. Startup requests none of the editor modules. The base editor includes the extended schema, typing rules and menus. Separate limits allow 1–4 KiB headroom over the measured parser and serializer, table plugins and syntax dependencies. All grammars count against the gate even though each loads separately. CI checks chunk counts, compression and initial requests. Further features should split out of the rich note chunk.

## Phase 7 · local assets

Use the existing manual performance workflow or run the following after a production build with Playwright Chromium installed.

```sh
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --test files file_scale -- --ignored --exact --nocapture
node benchmarks/canvas.mjs --files
```

Linux release sample on a shared host, generated fixtures in a temporary profile. Times include verified publication and registration. Duplicate checks read existing bytes as well. These figures depend on filesystem caching and host load.

| Workload                                   | Elapsed | Test process RSS after |
| ------------------------------------------ | ------: | ---------------------: |
| Sparse 64 MiB source                       |  309 ms |                5.2 MiB |
| Same content again                         |  296 ms |                      — |
| Two concurrent repeats                     |  273 ms |                5.7 MiB |
| Cancel at first progress and clean up      | 0.37 ms |                      — |
| 100 small files including fixture writes   |  185 ms |                5.8 MiB |
| 1,000 small files including fixture writes |  2.35 s |                6.6 MiB |

RSS started at 5.0 MiB and reached 8.9 MiB after the metadata fixtures. Concurrent library reads during transfer took 0.122 ms p95. This measures database responsiveness, excluding UI and IPC. For 48-row pages, name/date/size p95 came to 0.388/0.193/0.185 ms at 10,000 records and 0.467/0.299/0.284 ms at 100,000. An earlier run of 1,000 files took 2.07 s.

Chromium 156 SwiftShader WebGL2, 1100 × 720, 55% zoom, 100,000 virtual file cards, 48–70 visible and 130 peak retained. Over 120 pan and zoom intervals the median/p95 was 50/66.7 ms, including 287 missed frame slots. Processing took 1.6/2.4 ms. Under competing build load intervals reached 133.3/183.4 ms. Software rendering misses 60 FPS. Post-GC JS heap went from 3.53 MB to 4.74 MB after ten reopens and 4.71 MB on exit. Idle frame and canvas disposal checks passed. This excludes physical presentation, actual disk reads and native GPU memory.

Linux WebKitGTK offline sample before final UI refinements, Phase 6 → 7, launch to nonempty DB 1,395 → 1,392 ms, idle board summed RSS 264.2 → 263.6 MiB, PSS 170.8 → 168.7 MiB and idle CPU 0.00 → 0.07% of one core. RSS remains above target. The board idle sample precedes importing. No Windows or macOS hardware inference.

Production gzip totals grew 297,070 → 305,374 bytes. Shell 91,658, engine 7,296, editing 12,261 and rich editor 97,670 stay inside prior gates. A separate 8 KiB gate covers 7,084 bytes of lazy asset library, CSS and file painter, allowing about 1 KiB headroom. Other shared code counts against the shell. Editing has only 27 bytes of headroom.

## Phase 8 · local previews

The manual Performance samples workflow adds two commands. Use temporary fixtures only. Run the browser sample after building with Playwright Chromium and FFmpeg on PATH. It removes generated audio and video on exit.

```sh
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --test files preview_scale -- --ignored --exact --nocapture
node benchmarks/previews.mjs
```

Linux release, 6,000 × 3,500 generated JPEG, including identity verification. The first implementation's floating-point resize used 313.1 MiB peak process RSS. Area averaging for fit mode with an original-resolution upgrade on zoom reduced peak RSS across three passes to 101.3 MiB. First stripe times went from 316/351/367 ms to 176/173/168 ms, with a concurrent 128 MiB import on the middle pass. Test process RSS started at 5.9 MiB, returned to 6.7 MiB after first close and stabilized at 41.4 MiB after concurrent import and the last close. This test excludes webview and GPU memory.

Chromium 156 on Linux at 1100 × 720. Simulated file IPC with generated fixtures and real local browser playback. Single click-to-visible samples include automation and lazy chunk loading. The first PDF measurement waits for text, image for the final pixel stripe and media for an enabled timeline.

| Fixture                                                                         | Observed ms |
| ------------------------------------------------------------------------------- | ----------: |
| 320-page PDF, 13 active canvases including thumbnails after jumping to page 300 |         872 |
| 3840 × 2160 RGBA simulation                                                     |         353 |
| 300,000-line multilingual text                                                  |         815 |
| 400,000-row CSV                                                                 |          66 |
| 30-minute PCM WAV                                                               |          62 |
| 5-minute WebM                                                                   |          56 |

Synthetic wheel events on the underlying board during playback after seeks gave median/p95 frame intervals of 16.7/16.8 ms for WAV and 16.7/16.7 ms for WebM. The modal normally captures input. These figures describe scheduling on a sparse test board, excluding hardware input latency. JS heap after forced GC was 3.38 MB before first use, 6.85 MB after ten pairs of text/JSON opens and 6.97 MB after twenty. This excludes the worker, native decoders and GPU. All 46 tickets closed. The largest simulated read was 522,240 bytes.

Linux production binary 12,640,592 → 14,045,136 bytes including embedded assets. The Linux smoke budget allows a 2 MiB increase over Phase 7 for decoders and bundled resources. Production gzip total 305,374 → 872,004 bytes. Shell 91,960, engine 7,296, editing 12,209, rich editor including its shared model 97,904 and file modules 7,384 stay inside existing gates. Preview UI and document modules cost 15,521 of 17 KiB. PDF reader costs 153,433 of 160 KiB and local worker 396,859 of 410 KiB. Separate limits leave modest room over measured lazy chunks. Startup checks forbid loading them. The build warns about the size of the PDF.js chunk.

WebKitGTK release sample before the small-media retry, Phase 7 → 8. Idle board summed RSS 263.6 → 268.0 MiB, PSS 168.7 → 176.1 MiB and CPU 0.07 → 0.13% of one core over 15 seconds. RSS remains above target. Launch to nonempty DB took 1,270 ms. A separate offline run confirmed a 90-second WAV advanced after explicit play via the small-media fallback. This VM lacks physical audio output. Browser timings above precede that fallback.

## Phase 9 · Offline bookmarks

Run the three manual samples below or dispatch Performance samples. Tests use disposable databases and generated HTML and images without live sites.

```sh
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --test bookmarks bookmark_scale -- --ignored --exact --nocapture
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --lib bookmarks::tests::refresh_scale -- --ignored --exact --nocapture
npm run build
node benchmarks/bookmarks.mjs
```

Linux release, one open per size and mean of 50 reads in ms. The title page has 20 entries. The trigram filter matches a single title. The viewport returns 100 projections from up to 10,000 stored placements. Open measures SQLite initialization with populated storage, excluding desktop launch.

| Bookmarks | Open | Title | Filter | Viewport |
| --------: | ---: | ----: | -----: | -------: |
|     1,000 | 0.97 |  0.12 |   0.09 |     0.78 |
|    10,000 | 0.88 |  0.22 |   0.37 |     1.41 |
|   100,000 | 1.07 |  0.12 |   0.32 |     0.77 |

Three concurrent jobs with a simulated 5 ms delay, real head parsing, PNG decoding and disk caching completed 120 refreshes in 340 ms. Reading a cached preview averaged 76 µs. Writing 512 distinct fixtures took 519 ms and occupied 227 of 256 replaceable slots. These samples exclude real DNS, TLS, servers and network latency.

Offline-capable Chromium 156 at 1180 × 760 with simulated IPC, 10,000 placements and 16 visible cards. During a simulated refresh and subsequent pan, frame intervals measured 16.7 ms median and 20.9 ms p95. Application processing measured 0.9 and 2.2 ms respectively. JS heap after forced GC grew from 3.77 MB to 4.13 MB after 20 refresh cycles. This short run excludes native, decoder and GPU allocations. No hardware or leak-free claim.

Production gzip grew from 872,004 to 880,049 bytes. Shell 93,359, canvas 7,298, editing 12,270 and files 7,324 bytes remain within unchanged gates. An 8 KiB lazy budget covers the 6,632-byte bookmark library, painter and styles. Startup excludes them. The Linux binary exceeded the existing 14,737,744-byte limit in default and thin LTO experiments. Release size optimization and one code generation unit, retaining speed optimization for image, brought it to 12,695,624 bytes with embedded UI (Phase 8 was 14,045,136). Check CPU and binary size on both targets before release.

The offline Linux desktop run before the clipboard adjustment measured 1,838 ms to a nonempty database. On a restored board before opening Bookmarks, summed RSS rose from 268.0 to 269.7 MiB, proportional memory from 176.1 to 177.9 MiB and idle CPU from 0.13% to 0.27% of one core over 15 seconds. RSS remains over target. These single samples do not establish a trend.

## Phase 9.1 audit

Local Linux samples on the Phase 9 merge and audit build. Browser data uses Chromium 156 and production assets with controlled IPC fixtures. Reproduction uses the commands from the manual performance workflow. Distinct process starts, scheduling and host cache state affect tail values. Avoid inferring causal speedups from single runs.

| Workload                                                    | Phase 9 rerun |       Audit |
| ----------------------------------------------------------- | ------------: | ----------: |
| Production gzip bytes                                       |       880,049 |     880,261 |
| Shell gzip bytes                                            |        93,359 |      93,365 |
| Native executable bytes                                     |    12,695,624 |  12,710,312 |
| Fresh profile to nonempty SQLite, ms                        |         1,189 |       1,299 |
| 120 KiB typing p50/p95 ms                                   |       2.4/4.9 |     1.5/3.7 |
| 120 KiB format p95 ms                                       |           1.3 |         0.9 |
| 120 KiB Node serialization p50/p95 ms                       |   0.132/0.769 | 0.153/0.341 |
| 400 cells and 25k code characters, serialization p50/p95 ms |   0.585/1.329 | 0.548/1.718 |
| Repeated editor open/close p95 ms                           |     65.7/16.9 |   66.8/22.0 |
| First PDF / raster ms                                       |     1,441/727 |   1,355/342 |
| 100k asset name page p50/p95 µs                             |       407/647 |     223/352 |
| 64 MiB ingest ms / duplicate ms                             |       165/250 |     298/211 |
| 1,000 files s                                               |          2.28 |        3.11 |
| 6,000 × 3,500 image first open ms                           |           195 |         216 |

The first file rerun overlapped web tests. Treat slower imports, startup, technical-note p95 and editor close as open measurements. Projection avoids joining all blocks and ASCII byte accounting avoids a temporary encoded array. Canonical JSON and all references still require linear work. The 120 KiB p95 remains above Phase 5's 0.216 ms. Table/Markdown parse p95 rose from 13.96 to 15.37 ms. Autosave including debounce measured 793 → 788 ms. The editor's post-GC JS heap ended at 6.65 MB after 36 reopenings. Four retained synthetic board histories plateaued near 13.72 MB above baseline with temporary peaks near 81 MB. Invalidation left 0.13 MB above baseline. Encoded limits do not cap JS heap or GPU allocations.

The lazy PDF module and worker measure 153,473 and 396,859 bytes gzip. Retain the Vite chunk advisory and the separate budgets. Splitting the local worker would add startup complexity without reducing required decoder code. The shell probe saw no eager feature requests. Lazy editor, canvas editing and file modules measure 97,990, 12,269 and 7,344 bytes. Editing has only 19 bytes of headroom. No gate was increased.

- `node benchmarks/bookmarks.mjs --mixed` alternates notes, JPEGs, PDF cards and bookmarks. With 16 visible of 10,000 during simulated refresh and pan, frame intervals measured 16.6/17.0 ms and processing 0.5/0.8 ms median/p95. Across 20 refreshes collected JS heap moved from 3.69 to 4.08 MB.
- `node benchmarks/canvas.mjs --dense` with 2,970–3,672 visible of 100,000 measured 49.9/50.1 ms on software WebGL2 and 66.7/83.4 ms on forced 2D. Estimated missed frames were 198 and 383 despite 0.9 ms p95 submission. No hardware presentation claim. Retain culling, incremental feedback and bounded per-board layout caching.
- `node benchmarks/previews.mjs` retains 13 PDF canvases at page 300. After the existing 20 switching cycles, five additional PDF/image/WAV/WebM cycles measured 783/1,031 ms median/max per four previews. Collected JS heap moved from 7.02 to 7.21 MB. All 66 tokens were released. Playback and pan frame p95 was at most 16.8 ms. The simulated transport excludes native memory. A 24 MP RGBA raster previously held up to 96 MB in Rust until close. The final stripe now drops this duplicate allocation while the canvas stays visible. This does not eliminate decoder peaks or guarantee immediate RSS recovery.
- `cargo test --locked --release --manifest-path src-tauri/Cargo.toml --test canvas mixed_session -- --exact --ignored --nocapture` seeds 100k bookmarks and 100k assets plus linked cards, a 10k-placement board and a large structured note. Seed time was 1.89 s. With one background 128 MiB managed import, 100 serialized cycles took 485 ms. Each cycle includes a 120,000-byte Unicode edit, fixture extraction and metadata commit, then a 100-row viewport read. Median/p95 were 0.77/2.92, 0.53/1.72 and 1.83/3.07 ms respectively. The run ends with SQLite integrity and foreign-key checks.

### Native process accounting

Network-isolated WebKitGTK production, Xvfb, 15 seconds idle per state. The supplied Phase 9 board sample was 269.6 MiB RSS, 177.6 MiB PSS and 0.13% of one CPU. Our fresh Phase 9 board rerun after restart measured 265.2/173.3 MiB. The audit build measured 270.8/178.8 MiB. Both CPU deltas were below tick resolution. Empty-board RSS/PSS went from 278.6/187.6 to 279.4/188.2 MiB. Shell PSS went from 165.6 to 166.5 MiB. In the latter sample the app process accounted for 66.8 MiB and WebKit network/web processes 21.6/77.9 MiB. PSS apportions shared pages. Process attribution includes libraries and allocator retention. It cannot isolate Rust heap. RSS still misses the target.

A first cold-profile probe reached the DB at 1,582 ms, then hit a transient X11 BadWindow during restart. The final probe waits for a new visible window with a deadline before the existing OCR and SQLite checks. The successful repeat (identical executable, concurrent release compilation) measured 1,299 ms to nonempty DB and 108 ms from relaunch to window visibility. These milestones exclude usable paint and do not prove cold or warm hardware targets. The repeated editor, navigation and viewer probes are short stress tests. An extended native soak, physical GPU frame pacing, compositor latency and native IME/codec/input checks remain outstanding.

### Release settings and navigation

A separate package-only A/B used `cargo --config 'profile.release.package.visual-knowledge-manager.opt-level=3' test --locked --release --test files --test canvas -- --ignored --test-threads=1 --nocapture --skip spatial` in src-tauri versus the same command with the package at `"s"`. Hold dependencies, one codegen unit and image optimizations constant. In size/speed order, 64 MiB ingest took 114/160 ms, 1,000 files 2.12/2.38 s and first JPEG open 185/186 ms. Mixed viewport p95 was 2.57/2.09 ms and 120 KiB note write p95 3.38/1.47 ms. Retain size optimization. Speed optimization helped some database samples without a consistent import or decode benefit. This shared-host run cannot isolate filesystem cache noise or codegen-unit effects. Concurrent compilation and browser tests can affect samples.

Chromium navigation switch/open/close p95 measured 36.9/50.7/35.3 ms with collected heap 4.42 → 4.79 MB. Under concurrent Rust work, `AUDIT_ONLY=1 node benchmarks/editing.mjs` measured 83.3/116.6 ms frame intervals and 80.8/110.7 ms input-to-preview on the software WebGL grouped workload (1,000 stored, 54 visible). Forced 2D gave 83.3/100 and 76.2/94.2 ms. Grouped acknowledgement p95 was 14.8 and 7.9 ms with simulated storage. These miss the interactive target. Profile on unconstrained target GPUs before changing rendering strategy.

## Phase 10 graph

Manual performance workflow additions use generated fixtures. Run `cargo test --release --locked --manifest-path src-tauri/Cargo.toml --test graph graph_scale -- --ignored --exact --nocapture` and, after a production frontend build, `node benchmarks/graph.mjs`. Add `--screenshots` for the small illustrated fixture instead of the stress run.

| Linux release SQLite, 100,000 items         | Median ms | p95 ms |
| ------------------------------------------- | --------: | -----: |
| Neighbor page and count, 1,000 links        |     0.129 |  0.258 |
| 10,000 links                                |     0.129 |  0.286 |
| 50,000 links                                |     0.130 |  0.259 |
| Move with attached edges, 10,000 connectors |     0.751 |  2.417 |
| 100-connector viewport page                 |     1.158 |  1.559 |

Each storage sample uses 100 operations. The chain has one adjacent result per direction. Hub latency and end-to-end IPC cost may be higher.

Chromium 156 with simulated IPC, 1,310 × 850. A 60-step drag on 60 cards with 1,000 visible connectors took 33.4/54.9 ms median/p95 per Playwright mouse move plus frame wait. This misses the 16.7 ms target and includes automation overhead. A stationary layer saves rebuilding unrelated paths, but no frame-rate gain was established. With 400 graph nodes and 300 edges, 21 openings measured 0.5/2.8 ms worker computation and 20/29 ms selection through two animation frames. Every close returned to zero workers. Collected JS heap ended 728,824 bytes above the first close. This short test excludes GPU allocations and does not prove a memory plateau.

Phase 9.1 → 10 production bytes, gzip except native. Total frontend 880,261 → 894,491, shell 93,365 → 93,937, canvas 7,298 → 7,604, editing 12,269 → 12,280. All previous gates remain. The new 14 KiB gate covers 13,372 bytes of lazy connectors, graph, worker, browser simulation and styles. The startup resource check excludes them. Linux executable 12,710,312 → 12,832,936 bytes.

Network-isolated WebKitGTK under Xvfb, 15-second idle samples. The restored board measured 271.0 MiB RSS and 179.1 MiB PSS (Phase 9.1 measured 270.8 and 178.8). After creating a second item, the open graph measured 286.8/194.6 MiB and the closed graph 284.9/192.7 MiB, with approximately 0.07% of one core in each state. Only 1.9 MiB PSS was recovered in the short window. The comparison includes bookmark creation and lazy module loading. It cannot isolate graph heap retention. Summed RSS exceeds the memory target. Launch to a nonempty database took 1,383 ms. The 5 ms restart window probe could have matched a closing window and is unsuitable for assessing warm startup.

## Phase 11 advanced canvas audit

Use the manual performance workflow or build production assets and run `node benchmarks/drawing.mjs`, `node benchmarks/annotations.mjs`, `node benchmarks/organization.mjs`, `node benchmarks/graph.mjs` and `node --expose-gc benchmarks/history.mjs`. For isolated SQLite fixtures run `cargo test --locked --release --manifest-path src-tauri/Cargo.toml --test advanced --test graph -- --ignored --nocapture --test-threads=1`.

Linux software Chromium and simulated IPC, median/p95 milliseconds. The first four comparisons are development A/B samples before integrating Phase 12. The last three repeat Phase 10 fixtures after integration. Automated events and frame waits include scheduling overhead. They cannot establish physical pen or GPU latency.

| Workload                                       |        Before |         After |
| ---------------------------------------------- | ------------: | ------------: |
| Drawing submission, 10k stored, 1,148 visible  |     16 / 31.5 |     3.4 / 5.3 |
| Drawing submission, 100k stored, 1,148 visible |     17 / 24.6 |       3.8 / 7 |
| PDF annotation gesture through acknowledgement |  86.7 / 249.8 |     58 / 91.3 |
| PDF jump plus two frames                       | 132.2 / 392.3 | 100.7 / 134.2 |
| 1k connectors, mouse move plus frame           |   33.4 / 54.9 |   33.4 / 55.9 |
| Graph worker layout, 400 nodes                 |     0.5 / 2.8 |     0.7 / 2.1 |
| Graph selection plus two frames                |       20 / 29 |   21.8 / 26.8 |

The 512-outline cache thrashed on mixed boards with half pen strokes. Raising the entry cap to 1,024 while keeping 65,536 samples reduced repeat path construction. Frame intervals fell from 33.3/50 to 16.7/16.8 ms. For 120 simulated strokes, dispatch of 48 pressure samples took 0.3/0.6 ms. Collected JS heap rose from 4.08 to 5.50 MB after drawing and 5.83 MB after ten reopens. The 350-page PDF fixture seeded 200 marks per visited page, added 90 gestures and jumped 20 times. Append-only changes reuse the bitmap. Selection, order or geometry changes invalidate it. Heap including fixture data rose from 5.78 to 6.84 to 7.56 MB. No markup layers or workers remained mounted on close. Shared runner variation limits attribution.

Repeated graph closure left 561,664 extra JS heap bytes versus 728,824 previously. Workers returned to zero. Dense connector drag still misses 16.7 ms despite caching stationary paths. History retained about 13.75 MB by the sixth board and 0.17 MB after invalidation, with an 81 MB sampled peak. A 1,000-element collapse at depth ten accounted for 1,139,749 history bytes and took 0.52/17.68 ms. A 10k grid took 5.72/29.69 ms in isolated computation, supporting worker dispatch. A 500-item mind map took 0.33/2.29 ms and 5k minimap projections took 0.017/0.24 ms excluding IPC and painting.

Release SQLite with search indexing enabled measured 3.64/6.54 ms per 50-stroke commit across 5,000 strokes and 2.69/2.88 ms per 100-stroke page including JSON conversion. For 100k items, adjacency page plus count took 0.115/0.177, 0.118/0.583 and 0.115/0.176 ms at 1k, 10k and 50k relationships. The 10k-link p95 rose from 0.286 ms. A 10k-wire move and page measured 0.538/0.781 and 0.923/1.081 ms.

### Production assets

Phase 10 → integrated Phases 12 and 11 gzip bytes. Total 894,491 → 977,819, shell 93,937 → 93,833, engine 7,604 → 8,120 and editing 12,280 → 11,961. The Linux binary grew from 12,832,936 to 13,406,120 bytes. This comparison includes the merged indexing, search and PDF fonts. The board view and its CSS now load on demand. Separate gates cover the view and shared board icons (2,771/3,072), deferred common icons (1,353/1,536), drawing and shared vector rendering (11,804/13,312), organization, worker and command extensions (8,738/10,240), and annotation overlay (4,479/5,120). Startup resource checks reject early loads. The existing shell plus engine limit remains 102,400 bytes. Measure the total board cost including these deferred chunks when comparing future implementations.

### Native offline run

Network-isolated WebKitGTK under Xvfb, 15-second idle intervals, summed process RSS / proportional PSS in MiB. The empty board measured 285.0 / 191.7 at 0% of one core. After restart the populated board measured 273.0 / 181.1 at 0.40% versus Phase 10 at 271.0 / 179.1 and 0.07%. Opening the graph after bookmark creation and search measured 299.4 / 204.9 at 0.33%, then 298.7 / 204.2 at 0% after closing. Only 0.7 MiB PSS returned in this window, down from 1.9 MiB. Both closed-graph measures exceed the memory target. Heap collection and worker teardown in Chromium do not imply immediate release of native WebKit processes, graphics allocations or loaded modules. This run includes search and cannot attribute the increase to a single feature. Launch to nonempty database took 1,938 ms versus 1,383 previously. Restart to window detection took 130 ms. Neither probe measures time to interactive. Synthetic X11 mouse input committed pen samples in SQLite, removed them on undo and restored them on redo.

## Phase 14

See [transfer measurements](import-export.md#measurements) for rendering, encoding, bulk conversion and portable snapshot workloads.

Phase 11 to Phase 14 Linux production gzip totals increased from 977,819 to 1,177,100 bytes. Shell went from 93,833 to 94,946, engine from 8,120 to 7,367 and editing from 11,961 to 12,149. Shell plus engine leaves 87 bytes of the unchanged 100 KiB cap. New lazy gates in bytes cover transfer UI (4,503 of 5,120), documents (7,738 of 9,216), board export (8,828 of 10,240) and PDF generation worker (176,626 of 184,320). The worker accounts for most growth and stays off the startup path. Explicit shared chunks keep existing renderer and storage code from being pulled into startup by multiple lazy importers.

After integrating Phase 13, the first shell plus engine build reached 102,687 bytes. Grouping React, React DOM and the scheduler into a shared runtime brought that to 102,184 bytes (94,772 + 7,412), compared with 102,286 on Phase 13. Total gzip is 1,202,662 bytes. Editing uses 12,237 of 12,288 bytes. The transfer UI, documents, board export and PDF worker use 4,532, 7,734, 8,844 and 176,626 respectively. All previous gates remain active.

The integrated Linux release initially exceeded the 14,737,744 byte executable cap at 15,126,440 bytes. Optimizing only the application crate for minimum size with explicit symbol stripping reduced this to 14,665,000 bytes, compared with 14,149,784 on Phase 13. Dependency settings including image optimization are unchanged. Results above for transfer throughput were measured before Phase 13 integration.
