# Phase 18.1 · Desktop UI review

Compared the production browser build at `fab0aeb` with this branch. The paired screenshots use the same Chromium viewport, English locale and disposable data. Studio North has two projects, a folder, two collections and six boards. The three cards are created through the canvas UI. Board covers use stable ID suffixes and a fixed date in the fixture. Search uses the Coastal Lab IPC fixture and assets use the ten-file preview fixture. Browser preview keeps its temporary-storage warning and disables native-only settings.

## Visual review

| Workflow                | Phase 18                                       | Phase 18.1                                   |
| ----------------------- | ---------------------------------------------- | -------------------------------------------- |
| First workspace         | [Before](screenshots/18.1/start-before.png)    | [After](screenshots/18.1/start-after.png)    |
| Empty overview          | [Before](screenshots/18.1/empty-before.png)    | [After](screenshots/18.1/empty-after.png)    |
| Sidebar and grid, light | [Before](screenshots/18.1/overview-before.png) | [After](screenshots/18.1/overview-after.png) |
| Sidebar and grid, dark  | [Before](screenshots/18.1/dark-before.png)     | [After](screenshots/18.1/dark-after.png)     |
| All boards, list        | [Before](screenshots/18.1/library-before.png)  | [After](screenshots/18.1/library-after.png)  |
| Selected card, light    | [Before](screenshots/18.1/board-before.png)    | [After](screenshots/18.1/board-after.png)    |
| Selected card, dark     | [Before](screenshots/18.1/canvas-before.png)   | [After](screenshots/18.1/canvas-after.png)   |
| Canvas at 800 × 600     | [Before](screenshots/18.1/compact-before.png)  | [After](screenshots/18.1/compact-after.png)  |
| Search                  | [Before](screenshots/18.1/search-before.png)   | [After](screenshots/18.1/search-after.png)   |
| Settings                | [Before](screenshots/18.1/settings-before.png) | [After](screenshots/18.1/settings-after.png) |
| Assets at 640 × 480     | [Before](screenshots/18.1/assets-before.png)   | [After](screenshots/18.1/assets-after.png)   |

Other pairs are 1180 × 810 CSS pixels. Open both images at the same zoom to compare.

## Findings and changes

- **Orientation.** The initial form floated in an empty pane. A restrained grid now previews the board surface. The optional tour stays beside the mark. Empty libraries explain how to add a first note. Clearing a no-match filter restores input focus.
- **Navigation.** The sidebar separates library destinations from projects and collections. Breadcrumbs identify the current page. Active tabs have distinct surfaces. Commands shows the configured, platform-formatted binding when space permits. Board covers use local vector contours without querying placements.
- **Controls.** Shared surface, text, edge, accent, radius and shadow tokens carry through both themes. Scoped form styles keep icon-picker borders out of the drawing and zoom controls. The editor, annotation tools, previews and graph panels use the same hierarchy. Selection tools take priority where a connection affordance would cover a swatch. Panning exposes obscured canvas areas.
- **Dialogs.** Settings groups appearance, canvas and utility actions. Transfer, template, recovery, trash, license and update panels distinguish selected modes, warnings and primary actions. Quick capture uses the same raised treatment. Dialog entry is short and finite. System or in-app reduced motion disables it.
- **Dense libraries.** In compact windows the grid compressed each asset row below its thumbnail height, covering filenames and adjacent controls. Cards now size rows to content and scroll inside the library. List metadata wraps to a second row. The filename remains available as a tooltip in the library and viewer.

## Accessibility and regression checks

- `tests/polish.spec.ts` exercises keyboard setup, named icon choices, UTF-8 validation, visible focus, optional reduced motion, long multilingual titles and larger text at 640 × 480 and 2× scale. Delete confirmation now focuses Cancel after opening. The test checks that Enter leaves the board intact.
- The same suite measures rendered sRGB contrast for normal text, secondary text, muted text, primary labels and active navigation. The floor is 4.5:1 across four accents in light and dark themes. This samples product colors. It does not certify arbitrary document colors or full WCAG conformance.
- `tests/search.spec.ts` checks keyboard guidance, live result position and title while focus stays in the query. `tests/preview.spec.ts` checks that every thumbnail, filename and metadata field fits its card in both layouts and the last result scrolls into view on focus.

## Cost and boundaries

Gzip bytes from `npm run bench`, with the [Phase 18 baseline](audit18.md). All gates are unchanged.

| Group                 |    Before |     After |            Limit |
| --------------------- | --------: | --------: | ---------------: |
| Shell + canvas engine |   102,069 |   101,790 |          102,400 |
| Canvas editing        |    12,250 |    12,251 |           12,288 |
| Rich notes            |    98,112 |    98,140 |           98,304 |
| Search                |     7,924 |     8,252 |            9,216 |
| Settings and tour     |     3,022 |     3,025 |            3,072 |
| All frontend assets   | 1,225,656 | 1,226,848 | Individual gates |

Tailwind's source scan generated unused selectors from domain words, including a resize utility matching the sidebar separator. Preflight remains enabled. The only required utility, `p-10`, is explicit in `src/style.css`. Register future utilities there or use component CSS. No added runtime libraries, remote fonts, permissions, migrations or network requests.

Renderer-owned note and sticky surfaces, connection text, resize grips and user-defined geometry remain unchanged. This work covers their surrounding controls. Coordinate any engine changes with Phase 18.2. No changes to graph algorithms, capture lifecycle, native services, benchmarks, signing, licensing logic or CI.

## Verification

- `npm run validate` passed formatting, ESLint, strict TypeScript, 88 Vitest tests, three distribution contracts, production build, 78 Playwright tests and all bundle gates. A Chromium check at 1.5× simulated Windows and Mac platform strings. Ctrl+Shift+P and ⌘+Shift+P appeared on the wide header and in the compact tooltip.
- Linux Tauri built with `--no-bundle --locked` (14,375,792 bytes). The offline WebKitGTK smoke under Xvfb used a disposable profile. It exercised settings, recovery, restart, a verified scheduled snapshot, editing, search, graph, bookmarks and drawing. An initial sample measured 282.0 MiB summed RSS and 186.8 MiB PSS on an idle board, and 306.5 MiB RSS and 212.1 MiB PSS after graph close. Post-graph memory remains above target for Phase 18.2 to investigate. These are process-tree samples on a shared Linux runner.
- **Manual checks remaining.** Compare focus and announcements with NVDA on WebView2 and VoiceOver on WKWebView. Verify native shortcut remapping, high contrast, fractional monitor scaling, pen input and physical GPU rendering. The web checks simulate privileged actions. Rust tests and platform builds are outside the existing automated PR selection for presentation-only changes.
