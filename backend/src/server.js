// Entry point: connect to MongoDB, then start the API.
// On the back-end VM this runs as the systemd service "fischer-api".

const { loadConfig } = require('./config');
const { connectDatabase, describeUri } = require('./db');
const { createApp } = require('./app');
const { createAuditLogger } = require('./logger');

async function main() {
  const config = loadConfig();
  console.log(`Connecting to MongoDB at ${describeUri(config.mongoUri)} ...`);
  const { client, users, sessions, mfaChallenges, pokerSessions, trainerHands } = await connectDatabase(config.mongoUri, config.dbName);
  console.log('Connected to MongoDB.');

  // Custom security log. On the VM, LOG_FILE=/var/log/fischer/app.log (set in the systemd service).
  const audit = createAuditLogger({ file: process.env.LOG_FILE });
  console.log(`Security log: ${process.env.LOG_FILE || 'journal (LOG_FILE not set)'}`);

  const app = createApp({ users, sessions, mfaChallenges, pokerSessions, trainerHands, config, audit });
  const server = app.listen(config.port, config.host, () => {
    console.log(`Fischer API listening on ${config.host}:${config.port}`);
  });

  const shutdown = (signal) => {
    console.log(`${signal} received, shutting down.`);
    server.close(() => client.close().finally(() => process.exit(0)));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Failed to start Fischer API:', err.message);
  process.exit(1); // systemd restarts the service after a few seconds
});
