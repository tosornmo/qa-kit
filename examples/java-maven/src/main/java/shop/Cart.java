package shop;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;

public final class Cart {
    private record Item(BigDecimal price, int quantity) { }

    private final List<Item> items = new ArrayList<>();

    public int count() {
        return items.size();
    }

    public BigDecimal total() {
        return items.stream()
            .map(item -> item.price().multiply(BigDecimal.valueOf(item.quantity())))
            .reduce(BigDecimal.ZERO, BigDecimal::add);
    }

    public void add(BigDecimal price, int quantity) {
        if (quantity < 1) {
            throw new IllegalArgumentException("quantity must be positive");
        }
        items.add(new Item(price, quantity));
    }
}
