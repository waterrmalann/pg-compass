import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_SETTINGS } from "@/shared/types/settings";
import { parseQueryTimeoutSeconds } from "@/components/settings/query-timeout-setting";

const getSettings = vi.fn();
vi.mock("@/main/settings-store", () => ({
  getSettings: () => getSettings(),
}));

function settingsWithTimeout(queryTimeoutSeconds: number) {
  return {
    ...DEFAULT_APP_SETTINGS,
    general: { ...DEFAULT_APP_SETTINGS.general, queryTimeoutSeconds },
  };
}

describe("applyQueryTimeout", () => {
  beforeEach(() => {
    getSettings.mockReset();
  });

  it("tightens the transaction-local statement timeout to the current setting", async () => {
    const { applyQueryTimeout } = await import("@/main/query-timeout");
    getSettings.mockReturnValue(settingsWithTimeout(45));
    const query = vi.fn(async () => ({ rows: [{ applied: true }] }));

    await expect(applyQueryTimeout({ query } as never)).resolves.toBe(45);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, values] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("set_config('statement_timeout'");
    expect(sql).toContain("true)");
    expect(values).toEqual(["45000"]);
  });

  it("returns 0 when a stricter server, database or role timeout is kept", async () => {
    const { applyQueryTimeout } = await import("@/main/query-timeout");
    getSettings.mockReturnValue(settingsWithTimeout(45));
    const query = vi.fn(async () => ({ rows: [{ applied: false }] }));

    await expect(applyQueryTimeout({ query } as never)).resolves.toBe(0);
  });

  it("sets nothing when the timeout is 0, leaving server defaults in force", async () => {
    const { applyQueryTimeout } = await import("@/main/query-timeout");
    getSettings.mockReturnValue(settingsWithTimeout(0));
    const query = vi.fn();

    await expect(applyQueryTimeout({ query } as never)).resolves.toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it("re-reads the setting on every call", async () => {
    const { readQueryTimeoutSeconds } = await import("@/main/query-timeout");
    getSettings.mockReturnValueOnce(settingsWithTimeout(10));
    getSettings.mockReturnValueOnce(settingsWithTimeout(20));

    expect(readQueryTimeoutSeconds()).toBe(10);
    expect(readQueryTimeoutSeconds()).toBe(20);
  });

  it.each([
    [86_401, 86_400],
    [1e12, 86_400],
    [-5, 0],
    [1.5, 30],
    [Number.NaN, 30],
    [Number.POSITIVE_INFINITY, 30],
    ["60", 30],
    [undefined, 30],
  ])(
    "bounds a hand-edited stored timeout of %s to %s",
    async (stored, expected) => {
      const { readQueryTimeoutSeconds } = await import("@/main/query-timeout");
      getSettings.mockReturnValue(settingsWithTimeout(stored as number));

      expect(readQueryTimeoutSeconds()).toBe(expected);
    },
  );

  it("names the server's statement_timeout when the app limit was not applied", async () => {
    const { serverQueryTimeoutError } = await import("@/main/query-timeout");
    expect(serverQueryTimeoutError().message).toMatch(
      /server's statement_timeout/,
    );
  });

  it("names the timeout and where to change it", async () => {
    const { queryTimeoutError } = await import("@/main/query-timeout");
    expect(queryTimeoutError(30).message).toMatch(
      /Query exceeded the 30 s timeout set in Settings/,
    );
  });
});

describe("parseQueryTimeoutSeconds", () => {
  it("accepts whole seconds from 0 to one day", () => {
    expect(parseQueryTimeoutSeconds("0")).toBe(0);
    expect(parseQueryTimeoutSeconds(" 30 ")).toBe(30);
    expect(parseQueryTimeoutSeconds("86400")).toBe(86_400);
  });

  it("rejects anything else", () => {
    for (const draft of ["", "-1", "1.5", "abc", "86401", "1e3"]) {
      expect(parseQueryTimeoutSeconds(draft)).toBeNull();
    }
  });
});
