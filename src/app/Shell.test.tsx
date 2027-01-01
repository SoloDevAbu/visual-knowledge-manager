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
  const handler = vi.fn((cmd: string) => (cmd === "initialize" ? startup : []));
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
  expect(
    await screen.findByRole("checkbox", { name: "Dark theme" }),
  ).toBeDefined();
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
    layout: { width: 244, collapsed: false, list: false, sort: "manual" },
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
    if (!preferences) return [];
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
  mockIPC((cmd, args) =>
    cmd === "initialize"
      ? startup
      : JSON.parse((args as { request: string }).request).op === "save"
        ? Promise.reject("disk")
        : [],
  );
  render(<Shell />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Use light theme" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Check free space",
  );
  expect(screen.getByRole("button", { name: "Use light theme" })).toBeDefined();
});

it("discards a late board response after navigation and merges layout and theme writes", async () => {
  vi.stubGlobal("isTauri", true);
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const workspace = {
    kind: "workspace",
    workspace: startup.preferences.workspace,
    id: startup.preferences.workspace,
    title: "Home",
    revision: 1,
    icon: 0,
    color: 1,
  };
  const writes: (typeof startup.preferences)[] = [];
  let requested = false;
  mockIPC(async (cmd, args) => {
    if (cmd === "initialize") return startup;
    const request = JSON.parse((args as { request: string }).request);
    if (request.op === "trail") {
      if (request.kind === "board") {
        requested = true;
        await blocked;
        return [
          workspace,
          {
            ...workspace,
            kind: "board",
            id: startup.preferences.board,
            title: "Old board",
          },
        ];
      }
      return [workspace];
    }
    if (request.op === "browse") return [];
    if (request.op !== "save") throw Error("unexpected command");
    writes.push(request.preferences);
    if (writes.length === 1) await blocked;
    return {
      ...request.preferences,
      revision: request.preferences.revision + 1,
    };
  });
  render(<Shell />);
  await screen.findByText("Local · v0.1.0");
  const home = await screen.findByRole("button", { name: "Overview" });
  expect(requested).toBe(true);
  fireEvent.click(home);
  fireEvent.click(
    await screen.findByRole("button", { name: "Use light theme" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "List view" }));
  fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
  expect(writes).toHaveLength(1);
  release();
  await screen.findByText("Local · v0.1.0");
  expect(writes[1]).toEqual({
    ...startup.preferences,
    board: null,
    theme: "light",
    revision: 4,
    layout: { ...startup.preferences.layout, list: true, collapsed: true },
  });
  expect(screen.queryByText("Old board")).toBeNull();
  expect(screen.getByRole("heading", { name: "Overview" })).toBeDefined();
});
