# Minecraft AI Companion

A private dashboard-controlled Mineflayer companion for the configured Minecraft server. It includes a deterministic task router, a live 3D view of the bot's world, and a dashboard chat panel.

## Features

- Password-protected dashboard with login throttling, connect/disconnect, live status, health/food/position/direction, recent activity and task input.
- **Live Viewer**: a real-time 3D view of the bot's actual Minecraft world (blocks, terrain, entities and players), served at `/live/` through the same public port as the dashboard. The camera follows the bot as it moves.
- **Minecraft chat panel**: shows incoming chat, sends normal chat as the bot, with length limits and rate limiting. It never accepts slash commands.
- Dashboard task phrases: `follow me`, `come here`, `stop`, `inventory`, `status`, `go to 10 64 -20`, `mine 8 oak log`, `mine area stone radius 3`, `craft 4 torch`, `eat`, and `equip iron pickaxe`.
- In-game owner-authenticated command system from Stage 4B. Only `OWNER_USERNAME` can start an HMAC challenge; all other players are ignored. Use `!auth` and generate the response code with `npm run auth -- <challenge>` on a trusted device.
- Safe pathfinding (no digging, no tower/parkour), follow, manual movement, bounded mining, inventory/tool handling and deny-listed protected blocks.
- AuthMeReloaded prompt handling for the bot account (`/register` or `/login`) and reconnect after unexpected disconnects.
- Verification challenges (for example Sonar) are reported in the dashboard only. The bot never tries to solve or bypass them.
- `/healthz` hosting health endpoint.

## Dashboard sign-in

The dashboard is one HTML page plus one JavaScript file (`public/index.html`, `public/dashboard.js`). The page used to be a string inside `index.js`. That string turned the `\r?\n` in a regular expression into a real newline, so the browser stopped with `Invalid regular expression: missing /` and the sign-in code never ran. The page is now a normal file, so this cannot happen again.

Sign-in uses `POST /api/login` with the password from the form. A valid password creates a server session in an `HttpOnly`, `SameSite=Lax` cookie. The session stays after a page refresh. `POST /api/logout` destroys it. Five wrong tries from one address block sign-in for five minutes.

## Live Viewer and same-port design

The viewer library (`prismarine-viewer`) needs its own HTTP and WebSocket listener. This project starts that listener on a free local port (`127.0.0.1`) and proxies `/live/` HTTP requests and WebSocket upgrades through the main Express server. So:

- There is one public port: the `PORT` in your `.env`.
- No second service, no second public port, no hardcoded public port.
- The viewer path is `/live/`; its socket path is `/live/socket.io`.
- Both HTTP and WebSocket access need a signed-in dashboard session. Unauthenticated requests get `401`.
- If the bot is offline, `/live/` answers `503` with a clear message.
- When the bot disconnects, the viewer stops. When the bot reconnects, a new viewer starts.

## Configure the VM

Put these values in `.env` on the VM. Do not commit real values.

| Variable | Value |
|---|---|
| `MC_HOST` | `mystromc.fun` |
| `MC_PORT` | `20048` |
| `MC_VERSION` | `1.21.4` |
| `BOT_USERNAME` | A separate bot username (not the owner) |
| `MC_AUTH` | `offline` only if the server accepts offline-mode clients |
| `OWNER_USERNAME` | `Vanshisdeadly` |
| `OWNER_SECRET` | Random secret, at least 32 characters |
| `AUTHME_PASSWORD` | The bot account's own AuthMe password |
| `DASHBOARD_PASSWORD` | Your private dashboard password, at least 8 characters |
| `SESSION_SECRET` | Random secret, at least 32 characters |
| `PORT` | `3000` (or any free port) |
| `TRUST_PROXY` | `false` for a direct connection; `1` only behind nginx or Caddy |
| `NODE_ENV` | `production` |
| `VIEWER_ENABLED` | `true` (set `false` to save memory) |
| `VIEWER_VIEW_DISTANCE` | `6` (2 to 16; higher uses more memory) |
| `AUTO_EAT` | `true` or `false` |
| `AUTO_ARMOR` | `true` or `false` |

Generate a secret locally with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Generate separate values for `OWNER_SECRET` and `SESSION_SECRET`. Never paste secrets into chat or GitHub.

### Run on the VM

1. Copy the project to the VM (for example with `git clone` or `scp`). Do not copy `node_modules`.
2. Install Node.js 20 or newer. Then run `npm install` in the project folder.
3. Copy `.env.example` to `.env` and fill in the values above.
4. Run `npm start`. The log shows `dashboard listening on port 3000`.
5. Open `http://<vm-ip>:3000` in your browser and sign in.
6. Click **Connect bot**, wait for the bot to spawn, then scroll to **Live Viewer**. The 3D view needs a few seconds to load the first chunks.

### Keep it running with systemd

Create `/etc/systemd/system/mc-companion.service` (change the user and path):

```
[Unit]
Description=Minecraft AI Companion
After=network-online.target
Wants=network-online.target

[Service]
User=mcbot
WorkingDirectory=/home/mcbot/minecraft-ai-bot
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

Then run:

```
sudo systemctl daemon-reload
sudo systemctl enable --now mc-companion
sudo journalctl -u mc-companion -f
```

### HTTPS on the VM (optional but recommended)

Use nginx or Caddy as a reverse proxy in front of the app. Forward HTTP and WebSocket to `http://127.0.0.1:3000`, then set `TRUST_PROXY=1` in `.env` and restart the service. Caddy example (`/etc/caddy/Caddyfile`):

```
bot.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

Caddy adds HTTPS and forwards WebSocket upgrades on its own. If you use nginx, add `proxy_set_header Upgrade $http_upgrade;` and `proxy_set_header Connection "upgrade";` so `/live/` works.

### Firewall

Open only the dashboard port (or only 80 and 443 when a proxy handles HTTPS). The viewer library also listens on a random local port on all interfaces, so block other inbound ports with a firewall, for example:

```
sudo ufw default deny incoming
sudo ufw allow OpenSSH
sudo ufw allow 3000/tcp
sudo ufw enable
```

## Local run

1. Copy `.env.example` to `.env` and fill it in privately.
2. Run `npm install` (Node.js 20 or newer).
3. Run `npm test`.
4. Run `npm start` and open `http://localhost:3000`.

The same steps work on the VM. Use `setsid nohup npm start > bot.log 2>&1 &`, `pm2` or the systemd unit to keep it running after you close the terminal.

If AuthMe's prompt wording differs, set `AUTHME_REGISTER_REGEX` and `AUTHME_LOGIN_REGEX` to match the exact server prompt.

## Dependencies added for this version

- `prismarine-viewer@^1.33.0` — the 3D viewer.
- `canvas@^3.1.0` — required by prismarine-viewer on the server side. It uses a prebuilt binary on normal Linux hosting.
- `http-proxy@^1.18.1` — same-port HTTP and WebSocket proxy.

## Security notes

- Only signed-in dashboard users can use the viewer, chat, tasks, commands and the schematic builder.
- The chat endpoint sends normal chat only. It rejects `/commands`, new lines, empty text and text over 240 characters, and it limits sends to one per 1.5 seconds.
- In-game owner commands still need the HMAC challenge. Other players are ignored.
- Environment secrets are never sent to the browser. The frontend has no keys.
- The dashboard password is compared in constant time and is never logged.

## Important limitations

- The dashboard uses plain HTTP by default. Put it behind HTTPS (nginx or Caddy on the VM) before you use it on the internet.
- The viewer is a live render of loaded chunks only. It shows what the server sends to the bot; distant land appears as the bot moves.
- The viewer library binds its internal port on all interfaces. Block that port with the VM firewall, or keep only the dashboard port open to the internet.
- Activity and chat history are kept in memory only. They are lost when the service restarts.
- Login sessions use Express's in-memory session store. A restart signs everyone out.
- This project is not a general-purpose reasoning LLM. The task router supports the documented phrases and rejects unknown requests rather than guessing.
- The bot has no autonomous PvP/combat module.
- Offline-mode username identity is not cryptographic. The in-game HMAC challenge and dashboard password reduce impersonation risk.
- Reconnect logic only runs while the service process is running. Use the systemd unit or `pm2` (or `screen`/`tmux`) to keep it alive after you close the SSH session.
- If the zip you received contains real secrets in an `.env` file, change those passwords and secrets on the server now.

## Survival and schematic builder additions

### Owner-only player interaction

- Public chat and private messages from anyone except `OWNER_USERNAME` are ignored as commands. The dashboard chat panel can show them.
- The bot does not relay player messages.
- Dashboard server commands that send player messages (`msg`, `tell`, `w`, `say`, etc.) or teleport requests (`tpa`, `tpahere`, `tpaccept`, etc.) are blocked.
- The bot can send `/tpa Vanshisdeadly` or `/tpahere Vanshisdeadly` only. It auto-accepts a request only when the server announcement identifies `Vanshisdeadly`; other requesters are ignored.

### Automatic survival

`AUTO_EAT=true` enables eating safe food when hunger reaches 14 or lower. `AUTO_ARMOR=true` equips better armor from the bot's own inventory.

### Schematic construction and farm preparation

1. Connect the bot and upload a Sponge `.schem` or MCEdit `.schematic` from the password-protected dashboard. In-game chat cannot upload or select a schematic.
2. Enter the world anchor X/Y/Z.
3. Enter one or more material chest coordinates, one `x,y,z` per line.
4. Enter one or more tools/armour chest coordinates and one or more temporary-block chest coordinates.
5. Start the build. The bot checks stock, takes a small pickaxe/tool/armour kit, clears the full schematic bounding box, then builds bottom-up.
6. If a block has no usable adjacent support, the bot can place a temporary support column (up to 64 blocks down).

The clear-area step is destructive inside the exact schematic bounding box. Test first with a small schematic in an empty area. Schematic state fidelity depends on the server's Minecraft version and schematic format.
