// Custom security log (audit log) for Fischer.
//
// Every security-relevant event (sign-ups, logins, failed logins, two-step
// verification, rate limiting, injection attempts) is written as one JSON line to
// /var/log/fischer/app.log on the back-end VM, for example:
//
//   {"time":"2026-12-09T19:02:11.511Z","level":"warn","event":"auth.login.failed",
//    "ip":"10.0.2.2","route":"/api/auth/login","reason":"bad_password",
//    "identifierHash":"sha256:9f86d081884c7d65"}
//
// Passwords never appear in this log. When an event involves credentials, the log
// records only hashes: failed-login usernames are stored as a SHA-256 fingerprint
// (people sometimes type their password into the username box by mistake), and a
// new account's entry records that its password was saved as a salted scrypt hash.

const fs = require('node:fs');
const crypto = require('node:crypto');
const { SCRYPT_PARAMS } = require('./passwords');

// Short SHA-256 fingerprint: lets you spot repeated attempts on the same name
// without the log ever containing what was typed.
function hashForLog(value) {
  const digest = crypto.createHash('sha256').update(String(value).trim().toLowerCase()).digest('hex');
  return `sha256:${digest.slice(0, 16)}`;
}

const WARN_EVENTS = /failed|locked_out|rate_limited|injection|invalid_input|enable_failed|unavailable/;

function createAuditLogger({ file } = {}) {
  let stream = null;
  if (file) {
    stream = fs.createWriteStream(file, { flags: 'a' });
    stream.on('error', (err) => {
      console.error(`Audit log ${file} is not writable (${err.message}); logging to the journal instead.`);
      stream = null;
    });
  }

  // audit('auth.login.failed', req, { reason: 'bad_password' })
  return function audit(event, req, fields = {}) {
    const entry = {
      time: new Date().toISOString(),
      level: WARN_EVENTS.test(event) ? 'warn' : 'info',
      event,
      ip: req ? req.ip : undefined,
      route: req ? req.originalUrl : undefined,
      ...fields,
    };
    const line = JSON.stringify(entry);
    if (stream) stream.write(line + '\n');
    else console.log(`AUDIT ${line}`);
  };
}

// What the log says about a stored password: the method, never the password or hash.
function passwordHashSummary() {
  return { algorithm: 'scrypt', ...SCRYPT_PARAMS, salted: true, plaintextStored: false };
}

module.exports = { createAuditLogger, hashForLog, passwordHashSummary };
