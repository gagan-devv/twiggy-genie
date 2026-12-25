import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiClient, type AgentToolTrace } from '../api/client';

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_calls?: AgentToolTrace[];
}

interface ChatPanelProps {
  /** Changes with every new chat: voice input of the chat before is dropped. */
  chatNumber?: number;
  messages: ChatMessageItem[];
  sending: boolean;
  /** Something else is waiting for the server (a cart change, New Chat): nothing can be sent meanwhile. */
  disabled?: boolean;
  /** Resolves to false when the message was not delivered; the text then goes back into the input. */
  onSend: (text: string) => Promise<boolean> | void;
  token?: string;
}

const RECORDING_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];

/** The first type this browser can record; undefined leaves the choice to the browser. */
export function pickRecordingType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return RECORDING_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
}

const QUICK_PROMPTS = [
  'Order something spicy under 300 in 30 mins',
  'Show me open restaurants near me',
  'Make it two',
];

export function ChatPanel({
  chatNumber = 0,
  messages,
  sending,
  disabled = false,
  onSend,
  token,
}: ChatPanelProps) {
  const blocked = sending || disabled;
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
  // Goes up when the chat ends (New Chat, sign-out).
  const voiceEpochRef = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(
    () => () => {
      voiceEpochRef.current += 1;
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
    },
    [chatNumber],
  );

  // The list scrolls inside the panel, so the newest message has to be brought into view.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, sending]);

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
    const epoch = voiceEpochRef.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // The browser may ask the user first, and the chat can end meanwhile.
      if (voiceEpochRef.current !== epoch) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const mimeType = pickRecordingType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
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
        if (voiceEpochRef.current !== epoch) return;
        const durationSec = (Date.now() - startedAtRef.current) / 1000;
        const blob = new Blob(chunksRef.current, { type: mimeType ?? recorder.mimeType });
        if (blob.size === 0) return;
        if (!token) {
          setVoiceError('Please log in before using voice transcription.');
          return;
        }
        setTranscribing(true);
        try {
          const res = await apiClient.transcribeVoice(token, blob, durationSec);
          if (voiceEpochRef.current !== epoch) return;
          if (res.transcript.trim()) {
            setInput((prev) => (prev ? `${prev} ${res.transcript.trim()}` : res.transcript.trim()));
          } else {
            setVoiceError('No speech detected. Please try again.');
          }
        } catch (err) {
          if (voiceEpochRef.current !== epoch) return;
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
      if (voiceEpochRef.current !== epoch) return;
      setVoiceError('Microphone permission denied or unavailable.');
      setRecording(false);
    }
  }

  /** Sends a text; when it was not delivered it goes into the input, unless something is there. */
  async function send(text: string) {
    const delivered = await onSend(text);
    if (delivered === false) setInput((prev) => prev || text);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || blocked) return;
    setInput('');
    void send(trimmed);
  }

  return (
    <section className="chat-panel" aria-label="Chat">
      <div className="message-list" ref={listRef}>
        {messages.length === 0 && (
          <div className="empty-chat">
            <p>Ask Twiggy Genie to find a meal, check allergens, or manage your cart.</p>
            <div className="quick-prompts">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="chip-btn"
                  disabled={blocked}
                  onClick={() => send(q)}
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
          disabled={blocked || transcribing}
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
          disabled={blocked}
          aria-label="Chat message"
        />
        <button type="submit" className="primary-btn" disabled={blocked || !input.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}
