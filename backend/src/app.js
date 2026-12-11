// The Express app: all /api routes. Kept separate from server.js so tests can
// run it against a stand-in database.

const express = require('express');
const { hashPassword, verifyPassword, dummyHash } = require('./passwords');
const { validateRegistration, validateLogin } = require('./validate');
const { COOKIE_NAME, createSession, findSession, deleteSession, readCookie } = require('./sessions');
const { rateLimit } = require('./rateLimit');
const { MFA_COOKIE, createChallenge, challengeCookieOptions, createMfaRouter } = require('./mfa');
const { hashForLog, passwordHashSummary } = require('./logger');
const { createBankrollRouter } = require('./bankroll');
const { createTrainerRouter } = require('./trainer');
const { createDealer } = require('./deckApi');
const { calculateEquity, readEquityRequest } = require('./equity');

const LOGIN_FAILED = 'Incorrect username/email or password.';

function publicUser(user) {
  return {
    id: String(user._id),
    firstName: user.firstName,
    lastName: user.lastName,
    username: user.username,
    email: user.email,
    createdAt: user.createdAt,
    mfaEnabled: Boolean(user.mfaEnabled),
  };
}

// Fields sent as objects or arrays instead of text, e.g. { "password": { "$gt": "" } }.
// That's the shape of a NoSQL injection attack, so it gets its own log entry.
function nonStringFields(body) {
  if (!body || typeof body !== 'object') return [];
  return Object.keys(body).filter((key) => body[key] !== null && typeof body[key] === 'object');
}

// `audit` writes the custom security log (see logger.js). Tests and local
// development leave it out, and nothing is logged.
// `dealCards` lets tests deal fixed cards; normally cards come from the Deck of Cards API.
function createApp({ users, sessions, mfaChallenges, pokerSessions, trainerHands, config, audit = () => {}, dealCards, randomPosition }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  // Basic request log (method, path, status, time, client IP). Never logs request bodies,
  // so passwords never reach the logs. Output goes to the systemd journal.
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms ip=${req.ip}`);
    });
    next();
  });

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.use(express.json({ limit: '10kb' }));

  const cookieOptions = {
    httpOnly: true, // JavaScript in the page can't read the session cookie
    sameSite: 'strict', // the cookie isn't sent on requests from other sites (CSRF protection)
    secure: config.secureCookies,
    path: '/',
  };

  // Loads the logged-in user from the session cookie, or answers 401.
  async function requireAuth(req, res, next) {
    const session = await findSession(sessions, readCookie(req));
    if (!session) return res.status(401).json({ error: 'Not logged in.' });
    const user = await users.findOne({ _id: session.userId });
    if (!user) return res.status(401).json({ error: 'Not logged in.' });
    req.user = user;
    next();
  }

  // Creates a login session and sends the session cookie. Used by normal login,
  // and by MFA login once the 6-digit code is accepted.
  async function startSession(req, res, user, { mfa = false } = {}) {
    const token = await createSession(sessions, user._id, config.sessionDays);
    audit('auth.login.succeeded', req, { userId: String(user._id), username: user.username, mfa });
    await users.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
    res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: config.sessionDays * 24 * 60 * 60 * 1000 });
    res.json({ message: 'Logged in.', user: publicUser(user) });
  }

  const logRateLimit = (req) => audit('security.rate_limited', req);
  const logInjection = (req) => {
    const fields = nonStringFields(req.body);
    if (fields.length) audit('security.injection_attempt', req, { fields });
  };

  const api = express.Router();

  api.get('/health', (req, res) => {
    res.json({ ok: true, service: 'fischer-api' });
  });

  api.post(
    '/auth/register',
    rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: 'Too many sign-up attempts. Try again in a few minutes.', onLimit: logRateLimit }),
    async (req, res) => {
      const { errors, value } = validateRegistration(req.body);
      if (Object.keys(errors).length) {
        logInjection(req);
        return res.status(400).json({ error: 'Please fix the highlighted fields.', fields: errors });
      }

      const usernameLower = value.username.toLowerCase();
      const conflicts = {};
      if (await users.findOne({ usernameLower })) conflicts.username = 'That username is taken.';
      if (await users.findOne({ email: value.email })) conflicts.email = 'An account with that email already exists.';
      if (Object.keys(conflicts).length) {
        return res.status(409).json({ error: 'That account already exists.', fields: conflicts });
      }

      const now = new Date();
      const user = {
        firstName: value.firstName,
        lastName: value.lastName,
        username: value.username,
        usernameLower,
        email: value.email,
        passwordHash: await hashPassword(value.password),
        mfaEnabled: false, // two-step verification, turned on from the dashboard
        createdAt: now,
        lastLoginAt: null,
      };

      try {
        const result = await users.insertOne(user);
        user._id = result.insertedId;
      } catch (err) {
        // Unique indexes catch two sign-ups racing for the same username/email.
        if (err && err.code === 11000) {
          return res.status(409).json({ error: 'That account already exists.' });
        }
        throw err;
      }

      audit('user.registered', req, { userId: String(user._id), username: user.username, password: passwordHashSummary() });
      res.status(201).json({ message: 'Account created.', user: publicUser(user) });
    }
  );

  api.post(
    '/auth/login',
    rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: 'Too many login attempts. Try again in 15 minutes.', onLimit: logRateLimit }),
    async (req, res) => {
      const { errors, value } = validateLogin(req.body);
      if (Object.keys(errors).length) {
        logInjection(req);
        return res.status(400).json({ error: 'Please fix the highlighted fields.', fields: errors });
      }

      const query = value.identifier.includes('@')
        ? { email: value.identifier.toLowerCase() }
        : { usernameLower: value.identifier.toLowerCase() };
      const user = await users.findOne(query);

      // Always run a hash check, even when the user doesn't exist, so the
      // response time doesn't reveal which usernames are registered.
      const ok = await verifyPassword(value.password, user ? user.passwordHash : await dummyHash());
      if (!user || !ok) {
        audit('auth.login.failed', req, {
          reason: user ? 'bad_password' : 'unknown_user',
          userId: user ? String(user._id) : undefined,
          identifierHash: hashForLog(value.identifier), // never the typed text itself
        });
        return res.status(401).json({ error: LOGIN_FAILED });
      }

      // Password is right. With MFA on, the user must also enter a code from
      // their authenticator app: give them a 5-minute challenge, not a session.
      if (user.mfaEnabled) {
        const challenge = await createChallenge(mfaChallenges, user._id);
        res.cookie(MFA_COOKIE, challenge, challengeCookieOptions(cookieOptions));
        audit('auth.login.mfa_required', req, { userId: String(user._id), username: user.username });
        return res.json({ mfaRequired: true, message: 'Enter the 6-digit code from your authenticator app.' });
      }

      await startSession(req, res, user);
    }
  );

  api.use('/auth/mfa', createMfaRouter({ users, mfaChallenges, cookieOptions, requireAuth, startSession, audit }));

  api.post('/auth/logout', async (req, res) => {
    const session = await findSession(sessions, readCookie(req));
    if (session) audit('auth.logout', req, { userId: String(session.userId) });
    await deleteSession(sessions, readCookie(req));
    res.clearCookie(COOKIE_NAME, cookieOptions);
    res.json({ message: 'Logged out.' });
  });

  api.get('/auth/me', requireAuth, (req, res) => {
    res.json({ user: publicUser(req.user) });
  });

  api.use('/bankroll', createBankrollRouter({ users, pokerSessions, requireAuth, logInjection }));

  const deal = dealCards || createDealer({
    onFallback: (err) => audit('trainer.deck_api_unavailable', null, { error: err.message, fallback: 'local shuffle' }),
  });
  api.use('/trainer', createTrainerRouter({ trainerHands, requireAuth, dealCards: deal, randomPosition }));

  // Equity calculator. Simulations use CPU, so requests are rate-limited per IP.
  api.post(
    '/equity',
    requireAuth,
    rateLimit({ windowMs: 60 * 1000, max: 30, message: 'Too many calculations. Wait a minute and try again.', onLimit: logRateLimit }),
    (req, res) => {
      const request = readEquityRequest(req.body);
      if (request.error) {
        logInjection(req);
        return res.status(400).json({ error: request.error });
      }
      const started = Date.now();
      const result = calculateEquity(request);
      res.json({ ...result, durationMs: Date.now() - started });
    }
  );

  api.use((req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  app.use('/api', api);

  // Error handler: bad JSON gets a 400; anything else is logged and gets a generic 500.
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Request body must be valid JSON.' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request is too large.' });
    }
    console.error(`Error on ${req.method} ${req.originalUrl}:`, err.message);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });

  return app;
}

module.exports = { createApp, publicUser };
