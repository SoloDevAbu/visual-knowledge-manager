import { expect, test, type Page } from "@playwright/test";
import { canvasFixture } from "./canvasFixture";

async function setup(page: Page) {
  await page.addInitScript((options) => {
    type Wrapper = {
      isTauri: boolean;
      __TAURI_INTERNALS__: {
        invoke: (cmd: string, args: { request: string }) => Promise<unknown>;
      };
    };
    let internal: Wrapper["__TAURI_INTERNALS__"];
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => internal,
      set(value: typeof internal) {
        const invoke = value.invoke.bind(value);
        internal = {
          ...value,
          async invoke(cmd, args) {
            if (cmd === "index_next") return { failed: false };
            if (cmd !== "universal_search" && cmd !== "storage")
              return invoke(cmd, args);
            const r = JSON.parse(args.request);
            if (cmd === "storage") {
              if (r.op === "saveCamera")
                document.body.dataset.camera = [
                  r.target.board,
                  r.camera.x,
                  r.camera.y,
                ].join("/");
              if (r.op === "trail" && r.workspace === "other") {
                const w = {
                  workspace: "other",
                  kind: "workspace",
                  id: "other",
                  title: "Coastal Lab",
                  icon: 1,
                  color: 2,
                  revision: 1,
                };
                return r.kind === "workspace"
                  ? [w]
                  : [
                      w,
                      {
                        ...w,
                        kind: "board",
                        title: "Field observations",
                        id: r.id,
                      },
                    ];
              }
              return invoke(cmd, args);
            }
            const workspace = "other",
              library = "Coastal Lab";
            if (r.op === "catalog")
              return {
                workspaces: [
                  { id: "one", name: "Studio North" },
                  { id: workspace, name: library },
                ],
                boards: [],
                pending: 0,
                tags: [
                  { id: "tag", name: "Fieldwork", color: "#138367", uses: 2 },
                ],
                saved: [
                  {
                    id: "s",
                    smart: true,
                    name: "Coastal studies",
                    query: { text: "tide", rules: [], any: false },
                  },
                ],
                recent: [],
              };
            if (r.op === "resolve") {
              if (r.id === "gone") throw "missing";
              return {
                board: "updated",
                name: "Field observations",
                shape: {
                  id: "p",
                  item: "note",
                  x: 900,
                  y: 380,
                  width: 200,
                  height: 140,
                  z: 1,
                  revision: 1,
                },
              };
            }
            if (r.op === "search") {
              const hits = [
                [
                  "note",
                  "note",
                  "Daily \x01tide\x02 records",
                  "The afternoon \x01tide\x02 reached the top of the basin.",
                ],
                [
                  "gone",
                  "bookmark",
                  "National Ocean Service",
                  "A guide to \x01tide\x02 tables and water level observations.",
                ],
                [
                  "atlas",
                  "file",
                  "Shoreline atlas.pdf",
                  "High \x01tide\x02 surveys recorded on the west coast.",
                ],
                ["board", "board", "Spring \x01tide\x02 survey", ""],
              ].map(([id, kind, title, snippet]) => ({
                id,
                kind,
                title,
                snippet,
                workspace,
                library,
                scope: "item",
                location: {
                  board: "old",
                  placement: "p",
                  trail: ["Marine biology", "Field observations"],
                },
                tags: ["tag"],
                fields: [],
              }));
              return {
                hits: r.workspace === "one" ? [] : hits,
                count: r.workspace === "one" ? 0 : hits.length,
              };
            }
            return null;
          },
        };
      },
    });
    void options;
  }, {});
  await page.addInitScript(canvasFixture, { count: 0, pitch: 90 });
  await page.goto("/");
  await expect(page.locator(".surface")).toHaveAttribute("data-frame", /\d+/);
}
test("smart collections open alongside manual collections and search resolves moved targets", async ({
  page,
}) => {
  await setup(page);
  await page.getByRole("button", { name: "Smart collections" }).click();
  await expect(page.getByLabel("Save as")).toHaveValue("yes");
  await page
    .getByRole("button", { name: "Coastal studies", exact: true })
    .click();
  await expect(page.getByLabel("Search library")).toHaveValue("tide");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  const input = page.getByLabel("Search library");
  await page.getByLabel("Workspace", { exact: true }).selectOption("other");
  await input.fill("tide");
  await expect(page.locator(".us article")).toHaveCount(4);
  if (process.env.SEARCH_CAPTURE) {
    await page.screenshot({ path: "docs/screenshots/search-production.png" });
    await page.getByRole("button", { name: "Tags & fields" }).click();
    await page.locator(".us article input").first().check();
    await page.screenshot({
      path: "docs/screenshots/search-production-fields.png",
    });
    await page.getByRole("button", { name: "Tags & fields" }).click();
  }
  await expect(input).toHaveAccessibleDescription(/Navigate.*Open/);
  await input.press("ArrowDown");
  await expect(page.locator(".us-announce")).toHaveText(
    "2 of 4, National Ocean Service",
  );
  await expect(input).toBeFocused();
  await input.press("Enter");
  await expect(page.getByRole("alert")).toContainText("Could not open");
  await input.press("ArrowUp");
  await input.press("Enter");
  await expect(page.locator("h1")).toHaveText("Field observations");
  await expect(page.locator("body")).toHaveAttribute(
    "data-camera",
    "updated/1000/450",
  );
});
test("failed autosave prevents navigation without losing the editor", async ({
  page,
}) => {
  await setup(page);
  await page.getByRole("button", { name: "Note card", exact: true }).click();
  const body = page.getByLabel("Card text");
  await body.fill("Keep this draft");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByLabel("Workspace", { exact: true }).selectOption("other");
  await expect(page.locator(".us article")).toHaveCount(4);
  await page.getByLabel("Search library").press("Enter");
  await expect(page.locator(".us [role=alert]")).toContainText(
    "Finish editing",
  );
  await page.keyboard.press("Escape");
  await expect(body).toHaveText("Keep this draft");
  await expect(page.locator("h1")).toHaveText("Spatial study");
});
