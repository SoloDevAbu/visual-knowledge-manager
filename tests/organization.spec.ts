import { expect, test, type Page } from "@playwright/test";

const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function setup(p: Page) {
  await p.goto("/");
  await p.getByRole("textbox").fill("Studio");
  await button(p, "Create workspace").click();
  await button(p, "New board").click();
  const field = p.getByRole("dialog").getByRole("textbox");
  await field.fill("Expedition");
  await field.press("Enter");
  const surface = p.locator(".surface");
  await button(p, "Frames and layouts").waitFor();
  return surface;
}
async function note(p: Page, x: number, title: string, text: string) {
  await p.locator(".surface").dblclick({ position: { x, y: 210 } });
  await p.getByLabel("Title", { exact: true }).fill(title);
  await p.getByLabel("Card text").fill(text);
  await button(p, "Add card").click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
}
async function wrap(p: Page, name: string, kind = "frame") {
  await button(p, "Frames and layouts").click();
  await p.getByLabel("Container type").selectOption(kind);
  await p.getByLabel("Container name").fill(name);
  await button(p, "Wrap selection").click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
}
async function organize(p: Page, action: string) {
  await button(p, "Frames and layouts").click();
  await button(p, action).click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
}
test("nested frames retain hidden contents on undo, duplicate and dissolve", async ({
  page: p,
}) => {
  const surface = await setup(p);
  await note(p, 320, "River mouth", "Compare sediment cores.");
  await wrap(p, "Watershed", "group");
  await wrap(p, "Field samples");
  await expect(surface).toHaveAttribute("data-selected", "3");
  await organize(p, "Collapse");
  await expect(surface).toHaveAttribute("data-visible", "1");
  await organize(p, "Expand");
  await expect(surface).toHaveAttribute("data-visible", "3");
  await organize(p, "Lock selection");
  await organize(p, "Unlock selection");
  await surface.press("Control+d");
  await expect(surface).toHaveAttribute("data-visible", "6");
  await button(p, "Frames and layouts").click();
  const names = p.getByLabel("Manage container").locator("option");
  await expect(names).toHaveText([
    "Field samples · frame",
    "Watershed · group",
  ]);
  await button(p, "Collapse").click();
  await expect(surface).toHaveAttribute("data-visible", "4");
  await organize(p, "Expand");
  await expect(surface).toHaveAttribute("data-visible", "6");
  await organize(p, "Dissolve");
  await expect(surface).toHaveAttribute("data-visible", "5");
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-visible", "6");
  await surface.press("Control+Shift+z");
  await expect(surface).toHaveAttribute("data-visible", "5");
});
test("apply a worker layout, undo, navigate on the minimap and present ordered frames", async ({
  page: p,
}) => {
  const surface = await setup(p);
  await note(p, 240, "First light", "Survey the estuary at sunrise.");
  await wrap(p, "Morning survey");
  await note(p, 650, "Low tide", "Collect samples along the shore.");
  await wrap(p, "Shoreline survey");
  await surface.press("Control+a");
  await expect(surface).toHaveAttribute("data-selected", "4");
  await button(p, "Frames and layouts").click();
  await button(p, "Arrange").click();
  await p.getByLabel("Layout", { exact: true }).selectOption("vertical");
  await button(p, "Apply layout").click();
  await expect(surface).toHaveAttribute("data-edits", "5");
  await expect.poll(() => p.workers().length).toBe(0);
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-edits", "6");
  await surface.press("Escape");
  await button(p, "Frames and layouts").click();
  await button(p, "Navigate").click();
  await button(p, "Show minimap").click();
  const minimap = p.getByLabel("Board minimap");
  await expect(minimap).toBeVisible();
  if (process.env.ORG_SCREENSHOTS)
    await p.screenshot({ path: "docs/screenshots/frames.png" });
  await minimap.press("ArrowRight");
  await minimap.press("Escape");
  await expect(minimap).toHaveCount(0);
  await button(p, "Frames and layouts").click();
  await button(p, "Navigate").click();
  await button(p, "Present frames").click();
  await expect(p.getByText("1 / 2 · Morning survey")).toBeVisible();
  await button(p, "Next frame").click();
  await expect(p.getByText("2 / 2 · Shoreline survey")).toBeVisible();
  await p.keyboard.press("Escape");
  await expect(p.getByRole("dialog")).toHaveCount(0);
});
