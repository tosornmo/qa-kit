export function cartTotal(items) {
  return items.reduce((total, { price, quantity }) => {
    if (!Number.isInteger(quantity) || quantity < 1) throw new RangeError("quantity must be a positive integer");
    return total + price * quantity;
  }, 0);
}
