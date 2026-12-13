package shop;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.math.BigDecimal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class CartTest {
    @Test
    void addingAnItemUpdatesCountAndTotal() {
        Cart cart = new Cart();
        assertEquals(0, cart.count());
        cart.add(new BigDecimal("12.50"), 2);
        assertEquals(1, cart.count());
        assertEquals(new BigDecimal("25.00"), cart.total());
    }

    @ParameterizedTest
    @ValueSource(ints = {0, -1})
    void rejectsNonPositiveQuantitiesWithoutChangingTheCart(int quantity) {
        Cart cart = new Cart();
        assertThrows(IllegalArgumentException.class, () -> cart.add(BigDecimal.ONE, quantity));
        assertEquals(0, cart.count());
    }
}
