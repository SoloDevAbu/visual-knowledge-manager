# Phase 18 · independent release QA

**Draft. No release candidate approved.** The independent audit started on aa13436. The branch now includes Phase 17 from main at 4c12334 (PR #21). Schema 14 is unchanged. Tests use disposable data.

## Phase 17 integration

The backup suite keeps both sets of regression tests. The locked update vault must reject a damaged marker before cleanup. Restore must reject symlinks and unlisted files, and quarantine incoming bytes on interrupted activation. All passed. The merged lockfile includes Phase 17 dependencies and retains the three QA patches. Production npm audit and RustSec (497 locked crates) reported no known vulnerabilities. The three maintenance warnings remain.

Rust formatting, Clippy and 147 tests passed, including local signed activation, offline receipt, authorization, rejected signatures and interrupted transfer fixtures. The default run excludes 21 manual workloads. The browser simulates the updater. Signed installations and the real store remain separate release gates. See [distribution checks](distribution.md).

The combined `npm run validate` passed with 88 Vitest tests, three distribution contract checks and 75 Playwright cases. The shell and canvas total 102,069 of 102,400 gzip bytes. The lazy distribution module uses 3,525 of 4,096 bytes. The complete frontend is 1,225,656 bytes gzip and the internal Linux executable is 14,374,640 bytes. All budgets remain unchanged. The measurements below describe the earlier independent run.

## Independent audit on the Phase 16 baseline

`npm run validate` passed formatting, lint, strict types, 88 Vitest tests, build, browser tests and bundle gates. The expanded Chromium suite includes 74 cases. `npm run rust` passed formatting, Clippy and 142 tests. The 21 opt-in tests ran separately across the baseline and QA builds. Browser tests simulate privileged IPC or use preview mode. Native evidence comes from Rust fixtures and a release WebKitGTK build under Xvfb with networking isolated.

| Workflow                                             | Automated evidence                                                                                                                                                           |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspaces, projects, folders, boards, collections   | Offline organization, deletion, hierarchy ownership, tabs and selection after restart                                                                                        |
| Canvas, groups, frames, pen, shapes and sticky notes | Zoom, pan, culling, resize, align, clipboard, history, minimap and context restoration. Native drawing undo/redo and camera persistence                                      |
| Notes and references                                 | Markdown, tables, nested tasks, code, sanitized paste, failed autosave recovery, shared revisions. Native formatted task after interruption                                  |
| Assets and annotations                               | Image rotation, PDF virtualization and indexing, video and audio cleanup, changed and missing links, ticket revocation, annotation identity                                  |
| Bookmarks and privacy                                | Simulated metadata, redirects, cancellation, consent withdrawal, no off-origin HTTP requests during offline bookmark edits. Native offline placement                         |
| Graph, search, tags, smart collections               | Connector edits, backlinks, keyboard selection, search through edits, smart views, navigation to moved targets                                                               |
| Capture, templates, shortcuts                        | Native X11 conflict, focus, clipboard and retirement. Renderer draft replay, commands, template placement and discard guards                                                 |
| Import/export                                        | PDF and raster parsing, Markdown collisions, portable remap/reopen, interrupted publication and cancellation                                                                 |
| Backups, trash, history                              | Verified scheduled snapshot after interruption, restore rejection and rollback, retention, delta restore, trash isolation, corrupted and newer databases, migration rollback |
| Appearance and access                                | Keyboard tour, modal focus, system theme, reduced motion, 640×480 minimum, double scale and Unicode. Native X11 window restoration                                           |

## Findings

- **P1 · Restore isolation.** Empty or linked-only snapshots skipped the managed directory check. A staged symlink was accepted as restored. Check the directory even with zero assets and verify exact inventory counts against all opened and hashed objects. Reject extras before activation.
- **P1 · Interrupted restore.** A profile without an original object tree had no rollback entry. Failure between publishing assets and the database left incoming files live. Record an empty prior tree so rollback quarantines incoming bytes alongside the interrupted snapshot. Tests exercise a failed rename and a second restart. No originals are deleted.
- **P1 · Capture recovery.** Typing before the checkpoint read completed produced a recovery offer whose acceptance could be ignored. Deferred recovery also stayed disabled in a reused window. Keep both texts separate, warn on late reads, invalidate obsolete sessions, ignore file drops during recovery and recheck on warm reopen. Save new text explicitly while an older draft occupies the single recovery slot.
- **P1 · Capture focus.** The first CI web run caught an intermittent invalid URL during the clipboard retry test. A queued focus callback redirected immediate title input to the URL field. Restore focus when re-enabling the editor or switching modes, before the next edit. A new Playwright case moves focus immediately on URL recognition and checks both values.
- **P2 · Graph.** Forward keyboard navigation skipped the first item. Filtering could leave hidden item actions and an obsolete hover label. Reset those states and test keyboard entry, filtered selection and cleanup. Cache each requested theme token for one frame only.
- **P2 · Measurement.** The restart probe matched a dying window in 4 ms. Require a PID in the new process tree. Use workspace pixel paint for startup targets.
- **P3 · Dependency hygiene.** Updated only locked zbus and zbus_macros 5.19.2 → 5.19.3 for RUSTSEC-2026-0752 and yanked field-offset 0.3.7 → 0.3.8. The D-Bus dependency is Linux-only behind the Windows-only single-instance plugin. No active target exposure established.

## Security and licensing

The production CSP limits connections to self and IPC. No new permissions. Reviewed window-label checks, scoped preview grants, native paths, package digests and staging, HTML sanitization, PDF worker restrictions, pinned public destinations on redirects and secondary requests, and diagnostics. Controlled tests include disk-full and permission errors via failing writers, locked databases, malformed documents and interrupted edits. No telemetry observed. Network isolation alone does not establish absence of all attempted connections.

`npm audit --omit=dev` reported zero advisories. Cargo Audit 0.23.0 scanned 473 locked dependencies after patching. No reported vulnerabilities, three unmaintained warnings for zbus_names, zvariant and zvariant_derive. Reviewed production npm and Linux normal-tree metadata. No new license family required. Preserve MIT, BSD, ISC, PSF, Unicode, Zlib and Apache notices and MPL covered-source obligations in [security guidance](security.md). Distribution clearance remains pending.

## Measurements

Linux samples share a four-core runner. Some workloads overlapped. Treat timings as observations, not release thresholds. Browser samples use Chromium 156 software rendering. The graph comparison uses 1,000 connectors, 400 nodes and 300 edges. Times below are median / p95 in ms.

| Measurement                                       |     aa13436 |          QA |
| ------------------------------------------------- | ----------: | ----------: |
| Graph theme reads, 16 zoom steps                  |          72 |          12 |
| Graph selection through two frames                | 20.5 / 31.3 | 19.8 / 25.2 |
| Layout worker                                     |   0.4 / 0.6 |   0.4 / 1.2 |
| Connected drag                                    | 33.3 / 45.6 | 33.3 / 66.8 |
| Additional forced-GC heap after 20 reopens, bytes |     634,960 |     605,908 |
| Shell + engine gzip, limit 102,400                |     102,076 |     102,086 |
| Graph gzip, limit 14,336                          |      14,218 |      14,273 |
| Total frontend gzip                               |   1,221,910 |   1,222,191 |
| Native bytes, limit 14,737,744                    |  14,355,952 |  14,365,808 |

The new style-read check fails on the baseline and passes here. Settled counts stayed at 397 DOM nodes and 732 listeners with zero workers after each close. Drag and layout p95 worsened in this pair. No 60 FPS claim.

## Linux process memory

Network-isolated Xvfb. Summed RSS includes shared mappings multiple times. PSS apportions shared pages. Neither measures application heap or GPU memory alone. CPU is a percentage of one core over a 15-second idle interval.

| State                                       | Base RSS / PSS MiB | QA RSS / PSS MiB | QA CPU % |
| ------------------------------------------- | -----------------: | ---------------: | -------: |
| Shell                                       |      260.0 / 168.1 |    261.3 / 168.1 |     0.40 |
| Empty board                                 |      287.7 / 192.0 |    289.5 / 192.9 |     0.33 |
| Restored board after scheduled backup       |      281.4 / 187.2 |    281.8 / 189.1 |     0.20 |
| After search and bookmark use, before graph |         unmeasured |    299.4 / 205.0 |     0.27 |
| Graph open                                  |      305.5 / 209.7 |    303.1 / 208.7 |     0.73 |
| Graph closed                                |      305.0 / 208.6 |    303.1 / 208.7 |     0.13 |
| Six more open/close cycles                  |      309.1 / 212.4 |    305.4 / 210.9 |     0.13 |

The old board-to-graph interval included two more features. From immediately before graph to the last close, WebKitWebProcess PSS rose 107.7 → 113.5 MiB, the main process stayed at 75.7 MiB and WebKitNetworkProcess at 21.5 MiB. This does not establish a leak or recovery. The 200 MB target is still missed. Both builds include backups, so these measurements cannot isolate service cost.

Workspace paint fresh / restored went from 1,356 / 341 to 1,661 / 353 ms. Both met the 2 / 1 s goals, but fresh startup regressed in this sample. Cold capture Save paint went from 168 to 125 ms, warm median from 53 to 44 ms (12 opens). After two verified retirements, new windows painted in 85 and 81 ms. Hidden PSS rose 196.5 → 201.0 MiB, then fell to 191.1 after retirement on the QA build. Retirement and normal shutdown passed. These X11 probes include window mapping and pixel sampling. A follow-up after the focus change measured 877 and 121 ms on fresh profiles. The slower window mapped in 45 ms, with the delay occurring before visible Save paint. Repeat under load before claiming a reliable 300 ms bound.

Linux lifecycle and size samples above were collected before the capture focus follow-up. Frontend sizes include the fix.

## Scale and endurance

- A 100k item backup with 10k placements and 32 MiB of assets took 1.045 → 1.040 s. Activation including the safety backup took 3.34 → 2.31 s. These single-run differences include shared load. In the separate 10k item indexing benchmark, tagged capture p95 was 2.91 ms.
- Release SQLite baseline, 100k items and 10k placements. Common-term search median 47.0 ms, max 58.9 ms. Search alongside graph reads, edits and indexing 4.62 / 8.16 ms. At 50k relationships a neighbor page with count took 0.17 / 0.21 ms. A mixed board with 100k bookmarks and 100k assets finished 100 cycles during a 128 MiB import in 691 ms.
- 100k stored placements and 2,970–3,672 visible gave WebGL2 50 / 83.3 ms and Canvas 2D 83.3 / 133.4 ms. At 50k stored strokes with 1,148 visible elements, submission took 2.9 / 4.5 ms. These exclude physical GPU/input verification.
- 120 KiB note typing 2.0 / 9.9 ms, serialization 0.117 / 0.181 ms. 96 tab switches 33.3 / 33.5 ms, zero workers and 881 listeners before/after. Fifty navigation cycles added 595,492 JS heap bytes. Multimedia released all 66 preview grants. The 71.5 MB portable fixture committed in 2.58 s and cancellation at 16 MiB cleaned up in 104 ms.

## Reproduction

Use [development prerequisites](development.md) and production assets. Run `node benchmarks/graph.mjs` for the settled heap, DOM, worker and zoom checks. The manual performance workflow contains the remaining browser and release workloads. Run search with `cargo test --release --locked --manifest-path src-tauri/Cargo.toml --test search scale -- --ignored --exact --nocapture`. Search and export scripts can regenerate documentation screenshots. Use a clean disposable checkout.

For the native samples, build the release app after all Cargo test builds so it embeds production assets. In the Codex Linux environment run the following after sourcing `scripts/cloud-env.sh`.

```sh
npm run tauri -- build --no-bundle -- --locked
OMP_THREAD_LIMIT=1 VKM_GRAPH_CYCLES=6 xvfb-run -a dbus-run-session -- python3 benchmarks/linux.py
OMP_THREAD_LIMIT=1 VKM_CAPTURE_RECREATIONS=2 xvfb-run -a dbus-run-session -- python3 benchmarks/capture.py
```

## Native status and remaining release gates

Linux offline desktop, real SQLite, interruption and scheduled snapshot verification, clipboard, X11 global shortcut conflict, geometry restoration and normal shutdown passed. Windows x64 and macOS ARM64 compatibility results are tracked in the draft PR. Hardware and installer behavior remain unverified.

- [ ] Recheck target-specific licenses and notices. Verify offline licensing, signatures, updates, install, uninstall, upgrade and rollback against the actual distribution channel.
- [ ] Follow [native desktop checks](native-desktop.md) on Windows x64 and Apple Silicon. Exercise file associations, second launch, native pickers, OS drops, monitor changes, shortcuts, IME, Narrator and VoiceOver, codecs, trackpad, stylus and GPU frame pacing.
- [ ] Perform longer memory and cold capture trials on both targets, real volume exhaustion, permission changes and power interruption during restore on disposable profiles. Reconfirm recovery after installation upgrades.
- [ ] Review unresolved performance and accessibility risks before final RC verification and release rehearsal. Keep release approval pending.
