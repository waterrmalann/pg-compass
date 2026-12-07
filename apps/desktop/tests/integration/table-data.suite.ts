import { afterAll, beforeAll, describe, vi } from "vitest";
import { createTempDir } from "../support/store";
import { buildConnectionFromUrl } from "../support/postgres";
import type { IntegrationContext } from "./suites/context";
import { registerRowsTests } from "./suites/rows";
import { registerMetadataTests } from "./suites/metadata";
import { registerDiagramTests } from "./suites/diagram";
import { registerUpdatesTests } from "./suites/updates";
import { registerDeletesTests } from "./suites/deletes";
import { registerRawSqlTests } from "./suites/raw-sql";
import { registerQueryDslTests } from "./suites/query-dsl";
import { registerForeignKeysTests } from "./suites/foreign-keys";
import { registerInsertsTests } from "./suites/inserts";
import { registerImportTests } from "./suites/import";
import { registerExportTests } from "./suites/export";
import { registerRolesTests } from "./suites/roles";
import { registerBackupTests } from "./suites/backup";
import { registerConnectionResilienceTests } from "./suites/connection-resilience";
import { registerSshTunnelTests } from "./suites/ssh-tunnel";

vi.mock("electron", () => ({
  // The backup area points `userData` at its own temporary directory and
  // registers its IPC handlers on this ipcMain to call them.
  app: { getPath: vi.fn() },
  ipcMain: { handle: vi.fn() },
  // The SSH tunnel area answers the host key question through this dialog.
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showMessageBox: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
}));

interface SeededDatabase {
  connectionUrl: string;
  cleanup: () => Promise<void>;
  /** PGlite only: resolves once the server can accept a connection. */
  waitForFreeConnection?: () => Promise<void>;
}

/**
 * Seeds one database per run and registers every integration area against
 * it. Areas run in the order below and share database state, so keep
 * order-sensitive additions in mind when adding or moving an area.
 */
export function runTableDataIntegrationSuite(
  label: string,
  createDatabase: () => Promise<SeededDatabase>,
) {
  describe(`main-process database modules (${label})`, () => {
    let cleanup: (() => Promise<void>) | undefined;
    let connectionId = "";
    let connectionUrl = "";
    let waitForFreeConnection: () => Promise<void> = async () => undefined;

    const ctx: IntegrationContext = {
      label,
      get connectionId() {
        return connectionId;
      },
      get connectionUrl() {
        return connectionUrl;
      },
      waitForFreeConnection: () => waitForFreeConnection(),
    };

    beforeAll(async () => {
      process.env.PG_COMPASS_STORE_DIR = createTempDir(
        `pg-compass-${label}-store-`,
      );

      const seeded = await createDatabase();
      cleanup = seeded.cleanup;
      connectionUrl = seeded.connectionUrl;
      if (seeded.waitForFreeConnection) {
        waitForFreeConnection = seeded.waitForFreeConnection;
      }

      const connection = buildConnectionFromUrl(seeded.connectionUrl, {
        label: `${label} integration database`,
      });

      const { createConnection } = await import("@/main/connection-store");
      const created = createConnection({
        label: connection.label,
        favourite: connection.favourite,
        color: connection.color,
        mode: "fields",
        fields: connection.fields,
      });

      connectionId = created.id;
    });

    afterAll(async () => {
      const { destroyAllPools } = await import("@/main/pg-utils");
      await destroyAllPools();
      await cleanup?.();
    });

    registerRowsTests(ctx);
    registerMetadataTests(ctx);
    registerDiagramTests(ctx);
    registerUpdatesTests(ctx);
    registerDeletesTests(ctx);
    registerRawSqlTests(ctx);
    registerQueryDslTests(ctx);
    registerForeignKeysTests(ctx);
    registerInsertsTests(ctx);
    registerImportTests(ctx);
    registerExportTests(ctx);
    registerRolesTests(ctx);
    registerBackupTests(ctx);
    registerSshTunnelTests(ctx);
    // Last: it terminates pooled backends and changes the timeout setting.
    registerConnectionResilienceTests(ctx);
  });
}
