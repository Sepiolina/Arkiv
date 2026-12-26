import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyTheme } from "./context/ThemeContext";
import { canDrawArkiv, viewerUpdateHint } from "./platform";
import "./index.css";

const rootElement = document.getElementById("root");

if (rootElement && !canDrawArkiv()) {
  // Styled by hand: the stylesheet doesn't work here.
  ReactDOM.createRoot(rootElement).render(
    <div style={{ maxWidth: 460, margin: "80px auto", padding: 24, font: "15px/1.5 sans-serif", color: "#f5f5f5", background: "#0d0e12" }}>
      <h1 style={{ fontSize: 20 }}>This computer needs an update first</h1>
      <p>Arkiv draws its window with a part of your system that is too old here. Your files are fine.</p>
      <p>{viewerUpdateHint()}</p>
    </div>
  );
} else if (rootElement) {
  applyTheme();
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <ErrorBoundary fullScreen label="Arkiv">
        <App />
      </ErrorBoundary>
    </React.StrictMode>
  );
}
