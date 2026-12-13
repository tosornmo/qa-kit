import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.mjs";
import { cartTotal } from "../src/cart.mjs";

test("cart total multiplies price by quantity", () => {
  assert.equal(cartTotal([{ price: 10, quantity: 2 }, { price: 5, quantity: 1 }]), 25);
});

test("cart total rejects non-positive quantities", () => {
  assert.throws(() => cartTotal([{ price: 10, quantity: 0 }]), RangeError);
});

test("the app returns 404 for unknown carts", async (t) => {
  const server = createApp().listen(0);
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.address().port}/carts/9/items`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ price: 1, quantity: 1 }),
  });
  assert.equal(response.status, 404);
});
