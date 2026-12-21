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
