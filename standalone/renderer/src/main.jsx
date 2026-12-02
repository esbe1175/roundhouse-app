import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { APP_THEME } from "../../shared/theme.mjs";
import "./styles/ui.css";
import "./styles/theme.css";
import "./styles/main.scss";

Object.entries(APP_THEME).forEach(([key, value]) => document.documentElement.style.setProperty(key, value));

class ErrorBoundary extends React.Component {
  state = { error: null };
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    if (this.state.error)
      return (
        <main className="rh-failure">
          <h1>Application error</h1>
          <p>{this.state.error.message}</p>
          <button onClick={() => window.location.reload()}>Reload Roundhouse</button>
        </main>
      );
    return this.props.children;
  }
}
createRoot(document.getElementById("root")).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
