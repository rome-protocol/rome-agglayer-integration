// `pnpm --filter @solgate/backend migrate [up|down]`. Run by the deploy with the writer login.
import { createPool } from "./pool.js";
import { migrateDown, migrateUp } from "./migrate.js";

// Needs only the database: the network settings belong to the API and the worker.
const databaseUrl = process.env["DATABASE_URL"];
if (!databaseUrl) throw new Error("DATABASE_URL is not set");
const pool = createPool(databaseUrl, { max: 2 });
try {
  const direction = process.argv[2] ?? "up";
  if (direction !== "up" && direction !== "down") throw new Error(`unknown direction ${direction}`);
  const ids = direction === "up" ? await migrateUp(pool) : await migrateDown(pool);
  console.log(`migrate ${direction}: ${ids.length ? ids.join(", ") : "nothing to do"}`);
} finally {
  await pool.end();
}
