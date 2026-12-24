import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiClient, type AgentToolTrace } from '../api/client';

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
  token?: string;
}

const QUICK_PROMPTS = [
  'Order something spicy under 300 in 30 mins',
  'Show me open restaurants near me',
  'Make it two',
];

export function ChatPanel({ messages, sending, onSend, token }: ChatPanelProps) {
  const [input, setInput] = useState('');
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [speakReplies, setSpeakReplies] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const stopTimerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const lastSpokenIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!speakReplies || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }
    const last = [...messages].reverse().find((m) => m.role === 'assistant');
    if (!last || last.id === lastSpokenIdRef.current) return;
    lastSpokenIdRef.current = last.id;

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(last.content);
    const voices = window.speechSynthesis.getVoices();
    const preferred =
      voices.find((v) => v.lang === 'en-IN') ??
      voices.find((v) => v.lang === 'hi-IN') ??
      voices.find((v) => v.lang.startsWith('en'));
    if (preferred) {
      utterance.voice = preferred;
      utterance.lang = preferred.lang;
    } else {
      utterance.lang = 'en-IN';
    }
    window.speechSynthesis.speak(utterance);
  }, [messages, speakReplies]);

  async function toggleMic() {
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      return;
    }
    setVoiceError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setVoiceError('Microphone recording is not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType =
        typeof MediaRecorder !== 'undefined' &&
        MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : 'audio/webm';
      const recorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];
      startedAtRef.current = Date.now();
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        if (stopTimerRef.current !== null) {
          window.clearTimeout(stopTimerRef.current);
          stopTimerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        const durationSec = (Date.now() - startedAtRef.current) / 1000;
        const blob = new Blob(chunksRef.current, { type: mimeType });
        if (blob.size === 0) return;
        if (!token) {
          setVoiceError('Please log in before using voice transcription.');
          return;
        }
        setTranscribing(true);
        try {
          const res = await apiClient.transcribeVoice(token, blob, durationSec);
          if (res.transcript.trim()) {
            setInput((prev) => (prev ? `${prev} ${res.transcript.trim()}` : res.transcript.trim()));
          } else {
            setVoiceError('No speech detected. Please try again.');
          }
        } catch (err) {
          setVoiceError(err instanceof Error ? err.message : 'Voice transcription failed');
        } finally {
          setTranscribing(false);
        }
      };

      recorder.start();
      setRecording(true);
      stopTimerRef.current = window.setTimeout(() => {
        if (recorder.state === 'recording') {
          recorder.stop();
        }
      }, 25_000);
    } catch {
      setVoiceError('Microphone permission denied or unavailable.');
      setRecording(false);
    }
  }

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

      {voiceError && (
        <div className="voice-error" role="alert">
          {voiceError}
        </div>
      )}

      <form onSubmit={handleSubmit} className="chat-composer">
        <button
          type="button"
          className={`chip-btn mic-btn${recording ? ' recording' : ''}`}
          onClick={toggleMic}
          disabled={sending || transcribing}
          aria-label={recording ? 'Stop recording' : 'Start voice input'}
          title={recording ? 'Stop recording' : 'Speak order (max 25s)'}
        >
          {recording ? 'Stop' : transcribing ? '...' : 'Mic'}
        </button>
        <button
          type="button"
          className="chip-btn speaker-btn"
          onClick={() => setSpeakReplies((v) => !v)}
          aria-pressed={speakReplies}
          aria-label="Toggle voice replies"
          title="Read Genie replies aloud"
        >
          {speakReplies ? 'Voice On' : 'Voice Off'}
        </button>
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
