import { useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";

export default function ChatPane({ label, defaultServerUrl }) {
    const [serverUrl, setServerUrl] = useState(defaultServerUrl);
    const [authMode, setAuthMode] = useState("login");
    const [username, setUsername] = useState("");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");

    const [token, setToken] = useState(null);
    const [user, setUser] = useState(null);
    const [socketStatus, setSocketStatus] = useState("disconnected");
    const [error, setError] = useState("");

    const [rooms, setRooms] = useState([]);
    const [newRoomName, setNewRoomName] = useState("");
    const [joinRoomId, setJoinRoomId] = useState("");
    const [activeRoom, setActiveRoom] = useState(null);

    const [messages, setMessages] = useState([]);
    const [draft, setDraft] = useState("");
    const [onlineUsers, setOnlineUsers] = useState([]);
    const [typingUsers, setTypingUsers] = useState([]);
    // Live shared AI stream for the active room: { streamId, triggeredBy, text, status, reason }
    const [aiStream, setAiStream] = useState(null);

    const socketRef = useRef(null);
    const activeRoomIdRef = useRef(null);
    const messagesEndRef = useRef(null);
    const typingTimersRef = useRef(new Map());
    const isTypingSelfRef = useRef(false);
    const lastTypingEmitRef = useRef(0);
    const stopTypingTimerRef = useRef(null);

    function clearRemoteTypingTimers() {
        for (const timer of typingTimersRef.current.values()) {
            clearTimeout(timer);
        }
        typingTimersRef.current.clear();
    }

    function resetSelfTyping() {
        if (stopTypingTimerRef.current) {
            clearTimeout(stopTypingTimerRef.current);
            stopTypingTimerRef.current = null;
        }
        isTypingSelfRef.current = false;
        lastTypingEmitRef.current = 0;
    }

    useEffect(() => {
        activeRoomIdRef.current = activeRoom?._id || null;
    }, [activeRoom]);

    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [messages, aiStream?.text]);

    // Connect Socket.io whenever token or serverUrl changes
    useEffect(() => {
        if (!token) return;

        setSocketStatus("connecting");
        const socket = io(serverUrl, {
            auth: { token }
        });
        socketRef.current = socket;

        socket.on("connect", () => {
            setSocketStatus("connected");
            setError("");
            // Re-join active room automatically if socket reconnected
            if (activeRoomIdRef.current) {
                const roomId = activeRoomIdRef.current;
                socket.emit("room:join", { roomId }, (ack) => {
                    if (ack?.ok && activeRoomIdRef.current === roomId) {
                        setOnlineUsers(ack.onlineUsers || []);
                    }
                });
            }
        });

        socket.on("disconnect", (reason) => {
            setSocketStatus(`disconnected (${reason})`);
        });

        socket.on("connect_error", (err) => {
            setSocketStatus("error");
            setError(`Socket error: ${err.message}`);
        });

        socket.on("message:new", (msg) => {
            if (msg.roomId !== activeRoomIdRef.current) return;
            setMessages((prev) => {
                if (prev.some((m) => m._id === msg._id)) return prev;
                return [...prev, msg];
            });
        });

        socket.on("ai:start", ({ roomId, streamId, triggeredBy }) => {
            if (roomId !== activeRoomIdRef.current) return;
            setAiStream({ streamId, triggeredBy, text: "", status: "streaming", reason: null });
        });

        socket.on("ai:chunk", ({ roomId, streamId, text }) => {
            if (roomId !== activeRoomIdRef.current) return;
            setAiStream((prev) => {
                // Joined mid-stream (missed ai:start): start a bubble from here
                if (!prev || prev.streamId !== streamId) {
                    return { streamId, triggeredBy: null, text, status: "streaming", reason: null };
                }
                return { ...prev, text: prev.text + text };
            });
        });

        socket.on("ai:done", ({ roomId, streamId, message }) => {
            if (roomId !== activeRoomIdRef.current) return;
            setMessages((prev) =>
                prev.some((m) => m._id === message._id) ? prev : [...prev, message]
            );
            setAiStream((prev) => (prev?.streamId === streamId ? null : prev));
        });

        socket.on("ai:error", ({ roomId, streamId, reason }) => {
            if (roomId !== activeRoomIdRef.current) return;
            if (reason === "busy") {
                setError("@ai is already responding in this room. Try again in a moment.");
                return;
            }
            setAiStream((prev) =>
                prev?.streamId === streamId
                    ? { ...prev, status: "error", reason }
                    : { streamId, triggeredBy: null, text: "", status: "error", reason }
            );
        });

        socket.on("presence:update", ({ roomId, users }) => {
            if (roomId !== activeRoomIdRef.current) return;
            setOnlineUsers(users || []);
        });

        socket.on("typing:update", ({ roomId, user: typer, isTyping }) => {
            if (roomId !== activeRoomIdRef.current || !typer?.id) return;

            const existingTimer = typingTimersRef.current.get(typer.id);
            if (existingTimer) {
                clearTimeout(existingTimer);
                typingTimersRef.current.delete(typer.id);
            }

            if (isTyping) {
                setTypingUsers((prev) =>
                    prev.some((u) => u.id === typer.id) ? prev : [...prev, typer]
                );
                // Auto-clear fallback if sender disconnects or drops without sending typing:stop
                const timer = setTimeout(() => {
                    typingTimersRef.current.delete(typer.id);
                    setTypingUsers((prev) => prev.filter((u) => u.id !== typer.id));
                }, 5500);
                typingTimersRef.current.set(typer.id, timer);
            } else {
                setTypingUsers((prev) => prev.filter((u) => u.id !== typer.id));
            }
        });

        return () => {
            clearRemoteTypingTimers();
            resetSelfTyping();
            socket.disconnect();
            socketRef.current = null;
        };
    }, [token, serverUrl]);

    async function apiFetch(path, options = {}) {
        const res = await fetch(`${serverUrl}${path}`, {
            ...options,
            headers: {
                "Content-Type": "application/json",
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(options.headers || {})
            }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data.message || `Request failed (${res.status})`);
        }
        return data;
    }

    async function loadRooms(authToken = token) {
        const res = await fetch(`${serverUrl}/api/rooms`, {
            headers: { Authorization: `Bearer ${authToken}` }
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || "Failed to load rooms");
        setRooms(data.rooms || []);
    }

    async function handleAuth(e) {
        e.preventDefault();
        setError("");
        try {
            const endpoint = authMode === "register" ? "/api/auth/register" : "/api/auth/login";
            const body = authMode === "register" ? { username, email, password } : { email, password };
            const data = await apiFetch(endpoint, {
                method: "POST",
                body: JSON.stringify(body)
            });
            setToken(data.token);
            setUser(data.user);
            await loadRooms(data.token);
        } catch (err) {
            setError(err.message);
        }
    }

    function handleLogout() {
        setAiStream(null);
        clearRemoteTypingTimers();
        resetSelfTyping();
        socketRef.current?.disconnect();
        setToken(null);
        setUser(null);
        setRooms([]);
        setActiveRoom(null);
        setMessages([]);
        setOnlineUsers([]);
        setTypingUsers([]);
        setSocketStatus("disconnected");
        setError("");
    }

    async function handleCreateRoom(e) {
        e.preventDefault();
        if (!newRoomName.trim()) return;
        setError("");
        try {
            const data = await apiFetch("/api/rooms", {
                method: "POST",
                body: JSON.stringify({ name: newRoomName.trim() })
            });
            setNewRoomName("");
            setRooms((prev) => [data.room, ...prev]);
            await openRoom(data.room);
        } catch (err) {
            setError(err.message);
        }
    }

    async function handleJoinRoomById(e) {
        e.preventDefault();
        const id = joinRoomId.trim();
        if (!id) return;
        setError("");
        try {
            const data = await apiFetch(`/api/rooms/${id}/join`, { method: "POST" });
            setJoinRoomId("");
            setRooms((prev) => (prev.some((r) => r._id === data.room._id) ? prev : [data.room, ...prev]));
            await openRoom(data.room);
        } catch (err) {
            setError(err.message);
        }
    }

    async function openRoom(room) {
        const socket = socketRef.current;
        const prevRoomId = activeRoomIdRef.current;
        if (prevRoomId === room._id) return;

        setError("");

        // Leave the previous socket room so the server stops sending us its events.
        if (prevRoomId && socket) {
            socket.emit("room:leave", { roomId: prevRoomId });
        }

        clearRemoteTypingTimers();
        resetSelfTyping();
        setAiStream(null);

        // Update the ref synchronously (not via useEffect) so live messages that
        // arrive between join and the next render aren't filtered out.
        activeRoomIdRef.current = room._id;
        setActiveRoom(room);
        setMessages([]);
        setOnlineUsers([]);
        setTypingUsers([]);

        try {
            // 1) Join FIRST, so no live message can fall into the gap...
            if (socket) {
                const ack = await socket.timeout(5000).emitWithAck("room:join", { roomId: room._id });
                if (!ack?.ok) throw new Error(ack?.error || "Failed to join socket room");
                if (activeRoomIdRef.current === room._id) {
                    setOnlineUsers(ack.onlineUsers || []);
                }
            }

            // 2) ...THEN fetch history. Any overlap with live messages is deduped below.
            const data = await apiFetch(`/api/rooms/${room._id}/messages`);

            // User may have switched rooms while we were awaiting — drop stale results.
            if (activeRoomIdRef.current !== room._id) return;

            setMessages((live) => {
                const byId = new Map();
                for (const m of [...(data.messages || []), ...live]) byId.set(m._id, m);
                return [...byId.values()].sort(
                    (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
                );
            });
        } catch (err) {
            if (activeRoomIdRef.current === room._id) setError(err.message);
        }
    }

    function handleDraftChange(e) {
        const value = e.target.value;
        setDraft(value);

        const socket = socketRef.current;
        const roomId = activeRoomIdRef.current;
        if (!socket || !roomId) return;

        if (value.trim()) {
            const now = Date.now();
            if (!isTypingSelfRef.current || now - lastTypingEmitRef.current > 2000) {
                socket.emit("typing:start", { roomId });
                isTypingSelfRef.current = true;
                lastTypingEmitRef.current = now;
            }
            if (stopTypingTimerRef.current) clearTimeout(stopTypingTimerRef.current);
            stopTypingTimerRef.current = setTimeout(() => {
                if (activeRoomIdRef.current === roomId && isTypingSelfRef.current) {
                    socket.emit("typing:stop", { roomId });
                }
                isTypingSelfRef.current = false;
                stopTypingTimerRef.current = null;
            }, 2500);
        } else {
            if (isTypingSelfRef.current) {
                socket.emit("typing:stop", { roomId });
            }
            resetSelfTyping();
        }
    }

    function handleCancelAi() {
        const roomId = activeRoomIdRef.current;
        if (!roomId) return;
        socketRef.current?.emit("ai:cancel", { roomId }, (ack) => {
            if (!ack?.ok) setError(ack?.error || "Failed to cancel AI");
        });
    }

    function handleSendMessage(e) {
        e.preventDefault();
        if (!activeRoom || !draft.trim()) return;
        setError("");
        resetSelfTyping();

        socketRef.current?.emit(
            "message:send",
            { roomId: activeRoom._id, content: draft.trim() },
            (ack) => {
                if (!ack?.ok) {
                    setError(ack?.error || "Failed to send message");
                } else {
                    setDraft("");
                }
            }
        );
    }

    return (
        <section className="pane">
            <div className="pane-header">
                <div className="pane-title">
                    <strong>{label}</strong>
                    {user && <span className="badge user-badge">@{user.username}</span>}
                    <span className={`badge status-${socketStatus === "connected" ? "ok" : "off"}`}>
                        {socketStatus}
                    </span>
                </div>
                <div className="server-row">
                    <input
                        className="input small"
                        value={serverUrl}
                        onChange={(e) => setServerUrl(e.target.value)}
                        disabled={Boolean(token)}
                        title="Backend instance URL"
                    />
                    {user && (
                        <button className="btn secondary" onClick={handleLogout}>
                            Logout
                        </button>
                    )}
                </div>
            </div>

            {error && <div className="error-bar">{error}</div>}

            {!user ? (
                <form className="auth-form" onSubmit={handleAuth}>
                    <div className="tabs">
                        <button
                            type="button"
                            className={`tab ${authMode === "login" ? "active" : ""}`}
                            onClick={() => setAuthMode("login")}
                        >
                            Login
                        </button>
                        <button
                            type="button"
                            className={`tab ${authMode === "register" ? "active" : ""}`}
                            onClick={() => setAuthMode("register")}
                        >
                            Register
                        </button>
                    </div>
                    {authMode === "register" && (
                        <input
                            className="input"
                            placeholder="Username"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            required
                        />
                    )}
                    <input
                        className="input"
                        type="email"
                        placeholder="Email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                    />
                    <input
                        className="input"
                        type="password"
                        placeholder="Password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                    <button className="btn primary" type="submit">
                        {authMode === "register" ? "Create Account" : "Sign In"}
                    </button>
                </form>
            ) : (
                <div className="workspace">
                    <aside className="rooms-col">
                        <form className="inline-form" onSubmit={handleCreateRoom}>
                            <input
                                className="input small"
                                placeholder="New room name"
                                value={newRoomName}
                                onChange={(e) => setNewRoomName(e.target.value)}
                            />
                            <button className="btn primary small" type="submit">
                                +
                            </button>
                        </form>
                        <form className="inline-form" onSubmit={handleJoinRoomById}>
                            <input
                                className="input small"
                                placeholder="Join by Room ID"
                                value={joinRoomId}
                                onChange={(e) => setJoinRoomId(e.target.value)}
                            />
                            <button className="btn secondary small" type="submit">
                                Join
                            </button>
                        </form>
                        <div className="room-list">
                            {rooms.length === 0 && <p className="muted">No rooms yet.</p>}
                            {rooms.map((r) => (
                                <button
                                    key={r._id}
                                    className={`room-item ${activeRoom?._id === r._id ? "active" : ""}`}
                                    onClick={() => openRoom(r)}
                                >
                                    <span># {r.name}</span>
                                </button>
                            ))}
                        </div>
                    </aside>

                    <div className="chat-col">
                        {!activeRoom ? (
                            <div className="empty-chat">Select or create a room to start chatting.</div>
                        ) : (
                            <>
                                <div className="chat-header">
                                    <strong># {activeRoom.name}</strong>
                                    <button
                                        className="btn secondary small"
                                        onClick={() => navigator.clipboard?.writeText(activeRoom._id)}
                                        title={activeRoom._id}
                                    >
                                        Copy ID
                                    </button>
                                </div>
                                <div className="presence-bar">
                                    <span className="presence-dot" />
                                    <span>
                                        Online ({onlineUsers.length}):{" "}
                                        {onlineUsers.length > 0
                                            ? onlineUsers.map((u) => `@${u.username}`).join(", ")
                                            : "—"}
                                    </span>
                                </div>
                                <div className="messages">
                                    {messages.map((m) => {
                                        const isMe = m.sender?.id === user.id;
                                        const isAi = m.senderType === "ai";
                                        return (
                                            <div
                                                key={m._id}
                                                className={`msg ${isMe ? "me" : ""} ${isAi ? "ai" : ""}`}
                                            >
                                                <div className="msg-meta">
                                                    <strong>{isAi ? "✨ AI" : m.sender?.username || "Unknown"}</strong>
                                                    <span>
                                                        {new Date(m.createdAt).toLocaleTimeString([], {
                                                            hour: "2-digit",
                                                            minute: "2-digit"
                                                        })}
                                                    </span>
                                                </div>
                                                <div className="msg-body">{m.content}</div>
                                            </div>
                                        );
                                    })}
                                    {aiStream && (
                                        <div className={`msg ai streaming ${aiStream.status === "error" ? "failed" : ""}`}>
                                            <div className="msg-meta">
                                                <strong>✨ AI</strong>
                                                <span>
                                                    {aiStream.status === "streaming"
                                                        ? `responding${aiStream.triggeredBy ? ` to @${aiStream.triggeredBy.username}` : ""}...`
                                                        : aiStream.reason === "cancelled"
                                                          ? "cancelled"
                                                          : aiStream.reason === "timeout"
                                                            ? "timed out"
                                                            : "failed"}
                                                </span>
                                                {aiStream.status === "streaming" && (
                                                    <button className="btn danger tiny" onClick={handleCancelAi}>
                                                        Cancel
                                                    </button>
                                                )}
                                                {aiStream.status === "error" && (
                                                    <button className="btn secondary tiny" onClick={() => setAiStream(null)}>
                                                        Dismiss
                                                    </button>
                                                )}
                                            </div>
                                            <div className="msg-body">
                                                {aiStream.text}
                                                {aiStream.status === "streaming" && <span className="cursor">▍</span>}
                                            </div>
                                        </div>
                                    )}
                                    <div ref={messagesEndRef} />
                                </div>
                                {typingUsers.length > 0 && (
                                    <div className="typing-bar">
                                        {typingUsers.map((u) => `@${u.username}`).join(", ")}{" "}
                                        {typingUsers.length === 1 ? "is" : "are"} typing...
                                    </div>
                                )}
                                <form className="send-form" onSubmit={handleSendMessage}>
                                    <input
                                        className="input"
                                        placeholder="Type a message... (start with @ai to ask the AI)"
                                        value={draft}
                                        onChange={handleDraftChange}
                                    />
                                    <button className="btn primary" type="submit">
                                        Send
                                    </button>
                                </form>
                            </>
                        )}
                    </div>
                </div>
            )}
        </section>
    );
}
