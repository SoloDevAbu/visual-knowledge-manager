import { createRoot } from "react-dom/client";
import { Shell } from "./app/Shell";
import { ErrorBoundary } from "./shared/ErrorBoundary";
import "./style.css";

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <Shell />
  </ErrorBoundary>,
);
