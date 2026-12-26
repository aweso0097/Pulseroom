import ChatPane from "./ChatPane.jsx";

export default function App() {
    return (
        <div className="app">
            <header className="topbar">
                <h1>PulseRoom</h1>
                <span className="subtitle">Two-Pane Real-Time Test Client</span>
            </header>
            <main className="grid">
                <ChatPane label="Pane A" defaultServerUrl={import.meta.env.VITE_API_URL || "http://localhost:3001"}/>
                <ChatPane label="Pane B" defaultServerUrl={import.meta.env.VITE_API_URL || "http://localhost:3001"}/>
            </main>
        </div>
    );
}
