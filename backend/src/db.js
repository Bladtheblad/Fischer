// Connects to MongoDB on the database VM and makes sure the indexes exist.

const { MongoClient } = require('mongodb');

async function connectDatabase(uri, dbName) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const db = client.db(dbName);

  const users = db.collection('users');
  const sessions = db.collection('sessions');
  const mfaChallenges = db.collection('mfaChallenges');
  const pokerSessions = db.collection('pokerSessions');
  const trainerHands = db.collection('trainerHands');

  // Unique indexes: no two accounts can share a username (case-insensitive) or email.
  await users.createIndex({ usernameLower: 1 }, { unique: true });
  await users.createIndex({ email: 1 }, { unique: true });

  // Sessions: look up by token hash; MongoDB deletes them automatically once expiresAt passes.
  await sessions.createIndex({ tokenHash: 1 }, { unique: true });
  await sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

  // MFA login challenges: same idea as sessions, but they expire after 5 minutes.
  await mfaChallenges.createIndex({ tokenHash: 1 }, { unique: true });
  await mfaChallenges.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

  // Poker sessions: each user's list is read newest first.
  await pokerSessions.createIndex({ userId: 1, date: -1 });

  // Trainer hands: each user's answered hands, newest first, for accuracy stats.
  await trainerHands.createIndex({ userId: 1, answered: 1, createdAt: -1 });

  return { client, users, sessions, mfaChallenges, pokerSessions, trainerHands };
}

// Shows where we're connecting without printing the password.
function describeUri(uri) {
  try {
    const url = new URL(uri);
    return `${url.hostname}:${url.port || 27017}${url.pathname}`;
  } catch {
    return '(unparseable MONGO_URI)';
  }
}

module.exports = { connectDatabase, describeUri };
