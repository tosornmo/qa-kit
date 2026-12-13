import express from "express";
import { cartTotal } from "./cart.mjs";

export function createApp() {
  const app = express();
  app.use(express.json());
  const carts = new Map();
  app.get("/health", (request, response) => response.json({ status: "ok" }));
  app.post("/carts", (request, response) => {
    const id = String(carts.size + 1);
    carts.set(id, []);
    response.status(201).json({ id, items: [] });
  });
  app.post("/carts/:id/items", (request, response) => {
    const cart = carts.get(request.params.id);
    if (!cart) return response.status(404).json({ error: "cart not found" });
    try {
      cartTotal([request.body]);
    } catch (error) {
      return response.status(422).json({ error: error.message });
    }
    cart.push(request.body);
    response.status(201).json({ items: cart, total: cartTotal(cart) });
  });
  return app;
}
