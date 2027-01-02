import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test("keyboard setup, filter recovery and safe menu dismissal at minimum size", async ({
  browser,
  baseURL,
}) => {
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 640, height: 480 },
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
  });
  try {
    await page.goto("/");
    const name = page.getByRole("textbox");
    await name.fill("界".repeat(90));
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await name.fill("Research · 研究");
    await name.press("Tab");
    await expect(button(page, "Board")).toBeFocused();
    await page.keyboard.press("Tab");
    const compass = button(page, "Compass");
    await expect(compass).toBeFocused();
    await expect(compass).toHaveCSS("outline-style", "solid");
    await compass.press("Space");
    await expect(compass).toHaveAttribute("aria-pressed", "true");
    await button(page, "Create workspace").press("Enter");
    await button(page, "Create board").press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveCSS("animation-name", "none");
    const title = "Coastal mapping · 旅行 🏕️ ".repeat(5).trim();
    await dialog.getByRole("textbox").fill(title);
    await dialog.getByRole("textbox").press("Enter");
    await expect(
      page
        .getByRole("group", { name: "Breadcrumbs" })
        .getByRole("button", { name: title }),
    ).toHaveAttribute("aria-current", "page");
    await button(page, "Settings").press("Enter");
    await page
      .getByRole("checkbox", { name: "Larger interface text" })
      .press("Space");
    await button(page, "Back to overview").press("Enter");
    const filter = page.getByRole("searchbox", { name: "Filter boards" });
    await filter.fill("absent");
    await button(page, "Clear filter").press("Enter");
    await expect(filter).toBeFocused();
    await expect(filter).toHaveValue("");
    const board = page
      .locator(".tiles")
      .getByRole("button", { name: title, exact: true });
    await expect(board).toBeVisible();
    for (const selector of [".body", ".tile", ".tools"]) {
      expect(
        await page
          .locator(selector)
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
        selector,
      ).toBe(true);
    }
    await board.press("Shift+F10");
    await dialog.getByRole("button", { name: "Rename", exact: true }).waitFor();
    await page.keyboard.press("End");
    await expect(button(page, "Delete board")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button(page, "Cancel")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(board).toBeVisible();
  } finally {
    await page.close();
  }
});

test("theme text and active navigation meet AA contrast across accents", async ({
  page,
}) => {
  await page.goto("/");
  await button(page, "Settings").click();
  await page.getByRole("checkbox", { name: "Reduce motion" }).check();
  for (const dark of [false, true]) {
    if (dark) await button(page, "Use dark theme").click();
    for (const accent of ["Jade", "Blue", "Plum", "Clay"]) {
      await button(page, accent).click();
      const ratios = await page.locator(".shell").evaluate((shell) => {
        // Resolve color-mix in the browser, then apply WCAG sRGB luminance.
        const ctx = document.createElement("canvas").getContext("2d")!;
        const styles = getComputedStyle(shell);
        function luminance(color: string) {
          ctx.fillStyle = color.trim();
          ctx.fillRect(0, 0, 1, 1);
          const linear = Array.from(
            ctx.getImageData(0, 0, 1, 1).data,
            (byte) => {
              const s = byte / 255;
              return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            },
          );
          return (
            linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
          );
        }
        const token = (name: string) => styles.getPropertyValue("--" + name);
        function ratio(a: string, b: string) {
          const x = luminance(a),
            y = luminance(b);
          return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
        }
        const current = getComputedStyle(
          shell.querySelector("footer [aria-current]")!,
        );
        return {
          active: ratio(current.color, current.backgroundColor),
          primary: ratio("white", token("primary")),
          body: ratio(token("ink"), token("paper")),
          muted: ratio(token("muted"), token("base")),
          secondary: ratio(token("soft"), token("hover")),
        };
      });
      for (const [key, value] of Object.entries(ratios))
        expect(
          value,
          `${dark ? "dark" : "light"} ${accent} ${key}`,
        ).toBeGreaterThanOrEqual(4.5);
    }
  }
});
