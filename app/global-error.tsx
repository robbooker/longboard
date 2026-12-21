"use client";
// The very last resort: a crash in the root layout itself. It replaces the whole document, so it
// carries its own <html>, <body> and styles and imports nothing from the rest of the app.
import { useEffect } from "react";

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    console.error("[global-error]", error);
  }, [error]);
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, boxSizing: "border-box", background: "#0b0f0d", color: "#edf5f0", fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif' }}>
        <div role="alert" style={{ maxWidth: 420, textAlign: "center" }}>
          <h1 style={{ margin: "0 0 8px", fontSize: 22, lineHeight: 1.25 }}>Something went wrong.</h1>
          <p style={{ margin: 0, color: "#9fb3a9", fontSize: 15, lineHeight: 1.5 }}>The page could not be shown. If you just placed an order, check your open orders with your broker before placing it again.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{ marginTop: 20, minHeight: 40, padding: "8px 18px", border: "1px solid #65d68a", borderRadius: 10, background: "#65d68a", color: "#102017", font: "inherit", fontWeight: 700, cursor: "pointer" }}
          >
            Reload the page
          </button>
        </div>
      </body>
    </html>
  );
}
