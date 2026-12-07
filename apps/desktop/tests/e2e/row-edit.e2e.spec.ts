import fs from "node:fs";
import path from "node:path";
import {
  test,
  expect,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { Client } from "pg";
import {
  getRuntimeState,
  launchApp,
  type E2ERuntimeState,
} from "./electron-app";
import { DEFAULT_APP_SETTINGS } from "@/shared/types/settings";

// User 2 belongs to edit.e2e.spec.ts; this spec only touches user 3.
const USER_ID = 3;
const USER_EMAIL = "user3@example.com";
const ORIGINAL = { displayName: "User 3", profileNote: "note 3" };

interface UserRow {
  display_name: string;
  profile_note: string | null;
  status: string;
  email: string;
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

function readUser(runtime: E2ERuntimeState): Promise<UserRow> {
  return withDatabase(runtime, async (client) => {
    const result = await client.query<UserRow>(
      "SELECT display_name, profile_note, status, email FROM app.users WHERE id = $1",
      [USER_ID],
    );
    return result.rows[0]!;
  });
}

async function restoreUser(runtime: E2ERuntimeState): Promise<void> {
  await withDatabase(runtime, (client) =>
    client.query(
      `UPDATE app.users
       SET display_name = $2, profile_note = $3, status = 'active', email = $4
       WHERE id = $1`,
      [USER_ID, ORIGINAL.displayName, ORIGINAL.profileNote, USER_EMAIL],
    ),
  );
}

async function openUsersDataTab(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open E2E Database" }).click();
  await expect(page.getByText("Schema name")).toBeVisible();
  await page.getByRole("row", { name: /app/i }).click();
  await expect(page.getByRole("tab", { name: "Tables" })).toBeVisible();
  await page.getByRole("row", { name: /users/i }).click();
  await expect(page.getByRole("tab", { name: "Data" })).toBeVisible();
  await page.getByRole("tab", { name: "Data" }).click();
  await expect(page.getByText(USER_EMAIL, { exact: true })).toBeVisible();
}

function userRow(page: Page): Locator {
  return page
    .locator('[data-testid="table-data-scroll"]:visible')
    .getByRole("row")
    .filter({ hasText: USER_EMAIL });
}

async function openRowEditor(page: Page): Promise<Locator> {
  const row = userRow(page);
  await row.hover();
  await row.getByRole("button", { name: "Edit row" }).click();
  const editor = page.getByTestId("row-editor");
  await expect(editor).toBeVisible();
  await expect(editor).toContainText(`id = ${USER_ID}`);
  return editor;
}

function fieldInput(editor: Locator, column: string): Locator {
  return editor.getByTestId(`row-field-${column}`).getByRole("textbox");
}

test.skip(
  !process.env.PG_COMPASS_TEST_ADMIN_DATABASE_URL &&
    !process.env.PG_COMPASS_TEST_DATABASE_URL,
  "Set PG_COMPASS_TEST_ADMIN_DATABASE_URL or PG_COMPASS_TEST_DATABASE_URL to run Electron E2E tests.",
);

test.describe.configure({ mode: "serial" });

test("read-only mode hides the row edit affordance in both views", async ({
  browserName,
}, testInfo) => {
  test.skip(
    browserName !== "chromium",
    "Electron tests only run with Chromium",
  );
  const runtime = getRuntimeState(testInfo);
  writeSettings(runtime.storeDir, true);

  const { app, page } = await launch(runtime);
  try {
    await openUsersDataTab(page);

    await userRow(page).hover();
    await expect(page.getByTestId("row-edit-button")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit row" })).toHaveCount(0);

    await page.getByRole("button", { name: "Card view" }).click();
    await expect(page.getByText("Document 1", { exact: true })).toBeVisible();
    await expect(page.getByTestId("row-edit-button")).toHaveCount(0);
    await expect(page.getByTestId("row-editor")).toHaveCount(0);
  } finally {
    await app.close();
    // The store is shared by later tests and specs.
    writeSettings(runtime.storeDir, false);
  }
});

test("edits two fields in one save, persists them, and undoes the save", async ({
  browserName,
}, testInfo) => {
  test.skip(
    browserName !== "chromium",
    "Electron tests only run with Chromium",
  );
  const runtime = getRuntimeState(testInfo);
  writeSettings(runtime.storeDir, false);

  const { app, page } = await launch(runtime);
  try {
    await openUsersDataTab(page);
    const editor = await openRowEditor(page);

    await fieldInput(editor, "display_name").fill("Row edit E2E");
    await fieldInput(editor, "profile_note").fill("Edited from the dialog");
    await expect(editor.getByText("2 fields changed")).toBeVisible();

    // A per-field revert drops only that field's draft.
    await fieldInput(editor, "email").fill("changed@example.com");
    await expect(editor.getByText("3 fields changed")).toBeVisible();
    await editor.getByRole("button", { name: "Revert email" }).click();
    await expect(fieldInput(editor, "email")).toHaveValue(USER_EMAIL);
    await expect(editor.getByTestId("row-field-email")).toHaveAttribute(
      "data-changed",
      "false",
    );
    await expect(editor.getByText("2 fields changed")).toBeVisible();

    await editor.getByTestId("row-editor-save").click();
    await expect(editor).toHaveCount(0);
    await expect(page.getByText("2 fields updated")).toBeVisible();
    await expect(
      userRow(page).getByText("Row edit E2E", { exact: true }),
    ).toBeVisible();

    const saved = await readUser(runtime);
    expect(saved).toMatchObject({
      display_name: "Row edit E2E",
      profile_note: "Edited from the dialog",
      email: USER_EMAIL,
    });

    // Undo writes both original values back in one update.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Restored the previous values")).toBeVisible();
    await expect
      .poll(async () => {
        const row = await readUser(runtime);
        return [row.display_name, row.profile_note];
      })
      .toEqual([ORIGINAL.displayName, ORIGINAL.profileNote]);
    await expect(
      userRow(page).getByText(ORIGINAL.displayName, { exact: true }),
    ).toBeVisible();
  } finally {
    await app.close();
    await restoreUser(runtime);
  }
});

test("a rejected save keeps the dialog and its drafts, and Cancel discards", async ({
  browserName,
}, testInfo) => {
  test.skip(
    browserName !== "chromium",
    "Electron tests only run with Chromium",
  );
  const runtime = getRuntimeState(testInfo);
  writeSettings(runtime.storeDir, false);

  const { app, page } = await launch(runtime);
  try {
    await openUsersDataTab(page);
    const editor = await openRowEditor(page);

    // `status` has a CHECK constraint, so the whole UPDATE is rejected.
    await fieldInput(editor, "display_name").fill("Never saved");
    await fieldInput(editor, "status").fill("banana");
    await editor.getByTestId("row-editor-save").click();

    await expect(page.getByText("Update failed")).toBeVisible();
    await expect(editor).toBeVisible();
    await expect(fieldInput(editor, "display_name")).toHaveValue("Never saved");
    await expect(fieldInput(editor, "status")).toHaveValue("banana");
    expect(await readUser(runtime)).toMatchObject({
      display_name: ORIGINAL.displayName,
      status: "active",
    });

    page.once("dialog", (dialog) => {
      expect(dialog.message()).toBe("Discard 2 unsaved changes?");
      void dialog.accept();
    });
    await editor.getByRole("button", { name: "Cancel" }).click();
    await expect(editor).toHaveCount(0);
    await expect(
      userRow(page).getByText(ORIGINAL.displayName, { exact: true }),
    ).toBeVisible();
    expect((await readUser(runtime)).display_name).toBe(ORIGINAL.displayName);
  } finally {
    await app.close();
    await restoreUser(runtime);
  }
});
