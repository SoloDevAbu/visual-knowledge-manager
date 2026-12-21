import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../shared/ErrorBoundary";
import { Shell } from "./Shell";

afterEach(() => {
  cleanup();
  clearMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("shows the native version from the exact command", async () => {
  vi.stubGlobal("isTauri", true);
  const handler = vi.fn(() => "0.1.0");
  mockIPC(handler);
  render(<Shell />);
  await screen.findByText("Local · v0.1.0");
  expect(handler.mock.calls[0]?.at(0)).toBe("initialize");
});
it("keeps settings accessible without disclosing internal errors", async () => {
  vi.stubGlobal("isTauri", true);
  mockIPC(() => Promise.reject(new Error("/private/file")));
  render(<Shell />);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Local storage unavailable",
  );
  expect(screen.queryByText(/private/)).toBeNull();
  fireEvent.click(screen.getByText("Settings"));
  expect(screen.getByRole("checkbox")).toBeDefined();
});
it("offers recovery on render failures", () => {
  function Broken(): never {
    throw Error("sensitive");
  }
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(
    <ErrorBoundary>
      <Broken />
    </ErrorBoundary>,
  );
  expect(screen.getByRole("alert").textContent).toContain("Reload application");
  expect(screen.queryByText(/sensitive/)).toBeNull();
});
