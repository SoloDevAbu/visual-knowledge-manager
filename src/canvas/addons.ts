import type { Advanced } from "./advanced";
import { install } from "../drawing/Toolbar";
export * as ink from "../drawing/vector";
export * as container from "../organization/container";
export function mount(port: Advanced) {
  let mounted = false;
  port.organize = () => {
    if (mounted) return;
    mounted = true;
    void import("../organization/Organization").then((m) => {
      if (!port.signal.aborted) {
        port.organize = m.install(port);
        port.organize();
      }
    });
  };
  install(port);
}
