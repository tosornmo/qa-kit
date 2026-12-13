namespace Shop.Tests;

public class CartTests
{
    [Fact]
    public void AddingAnItemUpdatesCountAndTotal()
    {
        var cart = new Cart();
        Assert.Equal(0, cart.Count);
        cart.Add(12.5m, 2);
        Assert.Equal(1, cart.Count);
        Assert.Equal(25m, cart.Total);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public void RejectsNonPositiveQuantitiesWithoutChangingTheCart(int quantity)
    {
        var cart = new Cart();
        Assert.Throws<ArgumentOutOfRangeException>(() => cart.Add(1m, quantity));
        Assert.Equal(0, cart.Count);
    }
}
