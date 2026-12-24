import { useState } from 'react';
import type { AuthResponse, CartView, Order, OrderPreview, UserProfile } from '@twiggy/shared';
import { apiClient, type AgentConstraintState } from './api/client';
import { AuthGate } from './components/AuthGate';
import { CartOrderSidebar } from './components/CartOrderSidebar';
import { ChatPanel, type ChatMessageItem } from './components/ChatPanel';
import { ProfileBanner } from './components/ProfileBanner';

export function App() {
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [constraints, setConstraints] = useState<AgentConstraintState | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [cart, setCart] = useState<CartView | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<OrderPreview | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function handleAuthenticated(auth: AuthResponse) {
    setToken(auth.token);
    setProfile(auth.profile);
    setError(null);
  }

  async function handleSend(text: string) {
    if (!token) return;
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
      setSessionId(res.session_id);
      setConstraints(res.constraints);
      setCart(res.state.cart);
      setPendingConfirmation(res.state.pending_confirmation);
      setOrder(res.state.order);

      const assistantMsg: ChatMessageItem = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: res.reply,
        tool_calls: res.tool_calls,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reach agent');
    } finally {
      setSending(false);
    }
  }

  async function handleResetChat() {
    if (token && sessionId) {
      await apiClient.resetChat(token, sessionId).catch(() => undefined);
    }
    setSessionId(undefined);
    setMessages([]);
    setConstraints(null);
    setPendingConfirmation(null);
    setError(null);
  }

  function handleLogout() {
    setToken(null);
    setProfile(null);
    setSessionId(undefined);
    setMessages([]);
    setConstraints(null);
    setCart(null);
    setPendingConfirmation(null);
    setOrder(null);
  }

  if (!token || !profile) {
    return <AuthGate onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="app-shell">
      <ProfileBanner
        profile={profile}
        constraints={constraints}
        onResetChat={handleResetChat}
        onLogout={handleLogout}
      />

      {error && <div className="error-banner global-error">{error}</div>}

      <main className="main-grid">
        <ChatPanel messages={messages} sending={sending} onSend={handleSend} token={token} />
        <CartOrderSidebar
          cart={cart}
          pendingConfirmation={pendingConfirmation}
          order={order}
          sending={sending}
          onConfirmOrder={() => handleSend('Yes, confirm and place the order')}
          onCancelConfirmation={() => handleSend('Cancel')}
        />
      </main>
    </div>
  );
}

export default App;
