// src/chat-sender.js
// Sends chat and whisper messages one at a time, with a delay between them.
//
// Why: servers kick bots that send many messages quickly
// ("Kicked for spamming"). Whispers (/msg) count as chat too.
// All outgoing talk goes through this queue.

'use strict';

function createChatSender(bot, { intervalMs = 500, maxQueue = 40, logger = console } = {}) {
  const queue = [];
  let timer = null;
  let stopped = false;

  const schedule = () => {
    if (timer || stopped) return;
    timer = setTimeout(flush, intervalMs);
    if (timer.unref) timer.unref();
  };

  function flush() {
    timer = null;
    if (stopped) return;
    const item = queue.shift();
    if (!item) return;
    try {
      if (item.type === 'whisper') {
        bot.whisper(item.to, item.text);
      } else {
        bot.chat(item.text);
      }
    } catch (err) {
      logger.warn(`Chat send failed: ${err && err.message ? err.message : err}`);
    }
    if (queue.length) schedule();
  }

  // Text must be short: Minecraft chat takes about 240 characters.
  const push = (item) => {
    if (stopped) return false;
    if (!item.text || item.text.length === 0) return false;
    if (queue.length >= maxQueue) {
      logger.warn('Chat queue is full. Dropping the newest message.');
      return false;
    }
    queue.push(item);
    schedule();
    return true;
  };

  return {
    chat(text) {
      return push({ type: 'chat', text: String(text).slice(0, 240) });
    },
    whisper(to, text) {
      return push({ type: 'whisper', to: String(to).slice(0, 16), text: String(text).slice(0, 240) });
    },
    pending() {
      return queue.length;
    },
    stop() {
      stopped = true;
      queue.length = 0;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

module.exports = { createChatSender };
