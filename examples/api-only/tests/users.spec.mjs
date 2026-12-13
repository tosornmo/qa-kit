import { expect, test } from "@tosornmo/qa-kit/playwright";

test("lists users with the documented shape", async ({ request }) => {
  const response = await request.get("/users");
  expect(response.ok()).toBe(true);
  const users = await response.json();
  expect(users.length).toBeGreaterThan(0);
  for (const user of users) expect(user).toStrictEqual({ id: expect.any(String), name: expect.any(String) });
});

test("unknown users return 404 with an error body", async ({ request }) => {
  const response = await request.get("/users/missing");
  expect(response.status()).toBe(404);
  expect(await response.json()).toStrictEqual({ error: "not found" });
});
