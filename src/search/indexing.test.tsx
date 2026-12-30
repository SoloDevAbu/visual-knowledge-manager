import { expect, it, vi } from "vitest";
import { extract, indexer, truncate, type Job } from "./indexing";
const data = new TextEncoder().encode("# Creek\n| flow |\n- [x] Measure");
const job: Job = {
  id: "a",
  workspace: "w",
  name: "field.md",
  hash: "h",
  bytes: data.length,
  revision: 1,
  media: "text/plain",
};
it("extracts local UTF-8 Markdown and bounds multibyte results", async () => {
  expect(await extract(job, data, new AbortController().signal)).toContain(
    "[x] Measure",
  );
  expect(
    new TextEncoder().encode(truncate("日".repeat(90000))).length,
  ).toBeLessThanOrEqual(163840);
});
it("serializes work, rejects corrupt input and sleeps until the next event", async () => {
  const jobs = [job, { ...job, bytes: 1 }];
  const next = vi.fn(async () => jobs.shift() ?? null);
  const finish = vi.fn(async () => {});
  const report = vi.fn();
  const service = indexer({ next, read: async () => data, finish }, report);
  await Promise.all([service.wake(), service.wake()]);
  expect(finish).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenLastCalledWith({ ...job, bytes: 1 }, null);
  expect(next).toHaveBeenCalledTimes(4);
  expect(report).not.toHaveBeenCalled();
});
it("leaves an interrupted document available for restart", async () => {
  const finish = vi.fn(async () => {});
  const report = vi.fn();
  const service = indexer(
    {
      next: async () => job,
      read: async () => {
        service.stop();
        return data;
      },
      finish,
    },
    report,
  );
  await service.wake();
  expect(finish).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});
