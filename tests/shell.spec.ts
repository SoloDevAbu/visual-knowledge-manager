import { test, expect } from "@playwright/test";

test("uses only local assets and remains interactive offline", async ({
  page,
  context,
  baseURL,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (e) => failures.push(e.message));
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (new URL(url).origin === baseURL) return route.continue();
    failures.push(url);
    return route.abort();
  });
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Browser preview");
  await expect(page.locator(".brand img")).toHaveJSProperty(
    "naturalWidth",
    512,
  );
  await context.setOffline(true);
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await page.getByText("Settings", { exact: true }).click();
  const theme = page.getByRole("checkbox", { name: "Dark theme" });
  await expect(theme).toBeChecked();
  await theme.uncheck();
  await page.getByRole("button", { name: "Workspace" }).click();
  await expect(
    page.getByRole("heading", { name: "Your workspace" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Use dark theme" }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Browser preview");
  expect(failures).toEqual([]);
});
