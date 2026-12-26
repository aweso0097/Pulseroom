import ChatPane from "./ChatPane.jsx";

const DEFAULT_API_URL = (import.meta.env.VITE_API_URL || "http://localhost:3001").replace(/\/+$/, "");

export default function App() {
    return (
        <div className="app">
            <header className="topbar">
                <h1>PulseRoom</h1>
                <span className="subtitle">Two-Pane Real-Time Test Client</span>
            </header>
            <main className="grid">
                <ChatPane label="Pane A" defaultServerUrl={DEFAULT_API_URL} />
                <ChatPane label="Pane B" defaultServerUrl={DEFAULT_API_URL} />
            </main>
        </div>
    );
}
