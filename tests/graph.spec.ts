import { test, expect, type Page } from "@playwright/test";
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function setup(p: Page) {
  await p.goto("/");
  await p.getByRole("textbox").fill("Fieldwork");
  await button(p, "Create workspace").click();
  await button(p, "New board").click();
  const field = p.getByRole("dialog").getByRole("textbox");
  await field.fill("Observations");
  await field.press("Enter");
  const surface = p.locator(".surface");
  await expect(p.locator(".wire-menu")).toBeVisible();
  for (const [x, y, title] of [
    [190, 165, "Tidal rhythms"],
    [650, 165, "Moon phases"],
    [380, 393, "Spring tides"],
  ] as const) {
    await surface.dblclick({ position: { x, y } });
    await p.getByLabel("Title", { exact: true }).fill(title);
    await p.getByLabel("Card text").fill("Observations from the coast");
    await button(p, "Add card").click();
    await expect(p.getByRole("dialog")).toHaveCount(0);
  }
  return surface;
}
test("connect, style, undo, redo and navigate the offline session graph", async ({
  page: p,
}) => {
  const surface = await setup(p);
  await button(p, "Connect card").dragTo(surface, {
    targetPosition: { x: 190, y: 165 },
  });
  await expect(surface).toHaveAttribute("data-edits", "4");
  await expect(p.locator("[data-wires]")).toHaveAttribute("data-wires", "1");
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-edits", "5");
  await expect(p.locator("[data-wires]")).toHaveAttribute("data-wires", "0");
  await surface.press("Control+Shift+z");
  await expect(surface).toHaveAttribute("data-edits", "6");
  await expect(p.locator("[data-wires]")).toHaveAttribute("data-wires", "1");
  await p.locator(".wire-menu").click();
  await p.getByLabel("Visible connections").selectOption({ index: 1 });
  await p.getByLabel("Label", { exact: true }).fill("Amplifies");
  await p.getByRole("combobox", { name: "Path" }).selectOption("1");
  await p.getByLabel("Bidirectional").check();
  await button(p, "Save changes").click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await button(p, "Knowledge graph").click();
  await expect(p.getByLabel("Graph view")).toHaveAttribute(
    "data-layout",
    /^\d/,
  );
  await expect(p.getByText("3 items · 1 links")).toBeVisible();
  await p.getByLabel("Graph item").selectOption({ label: "Spring tides" });
  await expect(p.getByText("Incoming · 1")).toBeVisible();
  await button(p, "Neighborhood").click();
  await expect(p.getByText("2 items · 1 links")).toBeVisible();
  await p.getByRole("button", { name: /Observations ·/ }).click();
  await expect(p.locator(".network-dialog")).toHaveCount(0);
  await expect(surface).toHaveAttribute("data-selected", "1");
});
test("link without a visual, use filters, then release the graph worker", async ({
  page: p,
}) => {
  const surface = await setup(p);
  await button(p, "Knowledge graph").click();
  const item = p.getByLabel("Graph item");
  await item.selectOption({ label: "Moon phases" });
  await button(p, "Link to another item").click();
  await item.selectOption({ label: "Tidal rhythms" });
  await button(p, "Link here").click();
  await expect(p.getByText("Incoming · 1")).toBeVisible();
  await p.getByLabel("Relationship type").selectOption("mention");
  await expect(p.getByText("3 items · 0 links")).toBeVisible();
  await p.getByLabel("Layout", { exact: true }).selectOption("grid");
  await p.getByLabel("Graph view").press("Escape");
  await expect.poll(() => p.workers().length).toBe(0);
  await expect(p.locator(".network-dialog")).toHaveCount(0);
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-edits", "5");
  await button(p, "Knowledge graph").click();
  await expect(p.getByText("3 items · 0 links")).toBeVisible();
  await button(p, "Close graph").click();
  await expect.poll(() => p.workers().length).toBe(0);
});

test("graph arrows start at the boundary and filters clear hidden selection", async ({
  page: p,
}) => {
  await setup(p);
  await button(p, "Knowledge graph").click();
  const view = p.getByLabel("Graph view");
  await expect(view).toHaveAttribute("data-layout", /^\d/);
  const item = p.getByLabel("Graph item");
  const first = await item.locator("option").nth(1).getAttribute("value");
  await view.press("ArrowRight");
  await expect(item).toHaveValue(first!, { timeout: 2000 });
  await p.getByLabel("Content type").selectOption("file");
  await expect(p.getByText("No items in this view")).toBeVisible();
  await expect(p.locator(".graph-panel h2")).toHaveText(
    "Explore your workspace",
  );
  await expect(button(p, "Neighborhood")).toBeDisabled();
});
