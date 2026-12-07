import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const seedSql = fs.readFileSync(
  path.resolve(process.cwd(), "tests/support/postgres-seed.sql"),
  "utf8",
);

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();

    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() =>
          reject(new Error("Failed to allocate a free port.")),
        );
        return;
      }

      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve(port);
      });
    });

    server.on("error", reject);
  });
}

export async function createSeededPGliteDatabase(): Promise<{
  connectionUrl: string;
  cleanup: () => Promise<void>;
  waitForFreeConnection: () => Promise<void>;
}> {
  // pgvector ships as the separate `@electric-sql/pglite-pgvector` package.
  // PostGIS is not available in PGlite and the seed SQL gates it on
  // `pg_available_extensions`, so CREATE EXTENSION postgis is a no-op here.
  const db = await PGlite.create({ extensions: { vector } });
  await db.exec(seedSql);

  const port = await findFreePort();
  const server = new PGLiteSocketServer({
    db,
    host: "127.0.0.1",
    port,
  });

  await server.start();

  // The server accepts one connection and rejects the next with "Too many
  // connections" until it has seen the previous one close. A close that
  // travels through an SSH tunnel arrives later than the next connection.
  const waitForFreeConnection = async () => {
    const deadline = Date.now() + 5_000;
    while (server.getStats().activeConnections > 0) {
      if (Date.now() > deadline) {
        throw new Error("PGlite still holds a connection after 5 s.");
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  return {
    connectionUrl: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`,
    waitForFreeConnection,
    cleanup: async () => {
      await server.stop();
      await db.close();
    },
  };
}
