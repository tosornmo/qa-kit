namespace Shop;

public sealed class Cart
{
    private readonly List<(decimal Price, int Quantity)> _items = [];

    public int Count => _items.Count;

    public decimal Total => _items.Sum(item => item.Price * item.Quantity);

    public void Add(decimal price, int quantity)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(quantity);
        ArgumentOutOfRangeException.ThrowIfNegative(price);
        _items.Add((price, quantity));
    }
}
