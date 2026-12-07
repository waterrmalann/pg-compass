import { afterEach } from "vitest";
import { setThrowawayStoreDir } from "./store";

const defaultStoreDir = setThrowawayStoreDir();

afterEach(() => {
  process.env.PG_COMPASS_STORE_DIR = defaultStoreDir;
  delete process.env.PG_COMPASS_TEST_DATABASE_URL;
  delete process.env.PG_COMPASS_TEST_ADMIN_DATABASE_URL;
  delete process.env.PG_COMPASS_TEST_SAVE_DIALOG_DIR;
  delete process.env.PG_COMPASS_TEST_SAVE_DIALOG_PATH;
});
