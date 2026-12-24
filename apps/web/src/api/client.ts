import type {
  Allergen,
  AuthResponse,
  CartView,
  City,
  Diet,
  Order,
  OrderPreview,
  UserProfile,
} from '@twiggy/shared';

export interface AgentConstraintState {
  city: City;
  diet: Diet;
  allergens: Allergen[];
  max_total: number | null;
  max_eta: number | null;
  min_spice: number | null;
  delivery_address: string;
}

export interface AgentToolTrace {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  error_code?: string;
}

export interface AgentChatResponse {
  session_id: string;
  reply: string;
  constraints: AgentConstraintState;
  state: {
    phase:
      | 'idle'
      | 'clarifying'
      | 'confirming'
      | 'reconfirming_high_value'
      | 'refused'
      | 'ordered';
    cart: CartView | null;
    pending_confirmation: OrderPreview | null;
    order: Order | null;
  };
  tool_calls: AgentToolTrace[];
  latency_ms: number;
}

async function requestJson<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } } & T;
  if (!res.ok) {
    throw new Error(body.error?.message ?? `Request failed (${res.status})`);
  }
  return body;
}

export const apiClient = {
  login(email: string, password: string): Promise<AuthResponse> {
    return requestJson<AuthResponse>('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  },

  register(input: {
    email: string;
    password: string;
    name: string;
    diet: Diet;
    allergens: Allergen[];
    default_city: City;
    default_address: string;
  }): Promise<AuthResponse> {
    return requestJson<AuthResponse>('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  },

  getProfile(token: string): Promise<{ profile: UserProfile }> {
    return requestJson<{ profile: UserProfile }>('/api/me/profile', {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  getCart(token: string): Promise<{ cart: CartView }> {
    return requestJson<{ cart: CartView }>('/api/cart', {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  getOrder(token: string, orderId: string): Promise<{ order: Order }> {
    return requestJson<{ order: Order }>(`/api/orders/${orderId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  sendChat(
    token: string,
    payload: { session_id?: string; message: string },
  ): Promise<AgentChatResponse> {
    return requestJson<AgentChatResponse>('/agent/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
  },

  resetChat(token: string, sessionId: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>('/agent/reset', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ session_id: sessionId }),
    });
  },

  async transcribeVoice(
    token: string,
    blob: Blob,
    durationSeconds?: number,
  ): Promise<{ transcript: string; language_code: string | null }> {
    const form = new FormData();
    form.append('file', blob, 'recording.webm');
    if (durationSeconds !== undefined) {
      form.append('duration_seconds', String(Math.ceil(durationSeconds)));
    }
    const res = await fetch('/api/voice/transcribe', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    const body = (await res.json().catch(() => ({}))) as {
      transcript?: string;
      language_code?: string | null;
      error?: { message?: string };
    };
    if (!res.ok) {
      throw new Error(body.error?.message ?? `Transcription failed (${res.status})`);
    }
    return {
      transcript: body.transcript ?? '',
      language_code: body.language_code ?? null,
    };
  },
};
