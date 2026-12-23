import type { OrderPreview } from '@twiggy/shared';

interface ConfirmationCardProps {
  preview: OrderPreview;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmationCard({
  preview,
  disabled,
  onConfirm,
  onCancel,
}: ConfirmationCardProps) {
  return (
    <section className="confirmation-card" aria-label="Order confirmation">
      <div className="confirmation-header">
        <h3>Confirm Your Order</h3>
        <span className="eta-pill">ETA {preview.eta_minutes} min</span>
      </div>

      <p className="restaurant-title">{preview.restaurant_name}</p>
      <p className="address-line">Deliver to: {preview.delivery_address}</p>

      {preview.requires_reconfirmation && (
        <div className="high-value-warning" role="alert">
          High-value order (&gt; ₹{preview.high_value_threshold_inr}): Please review the ₹
          {preview.total_inr} total carefully before confirming.
        </div>
      )}

      <ul className="preview-items">
        {preview.items.map((item) => (
          <li key={item.dish_id}>
            <span>
              {item.quantity}x {item.name}
            </span>
            <span>₹{item.line_total}</span>
          </li>
        ))}
      </ul>

      <div className="totals-breakdown">
        <div>
          <span>Subtotal</span>
          <span>₹{preview.subtotal_inr}</span>
        </div>
        <div>
          <span>Delivery + Taxes</span>
          <span>₹{preview.delivery_fee_inr + preview.taxes_inr}</span>
        </div>
        <div className="grand-total">
          <span>Total</span>
          <span>₹{preview.total_inr}</span>
        </div>
      </div>

      <div className="confirmation-actions">
        <button type="button" className="primary-btn" disabled={disabled} onClick={onConfirm}>
          {preview.requires_reconfirmation ? 'Re-confirm & Place Order' : 'Confirm Order'}
        </button>
        <button type="button" className="secondary-btn" disabled={disabled} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}
