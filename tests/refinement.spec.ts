import { expect, test } from "@playwright/test";
test.use({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 2 });
test("guided start and keyboard operation at double scale", async ({
  page,
}) => {
  await page.goto("/");
  const b = (name: string) => page.getByRole("button", { name, exact: true });
  await b("Quick tour").focus();
  await page.keyboard.press("Enter");
  const tour = page.getByRole("dialog", { name: "Quick tour" });
  await expect(tour).toBeVisible();
  await b("Next").press("Enter");
  await expect(tour).toContainText("Find your way");
  await page.keyboard.press("Escape");
  await expect(tour).toHaveCount(0);
  await expect(b("Quick tour")).toBeFocused();
  await page.getByRole("textbox").fill("資料".repeat(50));
  await expect(page.getByRole("alert")).toContainText("256");
  await expect(b("Create workspace")).toBeDisabled();
  await page.getByRole("textbox").fill("研究資料 – Studio 🪴");
  await b("Create workspace").click();
  await expect(b("New board")).toBeVisible();
});
test("theme follows system until overridden, canvas defaults and reset", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const b = (name: string) => page.getByRole("button", { name, exact: true });
  const check = (name: string) => page.getByRole("checkbox", { name });
  await b("Settings").click();
  await check("Follow system").check();
  await expect(check("Dark theme")).toBeChecked();
  await page.emulateMedia({ colorScheme: "light" });
  await expect(check("Dark theme")).not.toBeChecked();
  await b("Use dark theme").click();
  await expect(check("Follow system")).not.toBeChecked();
  await b("Plum").click();
  await check("Grid on new boards").uncheck();
  for (const name of [
    "Drawing tools",
    "Compact navigation",
    "Larger interface",
    "Reduce motion",
  ])
    await check(name).check();
  await page
    .getByRole("combobox", { name: "Background", exact: true })
    .selectOption({ label: "Cool" });
  await expect(page.locator(".shell")).toHaveAttribute("data-accent", "2");
  expect(
    await page
      .locator(".body")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  await b("Back to overview").click();
  await page.getByRole("textbox").fill("Ångström");
  await b("Create workspace").click();
  await b("New board").click();
  const input = page.getByRole("dialog").getByRole("textbox");
  await input.fill("Sketches");
  await input.press("Enter");
  await expect(page.locator(".surface")).toHaveAttribute("data-grid", "false");
  await expect(page.locator(".draw-dock")).toHaveCSS("right", "14px");
  await b("Settings").click();
  await b("Restore defaults").click();
  await expect(check("Dark theme")).not.toBeChecked();
  await expect(check("Grid on new boards")).toBeChecked();
  await expect(page.locator(".shell")).toHaveAttribute("data-accent", "0");
});
