import { useMemo, useState, useRef, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { getToken, getUser, logout } from "./lib/auth";
import { parseSseStream } from "./lib/sse";
import { MortarIcon, CrossIcon, SendIcon, StopIcon, PillIcon, BoxIcon, ScriptIcon } from "./icons";
import "./App.css";

type ChatMsg = { role: "user" | "assistant"; content: string };

const GREETING =
  "Hi! Ask about a medication (ingredients, label instructions), stock availability, or prescription requirements.";

const SUGGESTIONS = [
  { icon: <PillIcon />, label: "Active ingredients", text: "What are the active ingredients in Acamol?" },
  { icon: <ScriptIcon />, label: "Prescription needed?", text: "Do I need a prescription for Augmentin?" },
  { icon: <BoxIcon />, label: "Check stock", text: "Is Nurofen currently in stock?" },
];

export default function Chat() {
  const navigate = useNavigate();
  const apiBase = useMemo(
    () => import.meta.env.VITE_API_BASE_URL || "http://localhost:8000",
    []
  );
  const user = getUser();
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Verify authentication on mount
  useEffect(() => {
    const token = getToken();
    if (!token) {
      logout();
      navigate("/", { replace: true });
    }
  }, [navigate]);

  const [messages, setMessages] = useState<ChatMsg[]>([
    { role: "assistant", content: GREETING },
  ]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  const [localeHint, setLocaleHint] = useState<"en" | "he">(
    (user?.preferred_language as "en" | "he") || "en"
  );

  // The welcome screen shows until the user sends their first message.
  const showWelcome =
    messages.length === 1 && messages[0].role === "assistant" && !isStreaming;

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function send(textArg?: string) {
    const text = (textArg ?? input).trim();
    if (!text || isStreaming) return;

    setToolStatus(null);
    setIsStreaming(true);
    setInput("");

    const nextMessages: ChatMsg[] = [...messages, { role: "user", content: text }];
    // Add a streaming assistant message placeholder.
    setMessages([...nextMessages, { role: "assistant", content: "" }]);

    const token = getToken();
    if (!token) {
      navigate("/", { replace: true });
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    let res: Response;
    try {
      res = await fetch(`${apiBase}/chat/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ messages: nextMessages, localeHint }),
        signal: controller.signal,
      });
    } catch (err) {
      setIsStreaming(false);
      setToolStatus(null);
      abortRef.current = null;
      // Aborted by the user — leave the partial (empty) assistant bubble.
      if ((err as Error)?.name !== "AbortError") {
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: "Network error. Please try again." },
        ]);
      }
      return;
    }

    if (!res.ok || !res.body) {
      setIsStreaming(false);
      setToolStatus(null);
      abortRef.current = null;
      if (res.status === 401) {
        logout();
        navigate("/", { replace: true });
        return;
      }
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: `Error: ${res.status} ${res.statusText}` },
      ]);
      return;
    }

    try {
      for await (const evt of parseSseStream(res.body)) {
        if (evt.event === "delta" && evt.data?.text) {
          const deltaText = String(evt.data.text);
          setMessages((prev) => {
            const copy = [...prev];
            const idx = copy.length - 1;
            if (copy[idx]?.role !== "assistant") return prev;
            copy[idx] = { ...copy[idx], content: copy[idx].content + deltaText };
            return copy;
          });
        }

        if (evt.event === "tool_status" && evt.data?.tool) {
          const status = evt.data?.status === "running" ? "Running" : "Done";
          setToolStatus(`${status}: ${evt.data.tool}`);
        }

        if (evt.event === "error" && evt.data?.message) {
          setToolStatus(null);
          setMessages((prev) => [
            ...prev,
            { role: "assistant", content: `Error: ${evt.data.message}` },
          ]);
        }

        if (evt.event === "done") break;
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: "Connection interrupted." },
        ]);
      }
    } finally {
      setIsStreaming(false);
      setToolStatus(null);
      abortRef.current = null;
    }
  }

  function stop() {
    abortRef.current?.abort();
  }

  function reset() {
    if (isStreaming) return;
    setMessages([{ role: "assistant", content: GREETING }]);
    setToolStatus(null);
    setInput("");
  }

  return (
    <div className="page">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <MortarIcon />
          </div>
          <div className="brand-text">
            <span className="name">Or&apos;s Pharmacy</span>
            <span className="tag">AI Pharmacist</span>
          </div>
        </div>
        <div className="controls">
          {user && <span className="user-info">{user.full_name}</span>}
          <select
            value={localeHint}
            onChange={(e) => setLocaleHint(e.target.value as "en" | "he")}
            disabled={isStreaming}
            aria-label="Language"
          >
            <option value="en">English</option>
            <option value="he">עברית</option>
          </select>
          <button className="btn-ghost" onClick={reset} disabled={isStreaming}>
            Reset
          </button>
          <button
            className="btn-ghost"
            onClick={() => {
              logout();
              navigate("/", { replace: true });
            }}
            disabled={isStreaming}
          >
            Logout
          </button>
        </div>
      </header>

      <main className="chat">
        {showWelcome ? (
          <div className="welcome">
            <div className="welcome-mark">
              <MortarIcon />
            </div>
            <h1 className="welcome-title">How can I help with your medication?</h1>
            <p className="welcome-sub">{GREETING}</p>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s.label}
                  className="chip"
                  onClick={() => send(s.text)}
                >
                  <span className="chip-icon">{s.icon}</span>
                  <span className="chip-body">
                    <span className="chip-label">{s.label}</span>
                    <span className="chip-text">{s.text}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="messages" aria-live="polite">
            <div className="thread">
              {messages.map((m, i) => {
                const isPending =
                  m.role === "assistant" && m.content === "" && isStreaming;
                return (
                  <div key={i} className={`msg ${m.role}`}>
                    {m.role === "assistant" && (
                      <div className="avatar">
                        <CrossIcon />
                      </div>
                    )}
                    <div className="bubble">
                      {isPending ? (
                        <span className="typing" aria-label="Assistant is typing">
                          <i />
                          <i />
                          <i />
                        </span>
                      ) : (
                        m.content
                      )}
                    </div>
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
            </div>
          </div>
        )}

        <div className="dock">
          <div className={`status${isStreaming ? " live" : ""}`}>
            <span className="dot" />
            <span>{isStreaming ? "Thinking" : "Ready"}</span>
            {toolStatus ? <span className="tool">• {toolStatus}</span> : null}
          </div>

          <div className="composer">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about a medication, stock, or prescription…"
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              disabled={isStreaming}
            />
            {isStreaming ? (
              <button
                className="send-btn stop"
                onClick={stop}
                aria-label="Stop generating"
              >
                <StopIcon />
              </button>
            ) : (
              <button
                className="send-btn"
                onClick={() => send()}
                disabled={!input.trim()}
                aria-label="Send message"
              >
                <SendIcon />
              </button>
            )}
          </div>
          <p className="disclaimer">
            For information only — always confirm with a licensed pharmacist.
          </p>
        </div>
      </main>
    </div>
  );
}
