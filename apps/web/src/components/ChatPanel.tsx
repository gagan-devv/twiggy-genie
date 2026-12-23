import { useState, type FormEvent } from 'react';
import type { AgentToolTrace } from '../api/client';

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_calls?: AgentToolTrace[];
}

interface ChatPanelProps {
  messages: ChatMessageItem[];
  sending: boolean;
  onSend: (text: string) => void;
}

const QUICK_PROMPTS = [
  'Order something spicy under 300 in 30 mins',
  'Show me open restaurants near me',
  'Make it two',
];

export function ChatPanel({ messages, sending, onSend }: ChatPanelProps) {
  const [input, setInput] = useState('');

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending) return;
    setInput('');
    onSend(trimmed);
  }

  return (
    <section className="chat-panel" aria-label="Chat">
      <div className="message-list">
        {messages.length === 0 && (
          <div className="empty-chat">
            <p>Ask Twiggy Genie to find a meal, check allergens, or manage your cart.</p>
            <div className="quick-prompts">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="chip-btn"
                  disabled={sending}
                  onClick={() => onSend(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`message-bubble ${m.role}`}>
            <div className="message-role">{m.role === 'user' ? 'You' : 'Genie'}</div>
            <div className="message-content">{m.content}</div>
            {m.tool_calls && m.tool_calls.length > 0 && (
              <div className="tool-trace">
                Tools: {m.tool_calls.map((t) => `${t.name}${t.ok ? '' : ' (blocked)'}`).join(' → ')}
              </div>
            )}
          </div>
        ))}

        {sending && (
          <div className="message-bubble assistant thinking">
            <div className="message-role">Genie</div>
            <div className="message-content">Checking menus &amp; guardrails...</div>
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit} className="chat-composer">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="What would you like to eat?"
          disabled={sending}
          aria-label="Chat message"
        />
        <button type="submit" className="primary-btn" disabled={sending || !input.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}
