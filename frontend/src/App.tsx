import { useState } from "react";

// Replace when instantiating the template.
const PROJECT_NAME = "{{PROJECT_NAME}}";

export default function App() {
  const [count, setCount] = useState(0);

  return (
    <main className="app">
      <h1>{PROJECT_NAME}</h1>
      <p>Shared desktop (Tauri) + mobile (Capacitor) shell.</p>
      <button type="button" onClick={() => setCount((c) => c + 1)}>
        count is {count}
      </button>
    </main>
  );
}
