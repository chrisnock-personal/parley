// The restore module reads config at import time, so set placeholder values
// first (no Postgres is contacted). Import this before the module under test.
Object.assign(process.env, {
  JWT_SECRET: 'x'.repeat(40), ADMIN_PASSWORD: 'x'.repeat(16),
  PGPASSWORD: 'x'.repeat(16), INTERNAL_API_TOKEN: 'x'.repeat(32),
});
