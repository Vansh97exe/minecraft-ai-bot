// src/owner-auth.js
// Owner authentication for an offline-mode server.
//
// Why a username check is not enough:
//   In offline mode the server does not check who a player really is.
//   Anyone can join with the owner's name when the owner is not online.
//   A name on its own proves nothing.
//
// What this module does:
//   1. The bot makes a random challenge (nonce) for the owner.
//   2. The owner runs tools/auth-code.js on their own PC or phone.
//      That tool makes a code from the nonce and the shared secret.
//   3. The owner sends the code to the bot in chat.
//   4. The bot checks the code with the same secret.
//   Only a person who holds the secret can make a correct code.
//   Chat may be spoofed. The secret cannot be guessed.
//
// Rules:
//   - The challenge is single use and it expires.
//   - Only a few wrong tries are allowed per challenge.
//   - The compare is constant time, so timing gives no hint.
//   - A session is tied to one player name and ends when that player leaves.
//   - If no valid secret is set, every privileged command is denied (fail closed).

'use strict';

const crypto = require('crypto');

const SECRET_MIN_LENGTH = 32;

function hmacCode(secret, challenge, length) {
  const digest = crypto.createHmac('sha256', secret)
    .update(`minecraft-ai-bot:v1:${challenge}`)
    .digest('hex');
  return digest.slice(0, length);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

class OwnerAuth {
  constructor(options) {
    this.ownerUsername = options.ownerUsername;
    this.secret = options.secret || '';
    this.codeLength = options.codeLength || 10;
    this.ttlMs = options.ttlMs || 120000;
    this.maxAttempts = options.maxAttempts || 3;
    this.sessionIdleMs = options.sessionIdleMs || 1200000;
    this.logger = options.logger || console;
    this.now = options.now || (() => Date.now());

    // challenge state, keyed by lowercase player name
    this.challenges = new Map();
    // authenticated sessions, keyed by lowercase player name
    this.sessions = new Map();

    this.enabled = this.secret.length >= SECRET_MIN_LENGTH;
    if (!this.enabled) {
      this.logger.error('Owner auth is OFF: OWNER_SECRET is missing or shorter than 32 characters. All private commands will be refused.');
    }
  }

  // Step 1 filter only. A matching name does not prove identity.
  isOwnerName(username) {
    if (typeof username !== 'string') return false;
    return username.toLowerCase() === String(this.ownerUsername).toLowerCase();
  }

  // Make a new challenge for the owner. An old challenge for the same name is dropped.
  createChallenge(username) {
    if (!this.enabled) return { ok: false, reason: 'disabled' };
    if (!this.isOwnerName(username)) return { ok: false, reason: 'not-owner' };

    const key = username.toLowerCase();

    // Reuse a challenge that is still valid. This stops chat spam from
    // repeated !auth and keeps the try count honest.
    const current = this.challenges.get(key);
    if (current && this.now() <= current.expiresAt) {
      return { ok: true, challenge: current.challenge, expiresAt: current.expiresAt, reused: true };
    }

    const challenge = crypto.randomBytes(16).toString('hex');
    const entry = {
      challenge,
      expiresAt: this.now() + this.ttlMs,
      attempts: 0,
    };
    this.challenges.set(key, entry);
    return { ok: true, challenge, expiresAt: entry.expiresAt, reused: false };
  }

  // Step 2: check the code the owner sent.
  verify(username, code) {
    if (!this.enabled) return { ok: false, reason: 'disabled' };
    if (!this.isOwnerName(username)) return { ok: false, reason: 'not-owner' };

    const key = username.toLowerCase();
    const entry = this.challenges.get(key);
    if (!entry) return { ok: false, reason: 'no-challenge' };

    if (this.now() > entry.expiresAt) {
      this.challenges.delete(key);
      return { ok: false, reason: 'expired' };
    }

    if (entry.attempts >= this.maxAttempts) {
      this.challenges.delete(key);
      return { ok: false, reason: 'too-many-tries' };
    }

    const given = String(code || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!new RegExp(`^[0-9a-f]{${this.codeLength}}$`).test(given)) {
      entry.attempts += 1;
      const left = this.maxAttempts - entry.attempts;
      if (left <= 0) {
        this.challenges.delete(key);
        return { ok: false, reason: 'too-many-tries' };
      }
      return { ok: false, reason: 'bad-format', attemptsLeft: left };
    }

    const expected = hmacCode(this.secret, entry.challenge, this.codeLength);
    if (!safeEqual(given, expected)) {
      entry.attempts += 1;
      const left = this.maxAttempts - entry.attempts;
      if (left <= 0) {
        this.challenges.delete(key);
        return { ok: false, reason: 'too-many-tries' };
      }
      return { ok: false, reason: 'wrong-code', attemptsLeft: left };
    }

    // Correct code: burn the challenge and open a session.
    this.challenges.delete(key);
    this.sessions.set(key, { username, since: this.now(), lastSeen: this.now() });
    this.logger.info(`Owner session opened for ${username}.`);
    return { ok: true };
  }

  isAuthenticated(username) {
    if (!this.enabled) return false;
    if (!this.isOwnerName(username)) return false;
    const key = username.toLowerCase();
    const session = this.sessions.get(key);
    if (!session) return false;
    if (this.now() - session.lastSeen > this.sessionIdleMs) {
      this.sessions.delete(key);
      this.logger.warn(`Owner session for ${username} expired from inactivity.`);
      return false;
    }
    session.lastSeen = this.now();
    return true;
  }

  getSessionInfo(username) {
    const session = this.sessions.get(username.toLowerCase());
    if (!session) return null;
    return {
      since: session.since,
      idleMs: this.now() - session.lastSeen,
    };
  }

  logout(username) {
    const key = String(username).toLowerCase();
    this.challenges.delete(key);
    return this.sessions.delete(key);
  }

  // A session must not survive the player leaving, because another player
  // can later join with the same name on an offline-mode server.
  onPlayerLeave(username) {
    const key = String(username).toLowerCase();
    this.challenges.delete(key);
    if (this.sessions.delete(key)) {
      this.logger.info(`Owner session closed for ${username} (left the game).`);
    }
  }

  // Remove expired challenges now and then, so memory does not grow.
  sweep() {
    const t = this.now();
    for (const [key, entry] of this.challenges) {
      if (t > entry.expiresAt) this.challenges.delete(key);
    }
  }
}

module.exports = { OwnerAuth, hmacCode, SECRET_MIN_LENGTH };
