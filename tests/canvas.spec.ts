import { test, expect } from "@playwright/test";
import { canvasFixture } from "./canvasFixture";

test("loads lazily, navigates offline and keeps separate board views", async ({
  page,
  context,
}) => {
  const scripts: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/start-")) scripts.push(r.url());
  });
  await page.goto("/");
  await page.getByRole("textbox").fill("North");
  await page.getByRole("button", { name: "Create workspace" }).click();
  const create = async (name: string) => {
    await page.getByRole("button", { name: "New board", exact: true }).click();
    const input = page.getByRole("dialog").getByRole("textbox");
    await input.fill(name);
    await input.press("Enter");
    await expect(page.locator("h1")).toHaveText(name);
    await expect(page.locator(".surface")).toHaveAttribute("data-frame", /\d+/);
  };
  await expect(page.locator("h1")).toHaveText("Overview");
  expect(scripts).toHaveLength(0);
  await create("Plan");
  expect(scripts).toHaveLength(1);
  await context.setOffline(true);
  const area = page.locator(".surface");
  const zoom = page.locator(".percentage");
  const position = () => area.evaluate((n) => n.style.backgroundPosition);
  const start = await position();
  await area.hover();
  await page.mouse.wheel(0, -100);
  await expect(zoom).toHaveText("122%");
  await area.dispatchEvent("wheel", {
    deltaY: -10,
    ctrlKey: true,
    clientX: 450,
    clientY: 310,
  });
  await expect(zoom).toHaveText("135%");
  await area.press("0");
  await expect(zoom).toHaveText("100%");
  await area.dispatchEvent("wheel", { deltaX: 6, deltaY: 7 });
  await expect.poll(position).not.toBe(start);
  for (const button of ["middle", "left"] as const) {
    await area.press("0");
    await expect.poll(position).toBe(start);
    await area.hover();
    await page.keyboard.down("Space");
    await page.mouse.down({ button });
    await page.mouse.move(550, 310);
    await page.mouse.up({ button });
    await page.keyboard.up("Space");
    await expect.poll(position).not.toBe(start);
  }
  await area.press("ArrowLeft");
  await area.press("g");
  await expect(area).toHaveAttribute("data-grid", "false");
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(zoom).toHaveText("125%");
  await create("Other");
  await expect(zoom).toHaveText("100%");
  await expect(area).toHaveAttribute("data-grid", "true");
  await page.getByRole("button", { name: "Overview" }).click();
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(zoom).toHaveText("125%");
  await expect(area).toHaveAttribute("data-grid", "false");
  await area.press("f");
  await expect(zoom).toHaveText("100%");
});

test("software fallback culls, fits, resizes and sleeps when idle", async ({
  page,
}) => {
  await page.addInitScript(canvasFixture, {
    count: 1000,
    pitch: 60,
    software: true,
    offset: 1e11,
  });
  await page.goto("/");
  const canvas = page.locator(".drawing canvas");
  await expect(page.locator(".drawing")).toHaveAttribute("data-renderer", "2d");
  const before = await canvas.evaluate((n: HTMLCanvasElement) => n.width);
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect
    .poll(() => canvas.evaluate((n: HTMLCanvasElement) => n.width))
    .toBeGreaterThan(before);
  await page.setViewportSize({ width: 760, height: 550 });
  await expect
    .poll(() => canvas.evaluate((n: HTMLCanvasElement) => n.width))
    .toBeLessThan(before);
  await page.getByRole("button", { name: "Fit to content" }).click();
  const surface = page.locator(".surface");
  await expect(surface).toHaveAttribute("data-visible", "1000");
  expect(
    await canvas.evaluate((n: HTMLCanvasElement) =>
      n
        .getContext("2d")!
        .getImageData(0, 0, n.width, n.height)
        .data.some((v) => v > 0),
    ),
  ).toBe(true);
  const frame = await surface.getAttribute("data-frame");
  await page.waitForTimeout(350);
  await expect(surface).toHaveAttribute("data-frame", frame!);
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await page.getByRole("button", { name: "Overview" }).click();
  await expect(canvas).toHaveCount(0);
});
test("WebGL2 draws an indexed batch and recovers after context loss", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    const allocate = gl.bufferData;
    Object.defineProperty(gl, "bufferData", {
      value: function (...args: unknown[]) {
        if (args[0] === gl.ARRAY_BUFFER) {
          document.documentElement.dataset.allocation = String(args[1]);
          document.documentElement.dataset.growth = String(
            1 + Number(document.documentElement.dataset.growth ?? 0),
          );
        }
        return Reflect.apply(allocate, this, args);
      },
    });
  });
  await page.addInitScript(canvasFixture, { count: 1000, pitch: 40 });
  await page.goto("/");
  const drawing = page.locator(".drawing");
  await expect(drawing).toHaveAttribute("data-renderer", /2d|webgl2/);
  const supported = await page.evaluate(
    () =>
      !!document
        .createElement("canvas")
        .getContext("webgl2")
        ?.getExtension("WEBGL_lose_context"),
  );
  test.skip(!supported, "WebGL2 loss extension unavailable");
  await expect(drawing).toHaveAttribute("data-renderer", "webgl2");
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-allocation", /^[1-9]/);
  expect(Number(await root.getAttribute("data-allocation"))).toBeLessThan(
    12000 * 80,
  );
  const surface = page.locator(".surface");
  await expect(surface).toHaveAttribute("data-visible", /^[1-9]\d{2}$/);
  // Zooming in after the window fills cannot require a larger vertex slab.
  await page.waitForTimeout(250);
  const growth = await root.getAttribute("data-growth");
  const frames = await surface.getAttribute("data-frame");
  await surface.press("+");
  await expect(surface).not.toHaveAttribute("data-frame", frames!);
  const percentage = page.locator(".percentage");
  await expect(percentage).toHaveText("125%");
  await expect(root).toHaveAttribute("data-growth", growth!);
  const handle = await drawing.locator("canvas").elementHandle();
  const ext = await handle!.evaluateHandle((n: HTMLCanvasElement) => {
    const gl = n.getContext("webgl2")!;
    if (gl.getError() !== gl.NO_ERROR) throw Error("GL draw error");
    return gl.getExtension("WEBGL_lose_context")!;
  });
  await ext.evaluate((e) => e.loseContext());
  await expect(drawing).toHaveAttribute("data-renderer", "2d");
  await page.locator(".surface").press("+");
  // A second zoom multiplies 125% by 1.25. Wait for the fallback frame.
  await expect(percentage).toHaveText("156%");
  await ext.evaluate((e) => e.restoreContext());
  await expect(drawing).toHaveAttribute("data-renderer", "webgl2");
  await expect(percentage).toHaveText("156%");
  await page.getByRole("button", { name: "Overview" }).click();
  await expect
    .poll(() =>
      handle!.evaluate((n: HTMLCanvasElement) =>
        n.getContext("webgl2")!.isContextLost(),
      ),
    )
    .toBe(true);
});

test("camera conflicts are visible and reload restores the acknowledged view", async ({
  page,
}) => {
  await page.addInitScript(canvasFixture, { count: 0, pitch: 60 });
  await page.addInitScript(() => {
    // Wrap the bridge after both initialization scripts have run.
    window.addEventListener("DOMContentLoaded", () => {
      const bridge = (
        globalThis as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (
              cmd: string,
              args: { request: string },
            ) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = bridge.invoke;
      bridge.invoke = async (cmd, args) => {
        if (cmd === "storage" && JSON.parse(args.request).op === "saveCamera")
          throw "conflict";
        return invoke(cmd, args);
      };
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Changes were made elsewhere",
  );
  await page.getByRole("button", { name: "Reload view" }).click();
  await expect(page.locator(".percentage")).toHaveText("100%");
  await expect(page.getByRole("alert")).toHaveCount(0);
});
