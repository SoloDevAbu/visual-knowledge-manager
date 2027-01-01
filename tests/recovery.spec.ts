import { test, expect } from "@playwright/test";
import { canvasFixture } from "./canvasFixture";

// Renderer-only IPC double. Disposable native stores exercise the actual
// file and database protocol in backup15, history15 and trash15.
test("recovery previews and confirmations stay separate from activation", async ({
  page,
}) => {
  await page.addInitScript(() => {
    type Port = {
      invoke: (
        cmd: string,
        args: { request: string; versions?: boolean; workspace?: string },
      ) => Promise<unknown>;
    };
    let internal: Port;
    let pending = false;
    const time = Date.UTC(2026, 0, 5);
    const row = {
      time,
      id: "a".repeat(64),
      boards: 4,
      items: 12,
      linked: 0,
      managed: 2,
      missing: 0,
      workspaces: 1,
      bytes: 123456,
    };
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => internal,
      set(value: Port) {
        const original = value.invoke.bind(value);
        internal = {
          ...value,
          async invoke(cmd, args) {
            if (cmd === "index_next") return { failed: false };
            if (!["backups", "recovery_records"].includes(cmd))
              return original(cmd, args);
            const r = JSON.parse(args.request);
            if (cmd === "backups") {
              if (r.op === "status")
                return {
                  folder: "Local vault",
                  pending,
                  hours: 24,
                  keep: 14,
                  include: false,
                  last: time,
                };
              if (r.op === "list")
                return { count: 1, used: row.bytes, rows: [row] };
              if (r.op === "inspect")
                return {
                  summary: row,
                  rows: [{ id: "one", title: "Studio North" }],
                };
              if (
                r.op === "stage" &&
                r.confirm === "RESTORE" &&
                r.id === row.id
              )
                pending = true;
              if (r.op === "discard") pending = false;
              return;
            }
            if (args.workspace !== "one") throw "denied";
            if (args.versions) {
              if (r.op === "targets")
                return {
                  rows: [
                    { target: "board:two", kind: "board", title: "Fieldwork" },
                  ],
                };
              if (r.op === "list")
                return {
                  rows: [
                    {
                      id: 3,
                      time,
                      name: "Before revision",
                      summary: "Board layout",
                    },
                  ],
                };
              if (r.op === "preview") return { text: "Two placements" };
            } else if (r.op === "list")
              return {
                days: 30,
                rows: ["Rain", "Snow"].map((title) => ({
                  title,
                  kind: "item",
                  id: title,
                  deleted: time,
                  location: "Studio North",
                })),
              };
            document.body.dataset.mutation = args.request;
          },
        };
      },
    });
  });
  await page.addInitScript(canvasFixture, { count: 1, pitch: 400 });
  await page.goto("/");
  await page.getByText("Settings", { exact: true }).click();
  await page
    .getByRole("button", { name: "Backups, history and trash" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Data recovery" });
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  await expect(dialog).toContainText("unencrypted");
  // Guard against the global square swatch button rule in fieldsets.
  const choose = button("Choose folder");
  await expect(choose).toBeVisible();
  expect(await choose.evaluate((el) => el.clientWidth > el.clientHeight)).toBe(
    true,
  );
  await button("Backups").press("ArrowRight");
  await expect(button("Version history")).toBeFocused();
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("vkm-command", { detail: "openPackage" }),
    ),
  );
  await expect(
    page.getByRole("dialog", { name: "Import and export" }),
  ).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await button("Inspect and verify").click();
  await expect(dialog).toContainText("Studio North");
  const replacement = button("Stage replacement");
  await expect(replacement).toBeDisabled();
  await dialog.getByLabel("Type RESTORE to confirm").fill("RESTORE");
  await replacement.click();
  await button("Cancel pending restore").click();
  await expect(dialog).toContainText("Restore cancelled.");
  await button("Version history").click();
  await button("View history").click();
  await button("Preview").click();
  await expect(dialog).toContainText("Two placements");
  await button("Restore version").click();
  await button("Cancel").click();
  await button("Trash").click();
  await dialog.getByLabel(/Rain/).check();
  await dialog.getByLabel(/Snow/).check();
  await button("Delete forever").click();
  await expect(page.locator("body")).not.toHaveAttribute("data-mutation");
  await button("Cancel").click();
  await button("Restore selected (2)").click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-mutation",
    JSON.stringify({ op: "restore", ids: ["Rain", "Snow"] }),
  );
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "Backups, history and trash" }),
  ).toBeFocused();
});
