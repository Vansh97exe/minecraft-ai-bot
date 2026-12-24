'use strict';

const TELEPORT_COMMANDS = new Set([
  'tpa', 'tpahere', 'tpaccept', 'tpdeny', 'tpacancel', 'tpacancelall',
  'tpacceptall', 'tpdenyall', 'tpaall', 'tpahereall', 'tpall', 'tpauto',
  'tpignore', 'tpallow', 'tprequest', 'tpask', 'tpcancel', 'call',
  'tp', 'teleport', 'tpo', 'tpohere', 'tpadeny', 'tpacancelall',
]);

const PLAYER_MESSAGING_COMMANDS = new Set([
  'msg', 'tell', 'w', 'whisper', 'reply', 'r', 'say', 'me', 'teammsg',
  'tm', 'mail', 'tellraw', 'title',
]);

function commandName(input) {
  const value = String(input || '').trim().replace(/^\/+/, '');
  return (value.split(/\s+/, 1)[0] || '').toLowerCase().split(':').pop();
}

function isTeleportCommand(input) {
  const value = String(input || '').trim().replace(/^\/+/, '');
  const name = commandName(value);
  return TELEPORT_COMMANDS.has(name) || /(?:^|\s|\/)(?:tpa(?:here|ccept|deny|cancel|ask|ll|uto|llow|ignore|request)?|tp(?:accept|deny|cancel|here|all|o|ohere)|teleport|call)(?:\s|$)/i.test(value);
}

function isRestrictedPlayerCommand(input) {
  const value = String(input || '').trim().replace(/^\/+/, '');
  return isTeleportCommand(value) || PLAYER_MESSAGING_COMMANDS.has(commandName(value)) ||
    /\b(?:tellraw|msg|tell|whisper|teammsg|say|me|reply|mail)\b/i.test(value);
}

function extractTeleportRequester(message) {
  const line = String(message || '').replace(/\u00a7[0-9a-fk-or]/gi, '').replace(/\s+/g, ' ').trim();
  const patterns = [
    /^([A-Za-z0-9_]{1,16})\b.*(?:has requested to teleport to you|requested to teleport to you|wants to teleport to you|would like to teleport to you|sent you a teleport request|has sent you a teleport request|sent a tpa request)/i,
    /^([A-Za-z0-9_]{1,16})\b.*(?:wants you to teleport to them|has requested that you teleport to them|asked you to teleport to them|sent you a tpahere request)/i,
    /^(?:teleport request from|tpa request from|tpahere request from|incoming teleport request from|you have received (?:a )?(?:teleport|tpa) request from|incoming (?:teleport|tpa) request from)\s+([A-Za-z0-9_]{1,16})\b/i,
    /^(?:\[?TPA\]?\s*)?([A-Za-z0-9_]{1,16})\s+(?:is requesting|requests)\s+(?:to teleport|a teleport)/i,
  ];
  for (const pattern of patterns) {
    const match = line.match(pattern);
    if (match) return match[1];
  }
  return null;
}

module.exports = { TELEPORT_COMMANDS, commandName, isTeleportCommand, isRestrictedPlayerCommand, extractTeleportRequester };
