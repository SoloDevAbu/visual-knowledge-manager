import { expect, test } from "@playwright/test";

// Browser simulation only. Native shortcut dispatch and window lifetime are
// exercised separately with the release binary in benchmarks/capture.py.
test.use({ viewport: { width: 510, height: 490 } });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let count = 0;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        readText: async () => {
          sessionStorage.setItem("reads", String(++count));
          if (count > 1) throw new Error("blocked");
          return "https://example.org/research";
        },
      },
    });
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        invoke: async (
          cmd: string,
          payload: {
            workspace?: string;
            request?: string;
            token?: string;
            open?: boolean;
          },
        ) => {
          if (cmd === "capture_targets") {
            const selected = payload.workspace ?? "lab";
            return {
              selected,
              workspaces: [
                { id: "lab", name: "Research lab" },
                { id: "home", name: "Home" },
              ],
              boards:
                selected === "lab"
                  ? [{ id: "board", name: "Field notes" }]
                  : [],
              tags:
                selected === "lab" ? [{ id: "tag", name: "Follow up" }] : [],
              last: { workspace: "lab", board: "board" },
            };
          }
          if (cmd === "capture_control" && payload.open === false)
            return sessionStorage.setItem("hidden", "true");
          if (cmd === "capture_pick")
            return { name: "sample.pdf", token: "from-picker" };
          if (cmd === "capture_save") {
            const calls = JSON.parse(sessionStorage.getItem("calls") ?? "[]");
            calls.push({
              input: JSON.parse(payload.request!),
              token: payload.token,
            });
            sessionStorage.setItem("calls", JSON.stringify(calls));
            if (sessionStorage.getItem("fail")) throw "busy";
            return;
          }
          throw new Error(cmd);
        },
      },
    });
  });
  await page.goto("/capture.html");
  await expect(page.getByLabel("Destination")).toHaveValue("board");
  await page.context().setOffline(true);
});

test("explicit paste, guarded retry and clipboard fallback", async ({
  page,
}) => {
  expect(await page.evaluate(() => sessionStorage.getItem("reads"))).toBeNull();
  await page.getByLabel("Add tag").selectOption("tag");
  await page.getByRole("button", { name: "Paste" }).click();
  await expect(page.getByRole("button", { name: "Link" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByLabel("Title").fill("Reference library");
  if (process.env.CAPTURE_SCREENSHOT)
    await page.screenshot({ path: process.env.CAPTURE_SCREENSHOT });
  await page.evaluate(() => sessionStorage.setItem("fail", "1"));
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("alert")).toContainText("Could not save");
  await expect(page.getByLabel("Content")).toHaveValue(
    "https://example.org/research",
  );
  await page.evaluate(() => sessionStorage.removeItem("fail"));
  await page.keyboard.press("Control+Enter");
  await expect(page.getByLabel("Content")).toHaveValue("");
  const calls = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("calls")!),
  );
  expect(calls[0]).toEqual(calls[1]);
  expect(calls[1]).toEqual({
    token: null,
    input: {
      id: expect.stringMatching(/^[a-f0-9]{32}$/),
      kind: "bookmark",
      workspace: "lab",
      board: "board",
      title: "Reference library",
      body: "https://example.org/research",
      tags: ["tag"],
    },
  });
  await page.evaluate(() => window.dispatchEvent(new Event("capture-show")));
  await page.getByRole("button", { name: "Paste" }).click();
  await expect(page.getByRole("alert")).toContainText("Copy selected text");
  expect(await page.evaluate(() => sessionStorage.getItem("reads"))).toBe("2");
});

test("workspace changes reset board and tags, file drops only use a ticket", async ({
  page,
}) => {
  await page.getByLabel("Add tag").selectOption("tag");
  await page.getByLabel("Workspace").selectOption("home");
  await expect(page.getByLabel("Destination")).toHaveValue("");
  await expect(page.getByLabel("Add tag")).toBeDisabled();
  await page.getByRole("button", { name: "File", exact: true }).click();
  await expect(page.getByText(/sample.pdf/)).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("capture-file", {
        detail: { name: "summary.txt", token: "from-drop" },
      }),
    );
    // Save in the same task, without waiting for a browser rendering opportunity.
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }),
    );
  });
  await expect(page.getByLabel("Content")).toBeVisible();
  const calls = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("calls")!),
  );
  expect(calls).toEqual([
    {
      token: "from-drop",
      input: {
        id: expect.any(String),
        kind: "file",
        workspace: "home",
        board: null,
        title: "",
        body: "",
        tags: [],
      },
    },
  ]);
});

test("text validation, IME and explicit discard protect a draft", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.getByLabel("Content").fill("idea");
  await page.evaluate(() =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        isComposing: true,
      }),
    ),
  );
  await page.getByLabel("Title").fill("λ".repeat(129));
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("alert")).toContainText("256 bytes");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByLabel("Content")).toHaveValue("idea");
  expect(await page.evaluate(() => sessionStorage.getItem("calls"))).toBeNull();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Content")).toHaveValue("");
  expect(await page.evaluate(() => sessionStorage.getItem("hidden"))).toBe(
    "true",
  );
});

test("an empty reopened window tolerates lost Escape keyup", async ({
  page,
}) => {
  const repeated = () =>
    page.evaluate(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", repeat: true }),
      ),
    );
  await repeated();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("hidden")))
    .toBe("true");
  await page.evaluate(() => {
    sessionStorage.removeItem("hidden");
    window.dispatchEvent(new Event("capture-show"));
  });
  await page.getByLabel("Content").fill("Keep this");
  await page.keyboard.press("Escape");
  await repeated();
  await expect(page.getByLabel("Content")).toHaveValue("Keep this");
  await expect(page.getByRole("button", { name: "Discard" })).toBeVisible();
});

test("repeated native close requests cannot discard a draft", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("main")).toHaveAttribute("data-theme", "dark");
  const body = page.getByLabel("Content");
  await body.fill("Keep this draft");
  const quit = () =>
    page.evaluate(() => window.dispatchEvent(new Event("vkm-dismiss")));
  await quit();
  const keep = page.getByRole("button", { name: "Keep editing" });
  await expect(keep).toBeFocused();
  await quit();
  await expect(body).toHaveValue("Keep this draft");
  expect(
    await page.evaluate(() => sessionStorage.getItem("hidden")),
  ).toBeNull();
  await keep.click();
  await expect(body).toBeFocused();
});

test("native dismissal waits for save, failed edits remain retryable", async ({
  page,
}) => {
  await page.evaluate(() => {
    const bridge = Reflect.get(window, "__TAURI_INTERNALS__");
    const invoke = bridge.invoke;
    bridge.invoke = (cmd: string, payload: unknown) => {
      if (cmd !== "capture_save") return invoke(cmd, payload);
      return new Promise((_, reject) =>
        window.addEventListener("reject-save", () => reject("busy"), {
          once: true,
        }),
      );
    };
  });
  await page.getByLabel("Content").fill("Field note");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByLabel("Dismiss")).toBeDisabled();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("vkm-dismiss"));
    window.dispatchEvent(new Event("reject-save"));
  });
  await expect(page.getByRole("alert")).toContainText("Could not save");
  await expect(page.getByLabel("Content")).toHaveValue("Field note");
  expect(
    await page.evaluate(() => sessionStorage.getItem("hidden")),
  ).toBeNull();
});

test.describe("small high-DPI capture", () => {
  test.use({ deviceScaleFactor: 2, viewport: { width: 420, height: 420 } });
  test("long Unicode filenames wrap and Save remains reachable", async ({
    page,
  }) => {
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("capture-file", {
          detail: { name: "資料".repeat(39) + ".pdf", token: "ticket" },
        }),
      ),
    );
    const file = page.getByRole("button", { name: /資料/ });
    await expect(file).toBeVisible();
    expect(
      await page
        .locator("main")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.getByRole("button", { name: /Save/ }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Content")).toBeVisible();
  });
});

test("URL paste cannot reclaim focus from an immediate title edit", async ({
  page,
}) => {
  // Move to Title as soon as the pasted URL is recognized, before the next paint.
  await page.evaluate(() => {
    const title = document.querySelector<HTMLInputElement>(
      'input[aria-label="Title"]',
    )!;
    const link = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Link",
    )!;
    const observer = new MutationObserver(() => {
      if (
        link.getAttribute("aria-pressed") === "true" &&
        !title.matches(":disabled")
      ) {
        observer.disconnect();
        title.focus();
      }
    });
    observer.observe(document.body, { attributes: true, subtree: true });
  });
  await page.getByRole("button", { name: "Paste" }).click();
  await expect(page.getByLabel("Content")).toHaveValue(
    "https://example.org/research",
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await page.keyboard.type("Research");
  await expect(page.getByLabel("Title")).toHaveValue("Research", {
    timeout: 1000,
  });
  await expect(page.getByLabel("Content")).toHaveValue(
    "https://example.org/research",
  );
});
