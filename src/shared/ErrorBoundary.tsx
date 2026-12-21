import { Component, type ReactNode } from "react";
export class ErrorBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <section role="alert" className="p-10">
        <h1>Unable to display the workspace</h1>
        <button onClick={() => location.reload()}>Reload application</button>
      </section>
    ) : (
      this.props.children
    );
  }
}
