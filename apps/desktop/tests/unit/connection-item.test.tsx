import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildConnectionString,
  ConnectionItem,
} from "@/components/connections/connection-item";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useConnections } from "@/hooks/use-connections";
import { useWorkspace } from "@/hooks/use-workspace";
import type { ConnectionConfig } from "@/shared/types/connection";

vi.mock("@/hooks/use-connections", () => ({
  useConnections: vi.fn(),
}));

vi.mock("@/hooks/use-workspace", () => ({
  useWorkspace: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

const uriConnection: ConnectionConfig = {
  id: "conn-1",
  label: "Local",
  favourite: false,
  mode: "uri",
  uri: "postgresql://postgres:secret@localhost:5432/app",
};

const fieldConnection: ConnectionConfig = {
  id: "conn-2",
  label: "Field Local",
  favourite: false,
  mode: "fields",
  fields: {
    host: "localhost",
    port: 5432,
    database: "app db",
    user: "app user",
    password: "sec/ret",
  },
};

describe("ConnectionItem", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useConnections).mockReturnValue({
      connections: [],
      loading: false,
      refresh: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      hide: vi.fn(),
      unhide: vi.fn(),
      toggleFavourite: vi.fn(),
      testConnection: vi.fn(),
      getSchemaTree: vi.fn(),
    });

    vi.mocked(useWorkspace).mockReturnValue({
      tabs: [],
      activeTabId: null,
      schemaCache: {},
      setActiveTab: vi.fn(),
      closeTab: vi.fn(),
      closeConnectionTabs: vi.fn(),
      closeAllTabs: vi.fn(),
      moveTab: vi.fn(),
      openTab: vi.fn(),
      forceOpenTab: vi.fn(),
      navigateToView: vi.fn(),
      refreshSchemaTree: vi.fn(),
      refreshSchemaTreeWithStatus: vi
        .fn()
        .mockResolvedValue({ ok: true, data: [] }),
      refreshTabs: vi.fn(),
      relationSessions: {},
      updateRelationSession: vi.fn(),
      rolesRevision: 0,
      notifyRolesChanged: vi.fn(),
    });

    Object.assign(window, {
      connectionApi: {
        getById: vi
          .fn()
          .mockResolvedValue({ success: true, data: uriConnection }),
      },
      clipboardApi: {
        writeText: vi.fn().mockResolvedValue({ success: true }),
      },
    });
  });

  it("copies the stored URI, not the redacted list copy, from the context menu", async () => {
    const user = userEvent.setup();
    // The sidebar list strips secrets, so the item must fetch the stored copy.
    const listedConnection: ConnectionConfig = { ...uriConnection, uri: "" };

    render(
      <TooltipProvider>
        <ConnectionItem
          connection={listedConnection}
          onEdit={vi.fn()}
          connected={false}
          onConnectedChange={vi.fn()}
        />
      </TooltipProvider>,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(
      await screen.findByRole("menuitem", {
        name: "Copy connection string",
      }),
    );

    await waitFor(() =>
      expect(window.clipboardApi.writeText).toHaveBeenCalledWith(
        "postgresql://postgres:secret@localhost:5432/app",
      ),
    );
    expect(window.connectionApi.getById).toHaveBeenCalledWith("conn-1");
  });

  it("builds a PostgreSQL URL from individual connection fields", () => {
    expect(buildConnectionString(fieldConnection)).toBe(
      "postgresql://app%20user:sec%2Fret@localhost:5432/app%20db",
    );
  });

  function renderDeletableItem(onConnectedChange = vi.fn()) {
    render(
      <TooltipProvider>
        <ConnectionItem
          connection={uriConnection}
          onEdit={vi.fn()}
          connected={true}
          onConnectedChange={onConnectedChange}
        />
      </TooltipProvider>,
    );
  }

  async function confirmDelete(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await user.click(
      screen.getByRole("button", { name: "Delete saved connection" }),
    );
  }

  /** The options passed with the "Deleted" toast: its Undo action and close callbacks. */
  function deletedToastOptions() {
    const call = vi
      .mocked(toast.success)
      .mock.calls.find(([message]) => message === 'Deleted "Local"');
    expect(call).toBeDefined();
    return call![1] as unknown as {
      action: { onClick: () => void };
      onAutoClose: () => void;
      onDismiss: () => void;
    };
  }

  function mockConnectionActions(remove: ReturnType<typeof vi.fn>) {
    const hide = vi.fn();
    const unhide = vi.fn();
    const closeConnectionTabs = vi.fn();
    vi.mocked(useConnections).mockReturnValue({
      ...vi.mocked(useConnections)(),
      remove,
      hide,
      unhide,
    });
    vi.mocked(useWorkspace).mockReturnValue({
      ...vi.mocked(useWorkspace)(),
      closeConnectionTabs,
    });
    return { hide, unhide, closeConnectionTabs };
  }

  it("hides the connection on confirm and deletes it when the toast closes", async () => {
    const user = userEvent.setup();
    const remove = vi.fn().mockResolvedValue(true);
    const { hide, closeConnectionTabs } = mockConnectionActions(remove);
    const onConnectedChange = vi.fn();

    renderDeletableItem(onConnectedChange);
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(hide).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: "Delete saved connection" }),
    );

    expect(hide).toHaveBeenCalledWith("conn-1");
    expect(closeConnectionTabs).toHaveBeenCalledWith("conn-1");
    expect(onConnectedChange).toHaveBeenCalledWith(false);
    // The delete waits for the Undo window.
    expect(remove).not.toHaveBeenCalled();

    deletedToastOptions().onAutoClose();
    await waitFor(() => expect(remove).toHaveBeenCalledWith("conn-1"));
    // A later dismiss of the same toast must not delete twice.
    deletedToastOptions().onDismiss();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("restores the connection on Undo and never deletes it", async () => {
    const user = userEvent.setup();
    const remove = vi.fn().mockResolvedValue(true);
    const { unhide } = mockConnectionActions(remove);

    renderDeletableItem();
    await confirmDelete(user);

    const options = deletedToastOptions();
    options.action.onClick();
    options.onDismiss();

    expect(unhide).toHaveBeenCalledWith("conn-1");
    expect(remove).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Restored "Local"');
  });

  it("reports a delete that fails once the toast closes", async () => {
    const user = userEvent.setup();
    const remove = vi.fn().mockResolvedValue(false);
    mockConnectionActions(remove);

    renderDeletableItem();
    await confirmDelete(user);
    deletedToastOptions().onAutoClose();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Failed to delete "Local"'),
    );
  });
});
