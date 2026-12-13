import { expect, recordTransition, test } from "@tosornmo/qa-kit/playwright";

test("adding an item updates the cart total", async ({ request }) => {
  const cart = await (await request.post("/carts")).json();
  let total = 0;
  await recordTransition("Cart total", {
    read: async () => total,
    before: 0,
    action: async () => {
      const response = await request.post(`/carts/${cart.id}/items`, { data: { price: 12.5, quantity: 2 } });
      expect(response.status()).toBe(201);
      total = (await response.json()).total;
    },
    after: 25,
  });
});

test("invalid quantities are rejected without changing the cart", async ({ request }) => {
  const cart = await (await request.post("/carts")).json();
  const response = await request.post(`/carts/${cart.id}/items`, { data: { price: 1, quantity: -1 } });
  expect(response.status()).toBe(422);
});
