// Issue #74: migration 022 declared a TEXT foreign key to a UUID directory
// user, so neither a fresh install nor an upgrade from 021 could finish. Run
// the production migration function against two temporary real databases.
// Requires a PG role with CREATEDB:
//   PG_TEST=1 PGHOST=... PGUSER=... PGPASSWORD=... node --test test/migrations.test.cjs
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { Pool } = require('pg');

const execFileAsync = promisify(execFile);
const skip = process.env.PG_TEST === '1' ? false : 'set PG_TEST=1 and PG* for a Postgres role with CREATEDB';
const ROOT_MIGRATIONS = path.resolve(__dirname, '../../../migrations');
const suffix = crypto.randomBytes(6).toString('hex');
const freshDb = `parley_migration_fresh_${suffix}`;
const upgradeDb = `parley_migration_upgrade_${suffix}`;
const connection = {
  host: process.env.PGHOST || '127.0.0.1',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || 'postgres',
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD,
};
const files = fs.readdirSync(ROOT_MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
let admin;
let through021Dir;

function temporaryPool(database) {
  return new Pool({ ...connection, database, max: 1 });
}

async function runMigrations(database, migrationsDir) {
  const child = `
    require('ts-node').register({ compilerOptions: { module: 'commonjs' }, transpileOnly: true });
    const { runMigrations } = require('./src/db/migrate.ts');
    const { pool } = require('./src/db/pool.ts');
    runMigrations()
      .then(() => pool.end())
      .catch(async (err) => { console.error(err); await pool.end(); process.exitCode = 1; });
  `;
  return execFileAsync(process.execPath, ['-e', child], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      PGDATABASE: database,
      MIGRATIONS_DIR: migrationsDir,
      JWT_SECRET: process.env.JWT_SECRET || 'migration-test-jwt-secret-32-characters',
      ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'migration-test-password',
      INTERNAL_API_TOKEN: process.env.INTERNAL_API_TOKEN || 'migration-test-internal-token-32-chars',
    },
    maxBuffer: 4 * 1024 * 1024,
  });
}

async function columnType(database) {
  const db = temporaryPool(database);
  try {
    const result = await db.query(
      `SELECT data_type FROM information_schema.columns
        WHERE table_name = 'intercom_control_tokens' AND column_name = 'directory_user_id'`,
    );
    return result.rows[0]?.data_type;
  } finally {
    await db.end();
  }
}

async function assertUuidTokenRoundTrip(database) {
  const db = temporaryPool(database);
  try {
    const user = await db.query(
      `INSERT INTO intercom_directory_users (name, extension, password_hash)
       VALUES ('Migration test desk', $1, 'not-a-real-password') RETURNING id`,
      [`migration-${suffix}`],
    );
    const directoryUserId = user.rows[0].id;
    const inserted = await db.query(
      `INSERT INTO intercom_control_tokens
         (id, name, directory_user_id, token_hash, scopes, allowed_groups, allowed_presets, created_by, expires_at)
       VALUES ($1, 'Migration test token', $2, $3, ARRAY['groups:mute'], ARRAY['floor-a'], ARRAY[]::TEXT[],
               'migration-test', now() + interval '1 day')
       RETURNING directory_user_id`,
      [crypto.randomUUID(), directoryUserId, crypto.randomBytes(32).toString('hex')],
    );
    assert.equal(inserted.rows[0].directory_user_id, directoryUserId);
    const joined = await db.query(
      `SELECT u.id FROM intercom_control_tokens t
       JOIN intercom_directory_users u ON u.id = t.directory_user_id
       WHERE t.directory_user_id = $1`,
      [directoryUserId],
    );
    assert.equal(joined.rows[0].id, directoryUserId);
  } finally {
    await db.end();
  }
}

before(async () => {
  if (skip) return;
  admin = temporaryPool(connection.database);
  await admin.query(`CREATE DATABASE "${freshDb}"`);
  await admin.query(`CREATE DATABASE "${upgradeDb}"`);
  through021Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-migrations-021-'));
  for (const file of files.filter((f) => Number(f.slice(0, 3)) <= 21)) {
    fs.symlinkSync(path.join(ROOT_MIGRATIONS, file), path.join(through021Dir, file));
  }
});

after(async () => {
  if (through021Dir) fs.rmSync(through021Dir, { recursive: true, force: true });
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS "${freshDb}" WITH (FORCE)`);
    await admin.query(`DROP DATABASE IF EXISTS "${upgradeDb}" WITH (FORCE)`);
    await admin.end();
  }
});

test('every migration applies to an empty Postgres and control tokens bind a UUID', { skip }, async () => {
  await runMigrations(freshDb, ROOT_MIGRATIONS);
  assert.equal(await columnType(freshDb), 'uuid');
  await assertUuidTokenRoundTrip(freshDb);

  // A second startup is a no-op, not another attempt to create the table.
  await runMigrations(freshDb, ROOT_MIGRATIONS);
  const db = temporaryPool(freshDb);
  try {
    const applied = await db.query('SELECT COUNT(*)::INT AS count FROM schema_migrations');
    assert.equal(applied.rows[0].count, files.length);
  } finally {
    await db.end();
  }
});

test('a database at 021 upgrades through 022 and later migrations', { skip }, async () => {
  await runMigrations(upgradeDb, through021Dir);
  await runMigrations(upgradeDb, ROOT_MIGRATIONS);
  assert.equal(await columnType(upgradeDb), 'uuid');
  await assertUuidTokenRoundTrip(upgradeDb);
});
