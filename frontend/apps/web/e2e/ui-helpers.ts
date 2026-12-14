import { type Page, expect } from "@playwright/test";

export async function accountMenu(page: Page) {
  const menu = page.locator("details.account-menu");
  if ((await menu.getAttribute("open")) === null) await menu.locator("summary").click();
  return menu;
}

export async function expectAccountState(page: Page, authenticated: boolean) {
  const label = authenticated ? "Đăng xuất" : "Đăng nhập";
  // Wait for refresh/hydration before opening: an account change dismisses the menu.
  await expect(
    page.locator("details.account-menu button").filter({ hasText: label }),
  ).toBeAttached();
  const menu = await accountMenu(page);
  await expect(menu.getByRole("button", { name: label, exact: true })).toBeVisible();
  await menu.locator("summary").click();
}

export async function openSignIn(page: Page) {
  await expect(
    page.locator("details.account-menu button").filter({ hasText: "Đăng nhập" }),
  ).toBeAttached();
  const menu = await accountMenu(page);
  await menu.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page.getByRole("dialog").getByLabel("Email")).toBeVisible();
}

export async function signOutFromHeader(page: Page) {
  await expect(
    page.locator("details.account-menu button").filter({ hasText: "Đăng xuất" }),
  ).toBeAttached();
  const menu = await accountMenu(page);
  await menu.getByRole("button", { name: "Đăng xuất", exact: true }).click();
  await expectAccountState(page, false);
}
