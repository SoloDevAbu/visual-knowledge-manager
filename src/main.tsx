import { createRoot } from "react-dom/client";
import { Shell } from "./app/Shell";
import { ErrorBoundary } from "./shared/ErrorBoundary";
import "./style.css";

if (location.search === "?capture")
  void import("./capture/Capture").then(({ mount }) => mount());
else
  createRoot(document.getElementById("root")!).render(
    <ErrorBoundary>
      <Shell />
    </ErrorBoundary>,
  );
