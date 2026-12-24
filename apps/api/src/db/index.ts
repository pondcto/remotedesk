import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Config } from "../config.ts";
import * as schema from "./schema.ts";

export type Db = NodePgDatabase<typeof schema>;
export { schema };

/** Same relative depth from src/db and from the bundled dist file, checked for both. */
function migrationsFolder(): string {
  for (const candidate of ["../../migrations", "../migrations"]) {
    const dir = join(import.meta.dirname, candidate);
    if (existsSync(dir)) return dir;
  }
  throw new Error("Database migrations folder not found");
}

export async function openDatabase(config: Pick<Config, "databaseUrl" | "dataDir">): Promise<{ db: Db; close: () => Promise<void> }> {
  const migrations = { migrationsFolder: migrationsFolder() };
  if (config.databaseUrl) {
    const { default: pg } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });
    const db = drizzle(pool, { schema });
    await migrate(db, migrations);
    return { db, close: () => pool.end() };
  }
  // Development and tests: PostgreSQL compiled to WebAssembly, so nothing needs installing.
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  if (config.dataDir !== "memory://") mkdirSync(dirname(config.dataDir), { recursive: true });
  const client = new PGlite(config.dataDir);
  const db = drizzle(client, { schema });
  await migrate(db, migrations);
  return { db: db as unknown as Db, close: () => client.close() };
}
