import { useEffect, useRef, useState } from 'react';
import type {
  AuthResponse,
  CartView,
  Order,
  OrderPreview,
  OrderStatus,
  UserProfile,
} from '@twiggy/shared';
import { ApiError, apiClient, type AgentConstraintState } from './api/client';
import { AuthGate } from './components/AuthGate';
import { CartOrderSidebar } from './components/CartOrderSidebar';
import { ChatPanel, type ChatMessageItem } from './components/ChatPanel';
import { ProfileBanner } from './components/ProfileBanner';

const ORDER_POLL_MS = 15_000;

function isRunning(order: Order): boolean {
  return order.status !== 'DELIVERED' && order.status !== 'CANCELLED';
}

const STATUS_STEP: Record<OrderStatus, number> = {
  PLACED: 0,
  ACCEPTED: 1,
  PREPARING: 2,
  OUT_FOR_DELIVERY: 3,
  DELIVERED: 4,
  CANCELLED: 4,
};

interface OrderPanel {
  shown: Order | null;
  /** The latest copy of every order seen since sign-in, so that an old copy is recognised. */
  seen: Record<string, Order>;
  /** The last order that ended while it was shown, unless the order list itself said so. */
  endedId: string | null;
}

const NO_ORDERS: OrderPanel = { shown: null, seen: {}, endedId: null };

/**
 * The later of two copies of one order. Any answer can be an old copy, so a status never goes
 * back and a finished order stays as it ended.
 */
function laterCopy(known: Order | undefined, next: Order): Order {
  if (!known) return next;
  if (!isRunning(known) && known.status !== next.status) return known;
  return STATUS_STEP[next.status] < STATUS_STEP[known.status] ? known : next;
}

/**
 * The order to show when `next` arrives while `shown` is in the panel. A finished order never
 * hides a running one; otherwise an older order never replaces a newer one.
 */
function latestOrder(shown: Order | null, next: Order): Order {
  if (!shown || shown.id === next.id) return next;
  if (isRunning(shown) !== isRunning(next)) return isRunning(next) ? next : shown;
  return Date.parse(next.created_at) < Date.parse(shown.created_at) ? shown : next;
}

function withOrder({ shown, seen, endedId }: OrderPanel, copy: Order): OrderPanel {
  const next = laterCopy(seen[copy.id], copy);
  const ended = shown?.id === next.id && isRunning(shown) && !isRunning(next);
  return {
    shown: latestOrder(shown, next),
    seen: { ...seen, [next.id]: next },
    endedId: ended ? next.id : endedId,
  };
}

/** Takes over an order list, newest first. Finished orders in it only update what is known. */
function withOrderList({ shown, seen, endedId }: OrderPanel, list: Order[]): OrderPanel {
  const orders = list.map((copy) => laterCopy(seen[copy.id], copy));
  const current = orders.find((o) => o.id === shown?.id) ?? shown;
  const running = orders.find(isRunning);
  return {
    shown: running ? latestOrder(current, running) : current,
    seen: { ...seen, ...Object.fromEntries(orders.map((o) => [o.id, o])) },
    endedId,
  };
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export function App() {
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [constraints, setConstraints] = useState<AgentConstraintState | null>(null);
  // Goes up with every New Chat.
  const [chatNumber, setChatNumber] = useState(0);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [cart, setCart] = useState<CartView | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<OrderPreview | null>(null);
  const [orderPanel, setOrderPanel] = useState<OrderPanel>(NO_ORDERS);
  const order = orderPanel.shown;
  const [sending, setSending] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = sending || cartBusy || resetting;

  // Changes at sign-in and sign-out: an answer to a request of an earlier sign-in is dropped.
  const epochRef = useRef(0);
  // Counts every cart that was shown. A background read is dropped when something newer was
  // shown after it started; chat replies and cart changes are always shown.
  const cartShownRef = useRef(0);

  function showCart(next: CartView | null) {
    cartShownRef.current += 1;
    setCart(next);
  }

  function showOrder(next: Order) {
    setOrderPanel((panel) => withOrder(panel, next));
  }

  /** Reads the saved cart and the latest order that is still running from the server. */
  function loadCartAndOrder(authToken: string) {
    const epoch = epochRef.current;
    const cartShown = cartShownRef.current;
    apiClient
      .getCart(authToken)
      .then((next) => {
        if (epochRef.current !== epoch || cartShownRef.current !== cartShown) return;
        showCart(next);
        // A confirmation for another cart can no longer be placed.
        setPendingConfirmation((prev) => (prev && prev.cart_hash !== next.cart_hash ? null : prev));
      })
      .catch(() => undefined);
    loadOrders(authToken);
  }

  function loadOrders(authToken: string) {
    const epoch = epochRef.current;
    apiClient
      .listOrders(authToken)
      .then(({ orders }) => {
        if (epochRef.current !== epoch) return;
        setOrderPanel((panel) => withOrderList(panel, orders));
      })
      .catch(() => undefined);
  }

  const runningOrderId = order && isRunning(order) ? order.id : null;

  useEffect(() => {
    if (!token || !runningOrderId) return;
    const epoch = epochRef.current;
    const read = () => {
      if (document.hidden) return;
      apiClient
        .getOrder(token, runningOrderId)
        .then((next) => {
          if (epochRef.current === epoch) showOrder(next);
        })
        .catch(() => undefined);
    };
    const timer = window.setInterval(read, ORDER_POLL_MS);
    document.addEventListener('visibilitychange', read);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [token, runningOrderId]);

  // When the shown order ends, another one may still be running.
  const { endedId } = orderPanel;
  useEffect(() => {
    if (token && endedId) loadOrders(token);
  }, [token, endedId]);

  function handleAuthenticated(auth: AuthResponse) {
    epochRef.current += 1;
    setToken(auth.token);
    setProfile(auth.profile);
    setError(null);
    loadCartAndOrder(auth.token);
  }

  async function handleSend(text: string): Promise<boolean> {
    if (!token || busy) return false;
    const epoch = epochRef.current;
    setError(null);
    const userMsg: ChatMessageItem = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
    };
    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const res = await apiClient.sendChat(token, {
        session_id: sessionId,
        message: text,
      });
      if (epochRef.current !== epoch) return true;
      setSessionId(res.session_id);
      setConstraints(res.constraints);
      showCart(res.state.cart);
      setPendingConfirmation(res.state.pending_confirmation);
      // No order in the reply means this chat session has not seen one, not that there is none.
      if (res.state.order) showOrder(res.state.order);

      const assistantMsg: ChatMessageItem = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: res.reply,
        tool_calls: res.tool_calls,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      // A tool call without an answer may still have been carried out: ask the server what is true.
      if (res.tool_calls.some((call) => call.error_code === 'NO_RESPONSE')) loadCartAndOrder(token);
      return true;
    } catch (err) {
      if (epochRef.current !== epoch) return true;
      // The session may already hold limits that the failed message stated.
      if (err instanceof ApiError && err.sessionId) setSessionId(err.sessionId);
      // The text goes back into the input, and the turn may have changed something before it failed.
      setMessages((prev) => prev.filter((m) => m.id !== userMsg.id));
      setError(messageOf(err, 'Failed to reach agent'));
      loadCartAndOrder(token);
      return false;
    } finally {
      if (epochRef.current === epoch) setSending(false);
    }
  }

  async function changeCart(request: (authToken: string) => Promise<CartView>) {
    if (!token || busy) return;
    const epoch = epochRef.current;
    setError(null);
    setCartBusy(true);
    try {
      const next = await request(token);
      if (epochRef.current !== epoch) return;
      showCart(next);
      setPendingConfirmation(null);
    } catch (err) {
      if (epochRef.current !== epoch) return;
      setError(messageOf(err, 'Failed to change the cart'));
      loadCartAndOrder(token);
    } finally {
      if (epochRef.current === epoch) setCartBusy(false);
    }
  }

  async function handleResetChat() {
    if (!token || busy) return;
    const epoch = epochRef.current;
    setChatNumber((n) => n + 1);
    if (sessionId) {
      // A message sent now would be wiped, and its answer would bring the old session back.
      setResetting(true);
      await apiClient.resetChat(token, sessionId).catch(() => undefined);
      if (epochRef.current !== epoch) return;
      setResetting(false);
    }
    setSessionId(undefined);
    setMessages([]);
    setConstraints(null);
    setPendingConfirmation(null);
    setError(null);
    loadCartAndOrder(token);
  }

  function handleLogout() {
    epochRef.current += 1;
    setSending(false);
    setCartBusy(false);
    setResetting(false);
    setError(null);
    setToken(null);
    setProfile(null);
    setSessionId(undefined);
    setMessages([]);
    setConstraints(null);
    setCart(null);
    setPendingConfirmation(null);
    setOrderPanel(NO_ORDERS);
  }

  if (!token || !profile) {
    return <AuthGate onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="app-shell">
      <ProfileBanner
        profile={profile}
        constraints={constraints}
        busy={busy}
        onResetChat={handleResetChat}
        onLogout={handleLogout}
      />

      {error && (
        <div className="error-banner global-error" role="alert">
          {error}
        </div>
      )}

      <main className="main-grid">
        <ChatPanel
          chatNumber={chatNumber}
          messages={messages}
          sending={sending}
          disabled={cartBusy || resetting}
          onSend={handleSend}
          token={token}
        />
        <CartOrderSidebar
          cart={cart}
          pendingConfirmation={pendingConfirmation}
          order={order}
          busy={busy}
          onConfirmOrder={() => handleSend('Yes, confirm and place the order')}
          onCancelConfirmation={() => handleSend('Cancel')}
          onRemoveItem={(dishId) => changeCart((t) => apiClient.removeCartItem(t, dishId))}
          onEmptyCart={() => changeCart((t) => apiClient.clearCart(t))}
        />
      </main>
    </div>
  );
}

export default App;
