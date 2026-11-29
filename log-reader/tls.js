// TLS for log-reader (issue #35). With LOG_READER_TLS_CERT and
// LOG_READER_TLS_KEY set to PEM files, it serves HTTPS, so the bearer token
// isn't sent in clear between controller-backend and this service. Callers
// trust the certificate through NODE_EXTRA_CA_CERTS (or the system store).
// Unset means plain HTTP, as before.
'use strict';
const fs = require('fs');

function tlsOptions(env = process.env) {
  const certPath = env.LOG_READER_TLS_CERT || '';
  const keyPath = env.LOG_READER_TLS_KEY || '';
  if (!certPath && !keyPath) return undefined;
  if (!certPath || !keyPath) {
    console.error('FATAL: set both LOG_READER_TLS_CERT and LOG_READER_TLS_KEY, or neither');
    process.exit(1);
  }
  try {
    return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
  } catch (err) {
    console.error(`FATAL: can't read the log-reader TLS certificate or key: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { tlsOptions };
