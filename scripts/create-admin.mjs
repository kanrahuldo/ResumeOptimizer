import { readFileSync } from "node:fs";
import path from "node:path";
import bcrypt from "bcrypt";
import { Pool } from "pg";

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), ".env.local");
  const raw = readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const idx = trimmed.indexOf("=");
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

async function main() {
  loadEnvLocal();

  const email = (process.env.ADMIN_EMAIL || "admin@local.test").toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "LocalAdmin@2026";
  const name = process.env.ADMIN_NAME || "Local Admin";

  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set.");
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO roles (id, name) VALUES (1, 'user'), (2, 'admin')
       ON CONFLICT (id) DO NOTHING`
    );

    const existing = await client.query(
      "SELECT id, role_id FROM users WHERE email = $1 LIMIT 1",
      [email]
    );

    const passwordHash = await bcrypt.hash(password, 10);
    let userId;

    if (existing.rows.length > 0) {
      userId = existing.rows[0].id;
      await client.query(
        "UPDATE users SET password_hash = $1, role_id = 2, name = $2 WHERE id = $3",
        [passwordHash, name, userId]
      );
      console.log(`Updated existing user ${email} -> admin, password reset.`);
    } else {
      const inserted = await client.query(
        `INSERT INTO users (name, email, password_hash, role_id)
         VALUES ($1, $2, $3, 2) RETURNING id`,
        [name, email, passwordHash]
      );
      userId = inserted.rows[0].id;
      console.log(`Created admin user ${email}.`);
    }

    const tmplCount = await client.query(
      "SELECT count(*)::int AS c FROM templates WHERE user_id = $1",
      [userId]
    );
    if (tmplCount.rows[0].c === 0) {
      const tmpl = readFileSync(
        path.join(process.cwd(), "src", "seed", "default-template.tex"),
        "utf8"
      );
      await client.query(
        `INSERT INTO templates (user_id, name, content, is_default)
         VALUES ($1, 'Default Resume Template', $2, true)`,
        [userId, tmpl]
      );
      console.log("Seeded default template.");
    }

    const promptCount = await client.query(
      "SELECT count(*)::int AS c FROM prompts WHERE user_id = $1",
      [userId]
    );
    if (promptCount.rows[0].c === 0) {
      const prompt = readFileSync(
        path.join(process.cwd(), "src", "seed", "default-prompt.txt"),
        "utf8"
      );
      await client.query(
        `INSERT INTO prompts (user_id, name, content, is_default)
         VALUES ($1, 'Default Resume Prompt', $2, true)`,
        [userId, prompt]
      );
      console.log("Seeded default prompt.");
    }

    console.log("\nAdmin account ready:");
    console.log(`  email:    ${email}`);
    console.log(`  password: ${password}`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
