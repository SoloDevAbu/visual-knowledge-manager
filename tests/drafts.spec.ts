import { test, expect } from "@playwright/test";
import { canvasFixture } from "./canvasFixture";

// Simulated native persistence survives a renderer restart. Rust tests cover
// actual directory isolation, atomic compare-and-swap and document validation.
test("quick capture recovery requires consent and preserves the retry identity", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(cmd: string, args: { request: string }) {
          if (cmd === "capture_targets")
            return {
              selected: "lab",
              workspaces: [{ id: "lab", name: "Lab" }],
              boards: [],
              tags: [],
              last: null,
            };
          if (cmd === "draft_checkpoint") {
            const r = JSON.parse(args.request);
            if (r.target !== null) throw Error("Unexpected note target");
            if (r.op === "read")
              return JSON.parse(sessionStorage.getItem("pending") ?? "null");
            if (r.op === "write") {
              sessionStorage.setItem(
                "pending",
                JSON.stringify({ token: [1], draft: r.draft }),
              );
              return [1];
            }
            if (r.op === "clear" && r.expected[0] === 1)
              sessionStorage.removeItem("pending");
            return;
          }
          if (cmd === "capture_save")
            sessionStorage.setItem("submitted", args.request);
          if (cmd === "capture_control")
            sessionStorage.setItem("closed", "yes");
        },
      },
    });
  });
  await page.goto("/capture.html");
  const content = page.getByLabel("Content");
  await content.fill("Weather observations");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("pending")))
    .toContain("Weather observations");
  const id = await page.evaluate(
    () => JSON.parse(sessionStorage.getItem("pending")!).draft.id,
  );
  await page.reload();
  await expect(
    page.getByRole("dialog", { name: "Unfinished capture" }),
  ).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("vkm-dismiss")));
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(
    await page.evaluate(() => sessionStorage.getItem("closed")),
  ).toBeNull();
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("capture-file", {
        detail: { token: "test", name: "Local file" },
      }),
    ),
  );
  await expect(content).toHaveValue("");
  await page.getByRole("button", { name: "Recover text" }).click();
  await expect(content).toHaveValue("Weather observations");
  await page.keyboard.press("Control+Enter");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("closed")))
    .toBe("yes");
  expect(
    await page.evaluate(() => sessionStorage.getItem("pending")),
  ).toBeNull();
  expect(
    await page.evaluate(() => JSON.parse(sessionStorage.getItem("submitted")!)),
  ).toMatchObject({ id, body: "Weather observations" });
});

test("a failed note write survives restart and recovers as a new item", async ({
  page,
}) => {
  await page.addInitScript(canvasFixture, {
    count: 100,
    pitch: 150,
    editing: true,
  });
  await page.addInitScript(() => {
    window.addEventListener("DOMContentLoaded", () => {
      const port = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (
              cmd: string,
              args: { request: string },
            ) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = port.invoke;
      port.invoke = async (cmd, args) => {
        if (cmd === "draft_checkpoint") {
          const r = JSON.parse(args.request);
          const key = JSON.stringify(r.target);
          if (r.op === "read")
            return JSON.parse(sessionStorage.getItem(key) ?? "null");
          if (r.op === "write") {
            sessionStorage.setItem(
              key,
              JSON.stringify({ token: [1], draft: r.draft }),
            );
            sessionStorage.setItem("before", r.target.item);
            return [1];
          }
          if (r.op === "clear") {
            sessionStorage.removeItem(key);
            sessionStorage.setItem("cleared", "yes");
          }
          return;
        }
        if (cmd === "storage") {
          const r = JSON.parse(args.request);
          if (r.op === "stack") return [];
          if (r.op === "edit") {
            const e = r.gesture.edits[0];
            if (e.revision) throw "conflict";
            sessionStorage.setItem("copy", JSON.stringify(e));
            return null;
          }
        }
        return invoke(cmd, args);
      };
    });
  });
  async function open() {
    const area = page.locator(".surface");
    await expect(area).toHaveAttribute("data-visible", /^[1-9]/);
    const r = (await area.boundingBox())!;
    await page.mouse.click(r.x + r.width / 2 + 30, r.y + r.height / 2 + 30);
    await expect(area).toHaveAttribute("data-selected", "1");
    await area.press("Enter");
  }
  await page.goto("/");
  await open();
  const text = page.getByLabel("Card text");
  await text.fill("Keep these observations");
  await expect(page.locator(".note-footer")).toContainText("Save failed");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("before")))
    .not.toBeNull();
  await page.reload();
  await open();
  await page.getByRole("button", { name: "Recover a copy" }).click();
  await expect(text).toHaveText("Keep these observations");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("cleared")))
    .toBe("yes");
  const copy = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("copy")!),
  );
  expect(copy.item).not.toBe(
    await page.evaluate(() => sessionStorage.getItem("before")),
  );
  expect(copy.card.document.content[0].content[0].text).toBe(
    "Keep these observations",
  );
});

test("late capture recovery preserves new typing and offers the older draft on warm reopen", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const pending = {
      token: [1],
      draft: {
        kind: "capture",
        mode: "note",
        id: "1".repeat(32),
        body: "Older checkpoint",
        title: "",
      },
    };
    let cold = true;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(cmd: string, args: { request: string }) {
          if (cmd === "capture_targets")
            return {
              selected: "lab",
              workspaces: [{ id: "lab", name: "Lab" }],
              boards: [],
              tags: [],
              last: null,
            };
          if (cmd === "draft_checkpoint") {
            const r = JSON.parse(args.request);
            if (r.op !== "read") {
              sessionStorage.setItem("unexpected", r.op);
              return;
            }
            if (cold) {
              cold = false;
              await new Promise((resolve) =>
                window.addEventListener("resume-read", resolve, { once: true }),
              );
            }
            return pending;
          }
          if (cmd === "capture_control") sessionStorage.setItem("closed", "1");
        },
      },
    });
  });
  await page.goto("/capture.html");
  const content = page.getByLabel("Content");
  await content.fill("New thought");
  await page.evaluate(() => window.dispatchEvent(new Event("resume-read")));
  await expect(page.getByText(/earlier draft/i)).toBeVisible({ timeout: 2500 });
  await expect(content).toHaveValue("New thought");
  await page.keyboard.press("Control+Enter");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("closed")))
    .toBe("1");
  await page.evaluate(() => window.dispatchEvent(new Event("capture-show")));
  await expect(page.getByRole("dialog")).toContainText("Older checkpoint");
  await page.evaluate(() => sessionStorage.removeItem("closed"));
  await page.getByText("Later", { exact: true }).click();
  await page.keyboard.press("Escape");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("closed")))
    .toBe("1");
  expect(
    await page.evaluate(() => sessionStorage.getItem("unexpected")),
  ).toBeNull();
});
