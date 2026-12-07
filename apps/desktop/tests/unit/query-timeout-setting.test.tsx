import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
} from "@/shared/types/settings";

const mocks = vi.hoisted(() => ({
  settings: null as AppSettings | null,
  updateSettings: vi.fn(),
}));

vi.mock("@/hooks/use-settings", () => ({
  useSettings: () => ({
    settings: mocks.settings,
    updateSettings: mocks.updateSettings,
  }),
}));

import { QueryTimeoutSetting } from "@/components/settings/query-timeout-setting";

const HINT = "Whole seconds from 0 to 86,400";

function renderSetting() {
  render(<QueryTimeoutSetting />);
  return screen.getByLabelText("Query timeout");
}

async function typeDraft(input: HTMLElement, draft: string) {
  const user = userEvent.setup();
  await user.clear(input);
  if (draft) await user.type(input, draft);
  return user;
}

describe("query timeout setting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settings = {
      ...DEFAULT_APP_SETTINGS,
      general: { ...DEFAULT_APP_SETTINGS.general, queryTimeoutSeconds: 30 },
    };
  });

  it("saves a valid value on Enter", async () => {
    const input = renderSetting();
    const user = await typeDraft(input, "45");
    await user.keyboard("{Enter}");

    expect(mocks.updateSettings).toHaveBeenCalledWith({
      general: { queryTimeoutSeconds: 45 },
    });
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it.each(["-1", "1.5", "90000"])(
    "keeps the invalid draft %s on blur, marks it invalid and does not save",
    async (draft) => {
      const input = renderSetting();
      const user = await typeDraft(input, draft);
      await user.tab();

      expect(input).toHaveValue(draft);
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByText(HINT)).toBeVisible();
      expect(input).toHaveAccessibleDescription(HINT);
      expect(mocks.updateSettings).not.toHaveBeenCalled();
    },
  );

  it("does not save an invalid draft on Enter", async () => {
    const input = renderSetting();
    const user = await typeDraft(input, "-1");
    await user.keyboard("{Enter}");

    expect(input).toHaveValue("-1");
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("reverts an invalid draft to the saved value on Escape", async () => {
    const input = renderSetting();
    const user = await typeDraft(input, "1.5");
    await user.keyboard("{Escape}");

    expect(input).toHaveValue("30");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(HINT)).toBeNull();
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });
});
