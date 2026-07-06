import { test, expect } from "@playwright/test";

test("orb overlay loads with brand, canvas and hint", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("JARVOS")).toBeVisible();
  await expect(page.locator("canvas.orb-canvas")).toBeVisible();
  await expect(page.getByText(/ESC TO DISMISS/)).toBeVisible();
  await expect(page.getByText("Idle")).toBeVisible();
});

test("settings window exposes every spec section", async ({ page }) => {
  await page.goto("/#/settings");
  await expect(page.getByRole("heading", { level: 1, name: /JarvOS Settings/ })).toBeVisible();
  for (const section of [
    "Activation",
    "Audio & Voice",
    "Model",
    "Permissions & Safety",
    "Skills",
    "Accessibility",
    "About",
  ]) {
    await expect(page.getByRole("heading", { level: 2, name: section })).toBeVisible();
  }
});

test("skill validation rejects a bad URL target inline", async ({ page }) => {
  await page.goto("/#/settings");
  await page.getByRole("button", { name: "Add skill" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Dash");
  await page.getByLabel("Action type").selectOption("open_url");
  await page.getByLabel("Target").fill("not-a-url");
  await page.getByRole("button", { name: "Save skill" }).click();
  await expect(page.getByText(/must be a full http/)).toBeVisible();
});
