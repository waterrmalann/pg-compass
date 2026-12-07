import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RoleList } from "@/components/workspace/rbac/role-list";
import type { PgRole } from "@/shared/types/roles";

function role(name: string, overrides: Partial<PgRole> = {}): PgRole {
  return {
    name,
    isSuperuser: false,
    canLogin: true,
    canCreateRole: false,
    canCreateDb: false,
    inherit: true,
    connectionLimit: -1,
    validUntil: null,
    hasPassword: true,
    canReplicate: false,
    canBypassRls: false,
    description: null,
    ...overrides,
  };
}

function listProps(roles: PgRole[], selectedRoleName: string | null) {
  return {
    roles,
    selectedRoleName,
    onSelectRole: vi.fn(),
    search: "",
    onSearchChange: vi.fn(),
    isAdmin: true,
  };
}

function activeTab(): string {
  const selected = screen
    .getAllByRole("tab")
    .find((tab) => tab.getAttribute("aria-selected") === "true");
  return selected?.textContent ?? "";
}

describe("RoleList category tabs", () => {
  it("keeps the chosen tab when the roles snapshot refreshes", async () => {
    const user = userEvent.setup();
    const initialRoles = [role("alice"), role("readers", { canLogin: false })];
    const { rerender } = render(
      <RoleList {...listProps(initialRoles, "alice")} />,
    );
    expect(activeTab()).toMatch(/^Users/);

    await user.click(screen.getByRole("tab", { name: /Roles/ }));
    expect(activeTab()).toMatch(/^Roles/);

    // A new group role was created; the snapshot refresh brings a new array.
    const refreshedRoles = [
      ...initialRoles,
      role("writers", { canLogin: false }),
    ];
    rerender(<RoleList {...listProps(refreshedRoles, "alice")} />);

    expect(activeTab()).toMatch(/^Roles/);
    expect(screen.getByText("writers")).toBeInTheDocument();
  });

  it("follows a newly selected role once it appears in the snapshot", () => {
    const initialRoles = [role("alice")];
    const { rerender } = render(
      <RoleList {...listProps(initialRoles, "alice")} />,
    );
    expect(activeTab()).toMatch(/^Users/);

    // The created role is selected before the refreshed snapshot arrives.
    rerender(<RoleList {...listProps(initialRoles, "writers")} />);
    expect(activeTab()).toMatch(/^Users/);

    const refreshedRoles = [
      ...initialRoles,
      role("writers", { canLogin: false }),
    ];
    rerender(<RoleList {...listProps(refreshedRoles, "writers")} />);
    expect(activeTab()).toMatch(/^Roles/);
  });
});
