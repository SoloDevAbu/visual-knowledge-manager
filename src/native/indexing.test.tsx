import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { indexingError, retryIndexing, startIndexing } from "./indexing";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("coalesces commits, sleeps, retries failures, releases tickets and resumes after restart", async () => {
  vi.useFakeTimers();
  const ipc = vi.mocked(invoke);
  const bytes = new TextEncoder().encode("Station 3").buffer;
  const job = { token: "new", media: "text/plain", bytes: bytes.byteLength };
  let stop = startIndexing();
  try {
    expect(startIndexing()).toBe(stop);
    ipc.mockResolvedValueOnce({ failed: false });
    for (let i = 0; i < 20; i++)
      window.dispatchEvent(new Event("search-changed"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(ipc).toHaveBeenCalledTimes(1);
    ipc
      .mockResolvedValueOnce(job)
      .mockRejectedValueOnce("missing")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ failed: true });
    window.dispatchEvent(new Event("search-changed"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(ipc).toHaveBeenCalledWith("index_finish", {
      token: "new",
      body: null,
    });
    expect(indexingError()).toBe(true);
    ipc
      .mockResolvedValueOnce(job)
      .mockImplementationOnce(async () => {
        stop();
        return bytes;
      })
      .mockResolvedValueOnce(null);
    retryIndexing();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ipc).toHaveBeenCalledWith("index_next", { retry: true });
    expect(ipc).toHaveBeenLastCalledWith("index_close", { token: "new" });
    ipc
      .mockResolvedValueOnce({ ...job, token: "restart" })
      .mockResolvedValueOnce(bytes)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ failed: false });
    stop = startIndexing();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ipc).toHaveBeenCalledWith("index_finish", {
      token: "restart",
      body: "Station 3",
    });
    expect(indexingError()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stop();
    vi.useRealTimers();
  }
});
