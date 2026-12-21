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
  const handler = vi.fn(() => startup);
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

const startup = {
  version: "0.1.0",
  preferences: {
    theme: "dark",
    workspace: "a".repeat(32),
    board: "b".repeat(32),
    revision: 3,
  },
};

it("restores a selection and serializes rapid theme writes with the latest revision", async () => {
  vi.stubGlobal("isTauri", true);
  const requests: (typeof startup.preferences)[] = [];
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  mockIPC(async (cmd, args) => {
    if (cmd === "initialize") return startup;
    if (cmd !== "storage") throw Error("Unexpected command");
    const { preferences } = JSON.parse((args as { request: string }).request);
    requests.push(preferences);
    await pending;
    return { ...preferences, revision: preferences.revision + 1 };
  });
  render(<Shell />);
  const button = await screen.findByRole("button", { name: "Use light theme" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(requests).toEqual([{ ...startup.preferences, theme: "light" }]);
  release();
  await screen.findByText("Local · v0.1.0");
  expect(requests[1]).toEqual({ ...startup.preferences, revision: 4 });
  expect(button.getAttribute("aria-label")).toBe("Use light theme");
});

it("rolls back the theme and offers recovery on a failed save", async () => {
  vi.stubGlobal("isTauri", true);
  mockIPC((cmd) => (cmd === "initialize" ? startup : Promise.reject("disk")));
  render(<Shell />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Use light theme" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Check free space",
  );
  expect(screen.getByRole("button", { name: "Use light theme" })).toBeDefined();
});
