// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrderPreview, UserProfile } from '@twiggy/shared';
import { ChatPanel } from '../src/components/ChatPanel';
import { ConfirmationCard } from '../src/components/ConfirmationCard';
import { ProfileBanner } from '../src/components/ProfileBanner';

afterEach(() => {
  cleanup();
});

const PROFILE: UserProfile = {
  user_id: '11111111-1111-4111-8111-111111111111',
  email: 'aarav@example.com',
  name: 'Aarav',
  diet: 'veg',
  allergens: ['peanut'],
  default_city: 'Bengaluru',
  default_address: 'Indiranagar, Bengaluru',
  default_lat: 12.97,
  default_lng: 77.64,
  budget_cap: null,
};

describe('ProfileBanner', () => {
  it('renders active diet, allergen, and city badges', () => {
    render(
      <ProfileBanner
        profile={PROFILE}
        constraints={{
          city: 'Bengaluru',
          diet: 'veg',
          allergens: ['peanut'],
          max_total: 300,
          max_eta: 30,
          min_spice: 3,
          delivery_address: PROFILE.default_address,
        }}
        onResetChat={() => {}}
        onLogout={() => {}}
      />,
    );

    expect(screen.getByText('Aarav')).toBeInTheDocument();
    expect(screen.getByText('Diet: veg')).toBeInTheDocument();
    expect(screen.getByText('No: peanut')).toBeInTheDocument();
    expect(screen.getByText('Max ₹300')).toBeInTheDocument();
  });
});

describe('ConfirmationCard', () => {
  it('renders high-value > 2000 warning and triggers confirm/cancel', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const preview: OrderPreview = {
      confirmation_id: '33333333-3333-4333-8333-333333333333',
      cart_hash: 'hash1',
      restaurant_id: 'R001',
      restaurant_name: 'Chaat Hub 1',
      items: [
        {
          dish_id: 'D0002',
          name: 'Paneer Biryani',
          veg_type: 'veg',
          jain_friendly: false,
          allergens: ['dairy'],
          unit_price: 250,
          quantity: 10,
          line_total: 2500,
          prep_minutes: 15,
          notes: null,
        },
      ],
      subtotal_inr: 2500,
      delivery_fee_inr: 30,
      taxes_inr: 125,
      total_inr: 2655,
      eta_minutes: 25,
      delivery_address: 'Indiranagar, Bengaluru',
      requires_reconfirmation: true,
      high_value_threshold_inr: 2000,
      expires_at: new Date().toISOString(),
    };

    render(
      <ConfirmationCard
        preview={preview}
        disabled={false}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('High-value order');
    fireEvent.click(screen.getByText('Re-confirm & Place Order'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('ChatPanel', () => {
  it('submits user message', () => {
    const onSend = vi.fn();
    render(<ChatPanel messages={[]} sending={false} onSend={onSend} />);
    const input = screen.getByLabelText('Chat message');
    fireEvent.change(input, { target: { value: 'get me a jain lunch' } });
    fireEvent.submit(input.closest('form')!);
    expect(onSend).toHaveBeenCalledWith('get me a jain lunch');
  });
});
