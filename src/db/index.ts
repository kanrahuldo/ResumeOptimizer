import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is not set");
}

const pool = new Pool({ connectionString });

export const db = drizzle(pool);

let schemaReady: Promise<void> | null = null;

/** Apply lightweight idempotent schema patches (safe on every cold start). */
export function ensureSchemaReady() {
  if (!schemaReady) {
    schemaReady = pool
      .query(`
        ALTER TABLE openai_configs
        ADD COLUMN IF NOT EXISTS custom_models text DEFAULT '[]' NOT NULL
      `)
      .then(() => undefined)
      .catch((error) => {
        console.error("Schema patch failed:", error);
      });
  }
  return schemaReady;
}

void ensureSchemaReady();
