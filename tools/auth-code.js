// tools/auth-code.js
// Makes the owner login code from a challenge.
// Run it on the machine that holds OWNER_SECRET (your PC or your phone).
//
//   npm run auth -- <challenge>
//
// The code is HMAC-SHA256(OWNER_SECRET, challenge). It can only be made
// by someone who has the secret. Print it, then send it to the bot in game:
//   !token <code>

'use strict';

const path = require('path');
const { hmacCode, SECRET_MIN_LENGTH } = require('../src/owner-auth');

// Load only the secret. Do not print any other setting.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const challenge = (process.argv[2] || '').trim();
const secret = (process.env.OWNER_SECRET || '').trim();
const length = Number(process.env.AUTH_CODE_LENGTH || 10);

if (!/^[0-9a-f]{32}$/.test(challenge)) {
  console.error('Usage: npm run auth -- <challenge>');
  console.error('The challenge is the 32 character hex string the bot sends you after !auth.');
  process.exit(1);
}

if (secret.length < SECRET_MIN_LENGTH) {
  console.error(`OWNER_SECRET is missing or too short. It must be at least ${SECRET_MIN_LENGTH} characters.`);
  console.error('Make one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  process.exit(1);
}

if (!Number.isInteger(length) || length < 6 || length > 32) {
  console.error('AUTH_CODE_LENGTH must be a whole number from 6 to 32.');
  process.exit(1);
}

console.log(hmacCode(secret, challenge, length));
