import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConnectionFormDialog,
  tryParsePostgresUrl,
  validateConnectionInput,
  validateSshInput,
} from "@/components/connections/connection-form-dialog";
import { useConnections } from "@/hooks/use-connections";
import { useWorkspace } from "@/hooks/use-workspace";
import type { ConnectionConfig } from "@/shared/types/connection";

vi.mock("@/hooks/use-connections", () => ({
  useConnections: vi.fn(),
}));

vi.mock("@/hooks/use-workspace", () => ({
  useWorkspace: vi.fn(),
}));

describe("ConnectionFormDialog helpers", () => {
  it("parses postgres URLs pasted into the host field", () => {
    expect(
      tryParsePostgresUrl(
        "postgresql://postgres:secret@localhost:5433/pg_compass",
      ),
    ).toEqual({
      host: "localhost",
      port: 5433,
      database: "pg_compass",
      user: "postgres",
      password: "secret",
    });
  });

  it("decodes percent-encoded user, password and database in pasted URLs", () => {
    expect(
      tryParsePostgresUrl("postgresql://app%40corp:p%40ss@db.local/app%20db"),
    ).toEqual({
      host: "db.local",
      port: 5432,
      database: "app db",
      user: "app@corp",
      password: "p@ss",
    });
  });

  it("returns no errors for a valid URI or complete fields", () => {
    expect(
      validateConnectionInput("uri", "postgres://localhost/app", {
        host: "",
        port: 0,
        database: "",
        user: "",
        password: "",
      }),
    ).toEqual({});

    expect(
      validateConnectionInput("fields", "", {
        host: "localhost",
        port: 5432,
        database: "app",
        user: "postgres",
        password: "",
      }),
    ).toEqual({});
  });

  it("rejects a URI without a postgres scheme", () => {
    expect(
      validateConnectionInput("uri", "mysql://localhost/app", {
        host: "localhost",
        port: 5432,
        database: "app",
        user: "postgres",
        password: "",
      }),
    ).toEqual({ uri: "URI must start with postgres:// or postgresql://" });
  });

  it("validates both URI and individual-field modes", () => {
    expect(
      validateConnectionInput("uri", "", {
        host: "",
        port: 5432,
        database: "",
        user: "",
        password: "",
      }),
    ).toEqual({ uri: "Connection URI is required." });

    expect(
      validateConnectionInput("fields", "", {
        host: "",
        port: 70000,
        database: "",
        user: "",
        password: "",
      }),
    ).toEqual({
      host: "Host is required.",
      database: "Database name is required.",
      port: "Port must be a number between 1 and 65535.",
    });
  });
});

describe("ConnectionFormDialog SSH tunnel", () => {
  const update = vi.fn();

  const sshConnection: ConnectionConfig = {
    id: "conn-ssh",
    label: "Behind bastion",
    favourite: false,
    mode: "uri",
    uri: "postgresql://postgres:secret@db.internal:5432/app",
    ssh: {
      enabled: true,
      host: "bastion.example.com",
      port: 22,
      user: "deploy",
      authMethod: "password",
      password: "tunnel-secret",
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    update.mockResolvedValue(sshConnection);
    vi.mocked(useConnections).mockReturnValue({
      update,
      create: vi.fn(),
    } as unknown as ReturnType<typeof useConnections>);
    vi.mocked(useWorkspace).mockReturnValue({
      refreshTabs: vi.fn(),
    } as unknown as ReturnType<typeof useWorkspace>);
  });

  it("keeps a saved SSH tunnel when the connection is saved", async () => {
    const user = userEvent.setup();
    render(
      <ConnectionFormDialog
        open
        onOpenChange={vi.fn()}
        editConnection={sshConnection}
      />,
    );

    // The advanced section opens for a connection that uses a tunnel.
    expect(screen.getByLabelText("SSH host")).toHaveValue(
      "bastion.example.com",
    );

    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const savedInput = update.mock.calls[0]![1];
    expect(savedInput.ssh).toEqual(sshConnection.ssh);
  });

  it("requires the SSH host, user and key file before saving", async () => {
    const user = userEvent.setup();
    render(
      <ConnectionFormDialog
        open
        onOpenChange={vi.fn()}
        editConnection={{
          ...sshConnection,
          ssh: {
            ...sshConnection.ssh!,
            host: " ",
            user: "",
            authMethod: "privateKey",
            password: undefined,
          },
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(screen.getByText("SSH host is required.")).toBeInTheDocument();
    expect(screen.getByText("SSH user is required.")).toBeInTheDocument();
    expect(screen.getByText("Choose a private key file.")).toBeInTheDocument();
    expect(screen.getByLabelText("SSH host")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(update).not.toHaveBeenCalled();
  });
});

describe("validateSshInput", () => {
  const ssh = {
    enabled: true,
    host: "bastion",
    port: 22,
    user: "deploy",
    authMethod: "password" as const,
  };

  it("accepts a complete tunnel and ignores a disabled one", () => {
    expect(validateSshInput(ssh)).toEqual({});
    expect(validateSshInput({ ...ssh, enabled: false, host: "" })).toEqual({});
  });

  it("rejects an out-of-range port", () => {
    expect(validateSshInput({ ...ssh, port: 70000 })).toEqual({
      sshPort: "SSH port must be a number between 1 and 65535.",
    });
  });
});
