// src/live-proxy.js
// Proxies HTTP and WebSocket traffic for /live/ from the main Express server
// to the internal Prismarine viewer server.
//
// Why: Render gives one public port (PORT). The viewer library needs its own
// listener. This module makes the viewer reachable through the main port only,
// and it refuses unauthenticated requests.

'use strict';

const httpProxy = require('http-proxy');

function createLiveProxy({ logger = console, getPort, isAuthenticated, onWsOpen, prefix = '/live' }) {
  const proxy = httpProxy.createProxyServer({
    ws: true,
    xfwd: true,
    proxyTimeout: 20000,
    timeout: 20000,
  });

  // One viewer socket is open once the handshake with the viewer server worked.
  proxy.on('proxyReqWs', (proxyReq, req, socket) => {
    try { onWsOpen?.(socket); } catch { /* ignore */ }
  });

  proxy.on('error', (err, req, res) => {
    logger.warn(`Live viewer proxy error: ${err?.message || err}`);

    // For a WebSocket request res is the raw socket.
    if (res && typeof res.writeHead === 'function') {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'The live viewer is not available right now.' }));
      } else {
        res.end();
      }
      return;
    }

    try {
      res?.destroy?.();
    } catch {
      /* ignore */
    }
  });

  function target() {
    const port = getPort();
    if (!port) return null;
    return `http://127.0.0.1:${port}`;
  }

  // Express route handler. req.url still has the /live prefix, so the viewer
  // sees the same path it served (it builds its socket.io path from it).
  function handleHttp(req, res) {
    const address = target();
    if (!address) {
      res.status(503).json({ error: 'The live viewer is not running. Connect the bot first.' });
      return;
    }

    req.url = req.originalUrl;
    proxy.web(req, res, { target: address });
  }

  // Raw WebSocket upgrade from the main HTTP server.
  // The session check comes first, so an unauthenticated caller learns nothing
  // about the viewer state.
  function handleUpgrade(req, socket, head) {
    isAuthenticated(req, (ok) => {
      if (!ok) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const address = target();

      if (!address) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      // Do not let a slow handshake keep a socket open forever.
      socket.setTimeout?.(30000, () => socket.destroy?.());

      proxy.ws(req, socket, head, { target: address });
    });
  }

  return { handleHttp, handleUpgrade, close: () => proxy.close(), prefix };
}

module.exports = { createLiveProxy };
