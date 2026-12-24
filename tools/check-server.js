// tools/check-server.js
// Tests the server in .env without starting the dashboard or the bot.
// It prints the server version and the exact reason the server gives
// when the bot tries to log in.
//
// Run it on the VM:
//   cd /home/mcbot/companion/minecraft-ai-bot
//   sudo -u mcbot npm run check-server
//
// It makes one login attempt. Do not run it again for 2 minutes,
// or the server may answer "Connection throttled".

'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const mc = require('minecraft-protocol');
const { readableKickText, explainError } = require('../src/bot');

const host = (process.env.MC_HOST || '').trim();
const port = Number((process.env.MC_PORT || '25565').trim());
const version = (process.env.MC_VERSION || '1.21.4').trim();
const auth = (process.env.MC_AUTH || 'offline').trim();

function line(text) {
  console.log(text);
}

function hint(text) {
  const found = explainError(text);
  if (found) line(`HINT: ${found}`);
}

if (!host) {
  line('MC_HOST is empty. Put the server address in .env first.');
  process.exit(1);
}

line(`Server: ${host}:${port}`);
line(`Settings: MC_VERSION=${version}, MC_AUTH=${auth}`);
line('');

// Step 1: ask the server which version it runs.
function checkVersion() {
  return new Promise((resolve) => {
    mc.ping({ host, port }, (err, res) => {
      if (err) {
        line(`Version check failed: ${err.message}`);
        line('The address or the port may be wrong, or the server is offline.');
        return resolve();
      }
      const name = res.version && res.version.name ? res.version.name : 'unknown';
      const proto = res.version && res.version.protocol ? res.version.protocol : 'unknown';
      line(`Server version: ${name} (protocol ${proto})`);
      line(`This bot asks for: ${version}`);
      if (res.players) line(`Players online: ${res.players.online}/${res.players.max}`);
      line('');
      resolve();
    });
  });
}

// Step 2: try one login and print the server's answer.
function checkLogin() {
  return new Promise((resolve) => {
    const username = `Diag${Date.now() % 100000}`;
    let client;
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      try { client.end(); } catch { /* ignore */ }
      line(result);
      resolve();
    };

    try {
      client = mc.createClient({
        host,
        port,
        username,
        version,
        auth,
        hideErrors: true,
      });
    } catch (err) {
      line(`Login test could not start: ${err.message}`);
      hint(err.message);
      line('MC_VERSION must be a version this bot library knows.');
      return resolve();
    }

    client.on('login', () => {
      finish('Login OK. The server accepted this bot.');
    });

    client.on('kick_disconnect', (packet) => {
      const text = readableKickText(packet && packet.reason ? packet.reason : packet);
      finish(`Kicked: ${text}`);
      hint(text);
    });

    client.on('disconnect', (packet) => {
      const text = readableKickText(packet && packet.reason ? packet.reason : packet);
      finish(`Disconnected: ${text}`);
      hint(text);
    });

    client.on('error', (err) => {
      const text = err && err.message ? err.message : String(err);
      finish(`Error: ${text}`);
      hint(text);
    });

    client.on('end', (reason) => {
      finish(`Server closed the connection: ${reason || 'no reason'}`);
      line('A bare close often means: wrong Minecraft version, online-mode server, or a bot or VPN check.');
    });

    setTimeout(() => finish('No answer after 20 seconds.'), 20000);
  });
}

(async () => {
  await checkVersion();
  line('Trying one login...');
  await checkLogin();
  line('');
  line('Done. Wait at least 2 minutes before you run this again.');
  process.exit(0);
})();
