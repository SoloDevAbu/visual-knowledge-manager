import { expect, test } from "@playwright/test";
import { canvasFixture } from "./canvasFixture";

test("simulated inbox edits, bulk filing and capture search navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.addInitScript(() => {
    type Port = {
      invoke: (cmd: string, args: { request: string }) => Promise<unknown>;
    };
    let internal: Port;
    const rows = [
      [
        "note",
        "Survey planning",
        "Map five sampling sites along the western coast before the spring tides.",
      ],
      ["bookmark", "Ocean observations", "https://example.org/observations"],
      ["file", "Shoreline atlas.pdf", ""],
      [
        "text",
        "Follow up with the field team",
        "Confirm tide gauge availability for the next visit.",
      ],
      [
        "note",
        "Instrument checklist",
        "Pack fresh batteries and a spare sensor.",
      ],
    ].map(([kind, title, snippet], i) => ({
      id: String(i),
      kind,
      title,
      snippet,
      created: Date.UTC(2026, 3, 20 - i, 12),
      placed: false,
      asset: kind === "file" ? "asset" : null,
      tags: i % 2 ? [] : ["tag"],
    }));
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => internal,
      set(value: Port) {
        const invoke = value.invoke.bind(value);
        internal = {
          ...value,
          async invoke(cmd, args) {
            if (cmd === "index_next") return { failed: false };
            if (cmd === "productivity")
              return { tabs: [], recent: [], pinned: [], keys: {} };
            if (cmd !== "universal_search" && cmd !== "inbox")
              return invoke(cmd, args);
            const r = JSON.parse(args.request);
            if (r.op === "catalog")
              return {
                boards: [{ id: "two", name: "Spatial study" }],
                tags: [{ id: "tag", name: "Fieldwork" }],
                saved: [],
                recent: [],
                workspaces: [{ id: "one", name: "Studio North" }],
                pending: 0,
              };
            if (r.op === "count") return rows.length;
            if (r.op === "list")
              return {
                rows: rows.filter(
                  (row) => !row.placed && (!r.kind || r.kind === row.kind),
                ),
                more: false,
                count: rows.filter((row) => !row.placed).length,
              };
            if (r.op === "detail")
              return {
                body: rows[4]!.snippet,
                title: rows[4]!.title,
                revision: 1,
                readonly: false,
              };
            if (r.op === "edit") {
              rows[4]!.title = r.title;
              return;
            }
            if (r.op === "file") {
              for (const row of rows)
                if (r.items.includes(row.id)) row.placed = true;
              return;
            }
            if (r.op === "search")
              return {
                count: 1,
                hits: [
                  {
                    kind: "note",
                    workspace: "one",
                    id: "4",
                    scope: "item",
                    library: "Studio North",
                    title: rows[4]!.title,
                    snippet: rows[4]!.snippet,
                    tags: [],
                    fields: [],
                    location: { board: null, placement: null, trail: [] },
                  },
                ],
              };
            return null;
          },
        };
      },
    });
  });
  await page.addInitScript(canvasFixture, { count: 0, pitch: 90 });
  await page.goto("/");
  await page.getByRole("button", { name: "Command palette" }).click();
  const command = page.getByLabel("Find a command or board");
  await command.fill("capture inbox");
  await command.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Capture inbox" });
  await expect(dialog.getByText("5 pending")).toBeVisible();
  await dialog.getByLabel("Select Survey planning").check();
  await dialog.getByLabel("Select Ocean observations").check();
  await dialog.getByLabel("Assign tag").selectOption("tag");
  if (process.env.INBOX_SCREENSHOT)
    await page.screenshot({ path: process.env.INBOX_SCREENSHOT });
  await dialog.getByRole("button", { name: "Move to board" }).click();
  await expect(dialog.getByText("3 pending")).toBeVisible();
  await dialog.getByLabel("Type", { exact: true }).selectOption("note");
  await expect(dialog.getByRole("button", { name: "Edit" })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.getByLabel("Search library").fill("checklist");
  await page.locator(".us article").first().click();
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue(
    "Instrument checklist",
  );
  await dialog.getByLabel("Title", { exact: true }).fill("Updated");
  await page.keyboard.press("Escape");
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue(
    "Updated",
  );
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByText("Updated")).toBeVisible();
});
