import { test, expect, type Page, type Locator } from "@playwright/test";
import { filesFixture } from "./filesFixture";
import { previews } from "./previewFixture";
import { annotationFixture } from "./annotationFixture";
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function start(p: Page, name: string) {
  await p.addInitScript(filesFixture, 2);
  await p.addInitScript(() =>
    Reflect.set(window, "__VKM_ADVANCED_TEST__", true),
  );
  await p.goto("/");
  await p.evaluate(previews, {});
  await p.evaluate(annotationFixture, 0);
  await button(p, "Assets").click();
  await p.getByText(name).click();
  await button(p, "Annotate").click();
}
async function draw(p: Page, layer: Locator) {
  await expect(layer).toBeVisible();
  const box = (await layer.boundingBox())!;
  await p.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25);
  await p.mouse.down();
  await p.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.65, {
    steps: 7,
  });
  await p.mouse.up();
}
test("image marks survive rotation and reopening, erase, undo and toggle", async ({
  page: p,
}) => {
  await start(p, "North inlet.jpg");
  const layer = p.getByLabel("Image annotations");
  await p.getByLabel("Annotation tool").selectOption("rect");
  await draw(p, layer);
  await expect(layer).toHaveAttribute("data-count", "1");
  await button(p, "Rotate clockwise").click();
  await p.getByLabel("Annotation tool").selectOption("erase");
  await expect(layer).toBeVisible();
  const box = (await layer.boundingBox())!;
  await p.mouse.click(box.x + 0.66 * box.width, box.y + box.height * 0.32);
  await expect(layer).toHaveAttribute("data-count", "0");
  await button(p, "Undo mark").click();
  await expect(layer).toHaveAttribute("data-count", "1");
  await button(p, "Hide marks").click();
  await expect(layer).toHaveCount(0);
  await button(p, "Close preview").click();
  await p.getByText("North inlet.jpg").click();
  await expect(layer).toHaveAttribute("data-count", "1");
});
test("annotation history spans virtualized PDF pages without affecting originals", async ({
  page: p,
}) => {
  await start(p, "Survey notes.pdf");
  const first = p.getByLabel("Annotations on page 1", { exact: true });
  await draw(p, first);
  await expect(first).toHaveAttribute("data-count", "1");
  const go = async (n: number) => {
    const field = p.getByLabel("Page number");
    await field.fill(String(n));
    await field.press("Enter");
  };
  await go(300);
  const last = p.getByLabel("Annotations on page 300");
  await expect(last).toHaveAttribute("data-count", "0");
  await expect(first).toHaveCount(0);
  await p.getByLabel("Annotation tool").selectOption("highlighter");
  await draw(p, last);
  await expect(last).toHaveAttribute("data-count", "1");
  await button(p, "Undo mark").click();
  await expect(last).toHaveAttribute("data-count", "0");
  await button(p, "Redo mark").click();
  await expect(last).toHaveAttribute("data-count", "1");
  await button(p, "Rotate clockwise").click();
  await expect(last).toBeVisible();
  await go(1);
  await expect(first).toHaveAttribute("data-count", "1");
  await button(p, "Close preview").click();
  await expect(p.locator(".markup-layer")).toHaveCount(0);
});
