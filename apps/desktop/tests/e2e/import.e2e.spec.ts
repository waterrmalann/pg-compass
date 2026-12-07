import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { Client } from "pg";
import {
  getRuntimeState,
  launchApp,
  type E2ERuntimeState,
} from "./electron-app";
import { DEFAULT_APP_SETTINGS } from "@/shared/types/settings";

const MARKER = "E2E import";
const IMPORTED_BODIES = [
  `${MARKER} 1`,
  `${MARKER} 2, with a comma`,
  `${MARKER} 3 "quoted"`,
];

function writeSettings(storeDir: string): void {
  fs.writeFileSync(
    path.join(storeDir, "settings.json"),
    JSON.stringify(
      {
        settings: {
          ...DEFAULT_APP_SETTINGS,
          general: { ...DEFAULT_APP_SETTINGS.general, readOnlyMode: false },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
}

function toCsvField(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function writeCsv(directory: string): string {
  const filePath = path.join(directory, "notes-import.csv");
  const lines = ["body", ...IMPORTED_BODIES.map(toCsvField)];
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
  return filePath;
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

function readImportedBodies(runtime: E2ERuntimeState): Promise<string[]> {
  return withDatabase(runtime, async (client) => {
    const result = await client.query<{ body: string }>(
      "SELECT body FROM app.notes WHERE body LIKE $1 ORDER BY body",
      [`${MARKER}%`],
    );
    return result.rows.map((row) => row.body);
  });
}

async function openNotesDataTab(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open E2E Database" }).click();
  await expect(page.getByText("Schema name")).toBeVisible();
  await page.getByRole("row", { name: /app/i }).click();
  await expect(page.getByRole("tab", { name: "Tables" })).toBeVisible();
  await page.getByRole("row", { name: /notes/i }).click();
  await expect(page.getByRole("tab", { name: "Data" })).toBeVisible();
  await page.getByRole("tab", { name: "Data" }).click();
  await expect(page.getByRole("button", { name: "Add data" })).toBeEnabled();
}

test.skip(
  !process.env.PG_COMPASS_TEST_ADMIN_DATABASE_URL &&
    !process.env.PG_COMPASS_TEST_DATABASE_URL,
  "Set PG_COMPASS_TEST_ADMIN_DATABASE_URL or PG_COMPASS_TEST_DATABASE_URL to run Electron E2E tests.",
);

test("imports a CSV file into a seeded table through Add data", async ({
  browserName,
}, testInfo) => {
  test.skip(
    browserName !== "chromium",
    "Electron tests only run with Chromium",
  );
  const runtime = getRuntimeState(testInfo);
  writeSettings(runtime.storeDir);
  const csvPath = writeCsv(runtime.exportDir);

  const app = await launchApp({
    PG_COMPASS_STORE_DIR: runtime.storeDir,
    PG_COMPASS_TEST_OPEN_DIALOG_PATH: csvPath,
  });
  try {
    const page = await app.firstWindow();
    await openNotesDataTab(page);
    expect(await readImportedBodies(runtime)).toEqual([]);

    await page.getByRole("button", { name: "Add data" }).click();
    await page
      .getByRole("menuitem", { name: "Import JSON or CSV file" })
      .click();

    await expect(page.getByText("Imported 3 rows")).toBeVisible();
    expect(await readImportedBodies(runtime)).toEqual(
      [...IMPORTED_BODIES].sort(),
    );
  } finally {
    await app.close();
    await withDatabase(runtime, (client) =>
      client.query("DELETE FROM app.notes WHERE body LIKE $1", [`${MARKER}%`]),
    );
    fs.rmSync(csvPath, { force: true });
  }
});
