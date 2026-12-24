// src/chat-log.js
// Keeps the last few Minecraft chat lines in memory for the dashboard.
// The log is not written to disk, so nothing stays after a restart.

'use strict';

const MAX_TEXT = 240;
const MAX_LINES = 200;

function clean(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, MAX_TEXT);
}

function createChatLog({ limit = MAX_LINES } = {}) {
  const lines = [];

  function add(entry) {
    const text = clean(entry.text);
    if (!text) return false;

    lines.push({
      at: new Date().toISOString(),
      username: clean(entry.username || 'server').slice(0, 32) || 'server',
      text,
      type: entry.type === 'out' ? 'out' : entry.type === 'system' ? 'system' : 'chat',
    });

    if (lines.length > limit) lines.splice(0, lines.length - limit);
    return true;
  }

  return {
    add,
    lines: (count = 80) => lines.slice(-Math.max(1, Math.min(count, limit))),
    count: () => lines.length,
    clear: () => lines.splice(0, lines.length),
  };
}

// True when a server message or kick reason asks for a verification step
// (for example Sonar). The bot only reports this. It never tries to solve it.
function looksLikeVerification(text) {
  return /sonar|verif(y|ication)|captcha|human check/i.test(String(text || ''));
}

module.exports = { createChatLog, looksLikeVerification, MAX_TEXT };
