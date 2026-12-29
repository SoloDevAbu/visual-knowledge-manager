import { it, expect } from "vitest";
import { clear, latest, refresh } from "./filePaint";
it("ignores late file checks and releases updates at board teardown", () => {
  const a = {
    id: "a",
    media: "image/jpeg",
    status: "available" as const,
    linked: true,
    bytes: 10,
    revision: 2,
  };
  const b = { ...a, revision: 3, status: "missing" as const };
  refresh(b);
  refresh(a);
  expect(latest(a)).toEqual(b);
  const restored = { ...a, revision: 4 };
  expect(latest(restored)).toEqual(restored);
  clear();
  expect(latest(a)).toEqual(a);
});
