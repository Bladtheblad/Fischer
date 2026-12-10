// Two-step verification (MFA) with an authenticator app.
//
// Turning it on (logged in):
//   POST /api/auth/mfa/setup    -> new secret for the user to add to their app
//   POST /api/auth/mfa/enable   -> { code } proves the app works; MFA is now on
//   POST /api/auth/mfa/disable  -> { code } turns it off again
//
// Logging in with it on:
//   POST /api/auth/login        -> correct password gives { mfaRequired: true } and a
//                                  short-lived "challenge" cookie, NOT a session
//   POST /api/auth/mfa/verify   -> { code } from the app; correct code starts the session

const crypto = require('node:crypto');
const express = require('express');
const { generateSecret, verifyTotp, otpauthUrl } = require('./totp');
const { hashToken, readCookie } = require('./sessions');
const { rateLimit } = require('./rateLimit');

const MFA_COOKIE = 'fischer_mfa';
const MFA_COOKIE_PATH = '/api/auth/mfa';
const CHALLENGE_MINUTES = 5;
const MAX_ATTEMPTS = 5;

// Codes must be exactly 6 digits (spaces allowed, e.g. "123 456").
// Anything that isn't a string is rejected, which also blocks NoSQL injection.
function readCode(body) {
  const raw = body && typeof body.code === 'string' ? body.code.replace(/\s/g, '') : '';
  return /^\d{6}$/.test(raw) ? raw : null;
}

// Called by the login route when the password is right but MFA is on.
async function createChallenge(mfaChallenges, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  await mfaChallenges.insertOne({
    tokenHash: hashToken(token),
    userId,
    attempts: 0,
    createdAt: now,
    expiresAt: new Date(now.getTime() + CHALLENGE_MINUTES * 60 * 1000),
  });
  return token;
}

function challengeCookieOptions(cookieOptions) {
  return { ...cookieOptions, path: MFA_COOKIE_PATH, maxAge: CHALLENGE_MINUTES * 60 * 1000 };
}

function createMfaRouter({ users, mfaChallenges, cookieOptions, requireAuth, startSession, audit = () => {} }) {
  const router = express.Router();
  const badCode = (res, status = 400) =>
    res.status(status).json({
      error: "That code didn't match. Check your authenticator app and try again.",
      fields: { code: 'Enter the 6-digit code from your app.' },
    });

  router.post('/setup', requireAuth, async (req, res) => {
    if (req.user.mfaEnabled) {
      return res.status(409).json({ error: 'Two-step verification is already on.' });
    }
    const secret = generateSecret();
    await users.updateOne({ _id: req.user._id }, { $set: { mfaPendingSecret: secret } });
    res.json({ secret, otpauthUrl: otpauthUrl(secret, req.user.username), account: req.user.username });
  });

  router.post('/enable', requireAuth, async (req, res) => {
    const code = readCode(req.body);
    if (!code) return badCode(res);
    if (!req.user.mfaPendingSecret) {
      return res.status(400).json({ error: 'Start setup first.' });
    }
    const step = verifyTotp(req.user.mfaPendingSecret, code);
    if (step === null) {
      audit('auth.mfa.enable_failed', req, { userId: String(req.user._id) });
      return badCode(res);
    }
    await users.updateOne(
      { _id: req.user._id },
      { $set: { mfaEnabled: true, mfaSecret: req.user.mfaPendingSecret, mfaLastStep: step, mfaPendingSecret: null } }
    );
    audit('auth.mfa.enabled', req, { userId: String(req.user._id), username: req.user.username });
    res.json({ message: 'Two-step verification is on.' });
  });

  router.post('/disable', requireAuth, async (req, res) => {
    const code = readCode(req.body);
    if (!code) return badCode(res);
    if (!req.user.mfaEnabled) {
      return res.status(400).json({ error: 'Two-step verification is already off.' });
    }
    const step = verifyTotp(req.user.mfaSecret, code, { lastUsedStep: req.user.mfaLastStep ?? -1 });
    if (step === null) return badCode(res);
    await users.updateOne(
      { _id: req.user._id },
      { $set: { mfaEnabled: false, mfaSecret: null, mfaLastStep: null, mfaPendingSecret: null } }
    );
    audit('auth.mfa.disabled', req, { userId: String(req.user._id), username: req.user.username });
    res.json({ message: 'Two-step verification is off.' });
  });

  router.post(
    '/verify',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 20,
      message: 'Too many attempts. Try again in 15 minutes.',
      onLimit: (req) => audit('security.rate_limited', req),
    }),
    async (req, res) => {
      const expired = () => {
        res.clearCookie(MFA_COOKIE, { ...cookieOptions, path: MFA_COOKIE_PATH });
        return res.status(401).json({ error: 'Your sign-in timed out. Please log in again.', restart: true });
      };

      const token = readCookie(req, MFA_COOKIE);
      if (typeof token !== 'string' || !token || token.length > 100) return expired();
      const challenge = await mfaChallenges.findOne({ tokenHash: hashToken(token), expiresAt: { $gt: new Date() } });
      if (!challenge) return expired();

      if (challenge.attempts >= MAX_ATTEMPTS) {
        await mfaChallenges.deleteOne({ tokenHash: challenge.tokenHash });
        audit('auth.mfa.locked_out', req, { userId: String(challenge.userId) });
        return expired();
      }

      const code = readCode(req.body);
      if (!code) return badCode(res);

      const user = await users.findOne({ _id: challenge.userId });
      if (!user || !user.mfaEnabled) return expired();

      // lastUsedStep stops someone reusing a code that was already accepted.
      const step = verifyTotp(user.mfaSecret, code, { lastUsedStep: user.mfaLastStep ?? -1 });
      if (step === null) {
        await mfaChallenges.updateOne({ tokenHash: challenge.tokenHash }, { $set: { attempts: challenge.attempts + 1 } });
        audit('auth.mfa.failed', req, { userId: String(user._id), attempt: challenge.attempts + 1 });
        return badCode(res, 401);
      }

      await mfaChallenges.deleteOne({ tokenHash: challenge.tokenHash });
      await users.updateOne({ _id: user._id }, { $set: { mfaLastStep: step } });
      res.clearCookie(MFA_COOKIE, { ...cookieOptions, path: MFA_COOKIE_PATH });
      audit('auth.mfa.verified', req, { userId: String(user._id), username: user.username });
      await startSession(req, res, user, { mfa: true });
    }
  );

  return router;
}

module.exports = { MFA_COOKIE, createChallenge, challengeCookieOptions, createMfaRouter };
