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
