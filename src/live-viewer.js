// src/live-viewer.js
// Starts the Prismarine 3D viewer for one connected Mineflayer bot.
//
// Why an internal port: the prismarine-viewer library makes its own HTTP and
// socket.io server. It cannot share an existing Express server. So it listens
// on 127.0.0.1 only, and the main server proxies /live/ to it. The public
// Render port stays the one and only public port.

'use strict';

const net = require('net');

// Ask the OS for a free local port. The viewer library needs a port number
// before it starts, and it does not report the port it got.
function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startLiveViewer(bot, { logger = console, viewDistance = 6, prefix = '/live' } = {}) {
  if (!bot || !bot.entity) {
    throw new Error('The bot must be spawned before the live viewer can start.');
  }

  const port = await findFreePort();

  // Loaded here so the app still starts if the optional viewer fails to load.
  const { mineflayer } = require('prismarine-viewer');

  let closed = false;

  // The library starts its own server and adds bot.viewer.close().
  mineflayer(bot, { port, prefix, viewDistance, firstPerson: false });

  logger.info(`Live viewer started on 127.0.0.1:${port} (public path ${prefix}/).`);

  return {
    port,
    prefix,
    close() {
      if (closed) return;
      closed = true;
      try {
        bot.viewer?.close?.();
      } catch (err) {
        logger.warn(`Live viewer close failed: ${err?.message || err}`);
      }
    },
  };
}

module.exports = { startLiveViewer, findFreePort };
