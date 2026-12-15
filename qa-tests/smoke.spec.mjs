import { test, expect } from "@playwright/test";

// Replace the root path and assertions with the application's actual requirements.
test("API root responds successfully", async ({ request }) => {
  const response = await request.get("/");
  expect(response.ok()).toBeTruthy();
});

test("UI root loads successfully", async ({ page }) => {
  const response = await page.goto("/");
  expect(response).not.toBeNull();
  expect(response.ok()).toBeTruthy();
});
