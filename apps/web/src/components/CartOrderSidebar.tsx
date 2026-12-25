import type { CartView, Order, OrderPreview } from '@twiggy/shared';
import { ConfirmationCard } from './ConfirmationCard';

interface CartOrderSidebarProps {
  cart: CartView | null;
  pendingConfirmation: OrderPreview | null;
  order: Order | null;
  /** A message, a cart change or a reset is on its way: every button waits for the answer. */
  busy: boolean;
  onConfirmOrder: () => void;
  onCancelConfirmation: () => void;
  onRemoveItem: (dishId: string) => void;
  onEmptyCart: () => void;
}

export function CartOrderSidebar({
  cart,
  pendingConfirmation,
  order,
  busy,
  onConfirmOrder,
  onCancelConfirmation,
  onRemoveItem,
  onEmptyCart,
}: CartOrderSidebarProps) {
  return (
    <aside className="sidebar" aria-label="Cart and order summary">
      {pendingConfirmation && (
        <ConfirmationCard
          preview={pendingConfirmation}
          disabled={busy}
          onConfirm={onConfirmOrder}
          onCancel={onCancelConfirmation}
        />
      )}

      <section className="sidebar-card">
        <h3>Live Cart</h3>
        {!cart || cart.items.length === 0 ? (
          <p className="muted-text">Your cart is empty.</p>
        ) : (
          <>
            <p className="restaurant-title">
              {cart.restaurant_name ?? cart.restaurant_id}
              {cart.restaurant_is_open === false && <span className="closed-tag">Closed</span>}
            </p>
            <ul className="cart-items">
              {cart.items.map((item) => (
                <li key={item.dish_id}>
                  <span>
                    {item.quantity}x {item.name}
                  </span>
                  <span>₹{item.line_total}</span>
                  <button
                    type="button"
                    className="link-btn"
                    disabled={busy}
                    aria-label={`Remove ${item.name} from cart`}
                    onClick={() => onRemoveItem(item.dish_id)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            <div className="cart-total-row">
              <span>Total</span>
              <strong>₹{cart.total_inr}</strong>
            </div>
            <button type="button" className="secondary-btn" disabled={busy} onClick={onEmptyCart}>
              Empty cart
            </button>
          </>
        )}
      </section>

      {order && (
        <section className="sidebar-card order-status-card" aria-label="Order status">
          <div className="order-header">
            <h3>Order #{order.id.slice(0, 8)}</h3>
            <span className="status-pill">{order.status}</span>
          </div>
          <p className="restaurant-title">{order.restaurant_name}</p>
          <p className="address-line">ETA: {order.eta_minutes} mins</p>
          <p className="address-line">Total: ₹{order.total_inr}</p>
        </section>
      )}
    </aside>
  );
}
