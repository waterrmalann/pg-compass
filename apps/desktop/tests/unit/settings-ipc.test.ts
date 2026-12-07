import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsChannels } from "@/shared/constants/ipc-channels";
import { DEFAULT_APP_SETTINGS } from "@/shared/types/settings";

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: mocks.handle },
}));

vi.mock("@/main/settings-store", () => ({
  getSettings: mocks.getSettings,
  updateSettings: mocks.updateSettings,
}));

import { configureIpcSecurity } from "@/main/ipc-security";
import { registerSettingsHandlers } from "@/main/settings-ipc";

const RENDERER_URL = "file:///app/index.html";

function createEvent(url = RENDERER_URL) {
  const mainFrame = { url };
  return { senderFrame: mainFrame, sender: { id: 1, mainFrame } };
}

type Handler = (event: unknown, ...args: unknown[]) => unknown;

function getHandler(channel: string): Handler {
  const call = mocks.handle.mock.calls.find(([name]) => name === channel);
  if (!call) throw new Error(`No handler registered for ${channel}`);
  return call[1] as Handler;
}

describe("settings IPC handlers", () => {
  const onSettingsUpdated = vi.fn();

  beforeEach(() => {
    mocks.handle.mockReset();
    mocks.getSettings.mockReset();
    mocks.updateSettings.mockReset();
    onSettingsUpdated.mockReset();
    configureIpcSecurity(RENDERER_URL);
    registerSettingsHandlers(onSettingsUpdated);
  });

  it("registers every settings channel", () => {
    const registered = mocks.handle.mock.calls.map(([name]) => name as string);
    expect(registered.sort()).toEqual(Object.values(SettingsChannels).sort());
  });

  it.each(Object.values(SettingsChannels))(
    "rejects %s from an untrusted renderer before touching the store",
    (channel) => {
      const untrusted = createEvent("https://evil.example/");
      expect(() => getHandler(channel)(untrusted, {})).toThrow(
        /untrusted renderer/,
      );
      expect(mocks.getSettings).not.toHaveBeenCalled();
      expect(mocks.updateSettings).not.toHaveBeenCalled();
    },
  );

  it("returns the stored settings", () => {
    mocks.getSettings.mockReturnValue(DEFAULT_APP_SETTINGS);
    expect(getHandler(SettingsChannels.GET)(createEvent())).toEqual({
      success: true,
      data: DEFAULT_APP_SETTINGS,
    });
  });

  it("reports a store read failure as an error result", () => {
    mocks.getSettings.mockImplementation(() => {
      throw new Error("store is corrupt");
    });
    expect(getHandler(SettingsChannels.GET)(createEvent())).toEqual({
      success: false,
      error: "store is corrupt",
    });
  });

  it("applies a valid patch and notifies the main process", () => {
    const updated = {
      ...DEFAULT_APP_SETTINGS,
      general: { ...DEFAULT_APP_SETTINGS.general, readOnlyMode: true },
    };
    mocks.updateSettings.mockReturnValue(updated);
    const patch = { general: { readOnlyMode: true } };

    const result = getHandler(SettingsChannels.UPDATE)(createEvent(), patch);

    expect(result).toEqual({ success: true, data: updated });
    expect(mocks.updateSettings).toHaveBeenCalledWith(patch);
    expect(onSettingsUpdated).toHaveBeenCalledWith(updated);
  });

  it.each([
    ["a non-object patch", "dark", /must be an object/],
    ["an unknown section", { network: {} }, /network is not allowed/],
    [
      "an unknown general key",
      { general: { allowWrites: true } },
      /allowWrites is not allowed/,
    ],
    [
      "a non-boolean read-only flag",
      { general: { readOnlyMode: "no" } },
      /readOnlyMode must be a boolean/,
    ],
    ["an unknown theme", { appearance: { theme: "neon" } }, /theme is invalid/],
    [
      "an out-of-range sidebar width",
      { appearance: { sidebarWidth: 10 } },
      /sidebarWidth must be an integer/,
    ],
  ])("rejects %s without writing settings", (_label, patch, message) => {
    const result = getHandler(SettingsChannels.UPDATE)(
      createEvent(),
      patch,
    ) as { success: boolean; error: string };

    expect(result.success).toBe(false);
    expect(result.error).toMatch(message);
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    expect(onSettingsUpdated).not.toHaveBeenCalled();
  });

  it("does not notify when the store rejects the update", () => {
    mocks.updateSettings.mockImplementation(() => {
      throw new Error("disk full");
    });
    const result = getHandler(SettingsChannels.UPDATE)(createEvent(), {
      general: { readOnlyMode: false },
    });
    expect(result).toEqual({ success: false, error: "disk full" });
    expect(onSettingsUpdated).not.toHaveBeenCalled();
  });
});
