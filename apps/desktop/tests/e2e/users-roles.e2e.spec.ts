import fs from "node:fs";
import path from "node:path";
import {
  test,
  expect as baseExpect,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { Client } from "pg";
import {
  getRuntimeState,
  launchApp,
  type E2ERuntimeState,
} from "./electron-app";
import { DEFAULT_APP_SETTINGS } from "@/shared/types/settings";

// Every Users snapshot (initial load and the refresh after each change)
// opens one short connection per reachable database, one after another,
// to work out access levels: a few seconds for a few dozen databases.
const SNAPSHOT_TIMEOUT_MS = 30_000;
const expect = baseExpect.configure({ timeout: SNAPSHOT_TIMEOUT_MS });

interface RoleAccess {
  exists: boolean;
  canConnect: boolean;
  canSelectUsers: boolean;
}

async function launch(
  runtime: E2ERuntimeState,
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launchApp({ PG_COMPASS_STORE_DIR: runtime.storeDir });
  const page = await app.firstWindow();
  return { app, page };
}

function writeSettings(storeDir: string, readOnlyMode: boolean): void {
  fs.writeFileSync(
    path.join(storeDir, "settings.json"),
    JSON.stringify(
      {
        settings: {
          ...DEFAULT_APP_SETTINGS,
          general: { ...DEFAULT_APP_SETTINGS.general, readOnlyMode },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
}

async function withDatabase<T>(
  runtime: E2ERuntimeState,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client(runtime.connection.fields);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function readRoleAccess(
  runtime: E2ERuntimeState,
  roleName: string,
): Promise<RoleAccess> {
  return withDatabase(runtime, async (client) => {
    const result = await client.query<RoleAccess>(
      `SELECT
         true AS exists,
         -- PUBLIC can connect by default, so look for the role's own grant.
         EXISTS (
           SELECT 1 FROM pg_database d, aclexplode(d.datacl) acl
           WHERE d.datname = current_database()
             AND acl.grantee = r.oid
             AND acl.privilege_type = 'CONNECT'
         ) AS "canConnect",
         has_table_privilege(r.rolname, 'app.users', 'SELECT') AS "canSelectUsers"
       FROM pg_roles r WHERE r.rolname = $1`,
      [roleName],
    );
    return (
      result.rows[0] ?? {
        exists: false,
        canConnect: false,
        canSelectUsers: false,
      }
    );
  });
}

/** Removes the role and anything granted to it, if a run left it behind. */
async function dropRoleIfPresent(
  runtime: E2ERuntimeState,
  roleName: string,
): Promise<void> {
  await withDatabase(runtime, async (client) => {
    const found = await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname = $1",
      [roleName],
    );
    if (found.rowCount === 0) return;
    await client.query(`DROP OWNED BY "${roleName}"`);
    await client.query(`DROP ROLE "${roleName}"`);
  });
}

async function openUsersView(page: Page): Promise<void> {
  // Room for the role list, the role header actions and the access table.
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.getByRole("button", { name: "Open E2E Database" }).click();
  await expect(page.getByText("Schema name")).toBeVisible();
  await page.getByRole("button", { name: "Manage users and roles" }).click();
  await expect(page.getByText("Signed in as")).toBeVisible();
}

test.skip(
  !process.env.PG_COMPASS_TEST_ADMIN_DATABASE_URL &&
    !process.env.PG_COMPASS_TEST_DATABASE_URL,
  "Set PG_COMPASS_TEST_ADMIN_DATABASE_URL or PG_COMPASS_TEST_DATABASE_URL to run Electron E2E tests.",
);

// The first test waits on several snapshots in a row.
test.describe.configure({ mode: "serial", timeout: 3 * 60_000 });

test("creates a role, changes its database access level, and drops it", async ({
  browserName,
}, testInfo) => {
  test.skip(
    browserName !== "chromium",
    "Electron tests only run with Chromium",
  );
  const runtime = getRuntimeState(testInfo);
  const database = runtime.connection.fields!.database;
  const roleName = `pgc_e2e_${Date.now().toString(36)}`;
  writeSettings(runtime.storeDir, false);

  const { app, page } = await launch(runtime);
  try {
    await openUsersView(page);
    const rolesTab = page.getByRole("tab", { name: /^Roles \d+$/ });
    const groupRolesBefore = Number(
      (await rolesTab.textContent())?.match(/\d+/)?.[0],
    );

    await page.getByRole("button", { name: "New", exact: true }).click();
    const createDialog = page.getByRole("dialog", { name: "New role" });
    await createDialog.getByLabel("Name", { exact: true }).fill(roleName);
    await createDialog.getByRole("button", { name: "Create" }).click();
    await expect(page.getByText(`Created role "${roleName}"`)).toBeVisible();
    await expect(createDialog).toHaveCount(0);
    expect(await readRoleAccess(runtime, roleName)).toEqual({
      exists: true,
      canConnect: false,
      canSelectUsers: false,
    });

    // A role without Login is listed under Roles. Wait for the post-create
    // snapshot refresh first: it switches the list back to the selected
    // role's category.
    await expect(
      page.getByRole("tab", { name: `Roles ${groupRolesBefore + 1}` }),
    ).toBeVisible();
    await rolesTab.click();
    const roleButton = page.getByRole("button", {
      name: roleName,
      exact: true,
    });
    await expect(roleButton).toBeVisible();
    await roleButton.click();
    await expect(
      page.getByRole("heading", { name: roleName, exact: true }),
    ).toBeAttached();

    await page.getByRole("tab", { name: "Database access" }).click();
    const accessLevel = page.getByRole("group", {
      name: `Access level on ${database}`,
      exact: true,
    });
    await expect(
      accessLevel.getByRole("button", { name: "Read only" }),
    ).toBeEnabled();
    await accessLevel.getByRole("button", { name: "Read only" }).click();
    await expect
      .poll(() => readRoleAccess(runtime, roleName))
      .toEqual({ exists: true, canConnect: true, canSelectUsers: true });
    await expect(
      accessLevel.getByRole("button", { name: "Read only" }),
    ).toHaveAttribute("aria-pressed", "true");

    // Revoking everything leaves nothing that would block DROP ROLE.
    await expect(
      accessLevel.getByRole("button", { name: "No access" }),
    ).toBeEnabled();
    await accessLevel.getByRole("button", { name: "No access" }).click();
    await expect
      .poll(() => readRoleAccess(runtime, roleName))
      .toEqual({ exists: true, canConnect: false, canSelectUsers: false });
    await expect(
      accessLevel.getByRole("button", { name: "No access" }),
    ).toHaveAttribute("aria-pressed", "true");

    await expect(page.getByRole("button", { name: "Drop role" })).toBeEnabled();
    await page.getByRole("button", { name: "Drop role" }).click();
    const dropDialog = page.getByRole("dialog", {
      name: `Drop role "${roleName}"?`,
    });
    await dropDialog.getByRole("button", { name: "Drop role" }).click();
    await expect(page.getByText(`Dropped role "${roleName}"`)).toBeVisible();
    await expect
      .poll(async () => (await readRoleAccess(runtime, roleName)).exists)
      .toBe(false);
    await expect(
      page.getByRole("button", { name: roleName, exact: true }),
    ).toHaveCount(0);
  } finally {
    await app.close();
    await dropRoleIfPresent(runtime, roleName);
  }
});

test("read-only mode disables role changes and the main process refuses them", async ({
  browserName,
}, testInfo) => {
  test.skip(
    browserName !== "chromium",
    "Electron tests only run with Chromium",
  );
  const runtime = getRuntimeState(testInfo);
  const roleName = `pgc_e2e_ro_${Date.now().toString(36)}`;
  writeSettings(runtime.storeDir, true);

  const { app, page } = await launch(runtime);
  try {
    await openUsersView(page);

    await expect(
      page.getByText("Read-only mode is on. Turn it off in Settings"),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "New", exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Edit role attributes" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Drop role" }),
    ).toBeDisabled();
    await page.getByRole("tab", { name: "Database access" }).click();
    const levelButtons = page
      .getByRole("group", { name: /^Access level on / })
      .getByRole("button");
    await expect(levelButtons.first()).toBeVisible();
    for (const button of await levelButtons.all()) {
      await expect(button).toBeDisabled();
    }

    // The renderer gate is not the enforcement boundary: the main process
    // refuses the mutation itself.
    const result = await page.evaluate(
      ({ connectionId, name }) =>
        globalThis.window.rolesApi.createRole({
          connectionId,
          name,
          login: false,
        }),
      { connectionId: runtime.connection.id, name: roleName },
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/read-only mode is enabled/);
    expect((await readRoleAccess(runtime, roleName)).exists).toBe(false);
  } finally {
    await app.close();
    await dropRoleIfPresent(runtime, roleName);
    // The store is shared by later specs.
    writeSettings(runtime.storeDir, false);
  }
});
