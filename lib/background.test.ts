import { describe, it, expect, vi, beforeEach } from "vitest";

const after = vi.fn();
vi.mock("next/server", () => ({ after: (...args: unknown[]) => after(...args) }));

import { keepAlive } from "./background";

beforeEach(() => {
  after.mockReset();
});

describe("keepAlive", () => {
  it("hands the work to the platform so the function is not paused mid-way", async () => {
    let finish!: (v: string) => void;
    const work = new Promise<string>((r) => (finish = r));
    const returned = keepAlive(work);
    expect(returned).toBe(work);
    expect(after).toHaveBeenCalledTimes(1);

    const held = after.mock.calls[0][0] as Promise<unknown>;
    let settled = false;
    void held.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false); // still held open while the work runs
    finish("done");
    await held;
    expect(settled).toBe(true);
    await expect(returned).resolves.toBe("done");
  });

  it("the held promise never rejects, while the caller still sees the failure", async () => {
    const work = Promise.reject(new Error("write failed"));
    const returned = keepAlive(work);
    await expect(after.mock.calls[0][0]).resolves.toBeUndefined();
    await expect(returned).rejects.toThrow("write failed");
  });

  it("outside a request (scripts, tests) it just returns the work", async () => {
    after.mockImplementation(() => {
      throw new Error("`after` was called outside a request scope");
    });
    await expect(keepAlive(Promise.resolve(7))).resolves.toBe(7);
  });
});
