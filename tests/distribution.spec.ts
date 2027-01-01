import { test, expect } from "@playwright/test";
import { canvasFixture } from "./canvasFixture";

// Renderer simulation only. Rust tests talk to a separate loopback process.
test("license controls, interrupted transfer, and explicit installation", async ({
  page,
}) => {
  await page.addInitScript(() => {
    type Port = {
      invoke: (cmd: string, args: { request: string }) => Promise<unknown>;
    };
    let internal: Port;
    let state = "inactive",
      automatic = false,
      ready = false,
      attempt = 0;
    let available: unknown;
    let interrupt: ((reason: string) => void) | undefined;
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => internal,
      set(value: Port) {
        const original = value.invoke.bind(value);
        internal = {
          ...value,
          async invoke(cmd, args) {
            if (cmd === "index_next") return { failed: false };
            if (cmd !== "distribution") return original(cmd, args);
            const r = JSON.parse(args.request);
            switch (r.op) {
              case "status":
                return {
                  version: "0.1.0",
                  build: "commercial",
                  target: "windows-x86_64",
                  state,
                  automatic,
                  ready,
                  available,
                  expires: 2e9,
                  last: 0,
                };
              case "activate":
                state = "expired";
                break;
              case "refresh":
                state = "active";
                break;
              case "automatic":
                automatic = r.enabled;
                break;
              case "check":
                available = {
                  version: "0.2.0",
                  notes: "<b>News</b>",
                  size: 1000,
                  schema: 14,
                };
                break;
              case "download":
                if (++attempt === 1)
                  return new Promise((_, reject) => {
                    interrupt = reject;
                  });
                if (attempt === 2) throw "interrupted";
                ready = true;
                break;
              case "progress":
                return { total: 1000, received: 10 };
              case "cancel":
                interrupt?.("cancelled");
                break;
              case "install":
                document.body.dataset.confirmed = r.confirm;
                throw "recovery";
              case "deactivate":
                state = "inactive";
                available = undefined;
                ready = false;
                break;
              default:
                throw "invalid";
            }
          },
        };
      },
    });
  });
  await page.addInitScript(canvasFixture, { count: 1, pitch: 400 });
  await page.goto("/");
  await page.getByText("Settings", { exact: true }).click();
  await page.getByRole("button", { name: "License and updates" }).click();
  const dialog = page.getByRole("dialog", { name: "License and updates" });
  const click = (name: string) =>
    dialog.getByRole("button", { name, exact: true }).click();
  await dialog.getByLabel("Abu Store purchase code").fill("A".repeat(32));
  await click("Activate");
  await expect(dialog).toContainText("Offline authorization expired");
  await click("Refresh license");
  await dialog.getByRole("checkbox").check();
  await click("Check for updates");
  await expect(dialog).toContainText("<b>News</b>");
  await click("Download update");
  await click("Cancel download");
  await expect(dialog).toContainText("Download cancelled");
  await click("Download update");
  await expect(dialog).toContainText("Download interrupted");
  await click("Download update");
  await click("Install and restart");
  await expect(page.locator("body")).not.toHaveAttribute("data-confirmed");
  await click("Confirm install and restart");
  await expect(page.locator("body")).toHaveAttribute("data-confirmed", "0.2.0");
  await expect(dialog).toContainText("Resolve pending recovery");
  await click("Deactivate");
  await click("Confirm deactivate");
  await expect(dialog.getByLabel("Abu Store purchase code")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
});
