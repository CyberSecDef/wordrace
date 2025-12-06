/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const WebSocket = require('ws');

const HOST = "0.0.0.0"
const PORT = 8007;
const ROUND_WORD_LENGTHS = [4, 5, 6, 7, 8];
const GAME_END_RESET_DELAY_MS = 15000; // 15 seconds after round 5 winner modal
const LEADERBOARD_STALE_MS = 60_000; // remove players idle >60s if disconnected
const PING_INTERVAL_MS = 20_000;
const ROUND_TRANSITION_DELAY_MS = 15000; // 15s between rounds


const app = express();
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));


// Load word bank (grouped by length for efficiency)
const wordsPath = path.join(__dirname, 'data', 'words.json');
const WORDS = JSON.parse(fs.readFileSync(wordsPath, 'utf-8')); // { "4": [...], "5":[...], ... }

// Basic helpers
function pickRandom(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

function scoreMask(guess, target) {
  // Returns array of 'green'|'yellow'|'grey' following standard Wordle-like rules
  const len = target.length;
  const res = Array(len).fill('grey');
  const targetCounts = {};
  for (let i = 0; i < len; i++) {
    const t = target[i];
    targetCounts[t] = (targetCounts[t] || 0) + 1;
  }
  // Greens
  for (let i = 0; i < len; i++) {
    if (guess[i] === target[i]) {
      res[i] = 'green';
      targetCounts[guess[i]] -= 1;
    }
  }
  // Yellows
  for (let i = 0; i < len; i++) {
    if (res[i] === 'green') continue;
    const g = guess[i];
    if (targetCounts[g] > 0) {
      res[i] = 'yellow';
      targetCounts[g] -= 1;
    }
  }
  return res;
}

// Game state
const state = {
  roundIndex: 0,                // 0..4
  targetWord: '',               // current target
  startWord: '',                // start hint for the round
  roundGuesses: {},             // playerId => [{word, mask, ts}]
  players: new Map(),           // playerId => { id, name, score, connected, lastSeen }
  eventLog: [],                 // {ts,message}
  hasGameEnded: false
};

function logEvent(message) {
  const entry = { ts: Date.now(), message };
  state.eventLog.push(entry);
  if (state.eventLog.length > 500) state.eventLog.shift();
  broadcast({ type: 'eventLog', event: entry });
}

function resetRound(roundIdx) {
  state.roundIndex = roundIdx;
  const len = ROUND_WORD_LENGTHS[roundIdx];
  const bank = WORDS[String(len)] || [];
  // Need a valid pair: startWord and targetWord distinct and same length
  state.targetWord = pickRandom(bank);
  let start = pickRandom(bank);
  // Prefer a start word that shares at least one letter, but not identical
  let tries = 0;
  while ((start === state.targetWord || scoreMask(start, state.targetWord).every(c => c === 'grey')) && tries < 200) {
    start = pickRandom(bank);
    tries++;
  }
  state.startWord = start;
  state.roundGuesses = {};
  state.hasGameEnded = false;
  logEvent(`New round started: Round ${roundIdx + 1} (length ${len}).`);
}

function fullSnapshot() {
  // Provide the minimum to recreate UI
  return {
    type: 'snapshot',
    roundIndex: state.roundIndex,
    lengths: ROUND_WORD_LENGTHS,
    startWord: state.startWord,
    targetLength: state.targetWord.length,
    startMask: scoreMask(state.startWord, state.targetWord),
    guesses: state.roundGuesses,
    players: leaderboardTop10(),
    eventLog: state.eventLog.slice(-200),
    hasGameEnded: state.hasGameEnded
  };
}

function leaderboardTop10() {
  const list = [];
  for (const [, p] of state.players.entries()) {
    list.push({ id: p.id, name: p.name, score: p.score, connected: p.connected, lastSeen: p.lastSeen });
  }
  list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return list.slice(0, 10);
}

function pruneStalePlayers() {
  const now = Date.now();
  for (const [id, p] of state.players.entries()) {
    if (!p.connected && now - p.lastSeen > LEADERBOARD_STALE_MS) {
      state.players.delete(id);
    }
  }
}

function endGameAndScheduleRestart() {
  state.hasGameEnded = true;
  // Compute winner(s)
  const players = Array.from(state.players.values());
  players.sort((a, b) => b.score - a.score);
  const topScore = players[0]?.score ?? 0;
  const winners = players.filter(p => p.score === topScore).map(p => ({ id: p.id, name: p.name, score: p.score }));
  broadcast({ type: 'gameEnd', winners, delayMs: GAME_END_RESET_DELAY_MS });
  logEvent(`Game ended. Winner(s): ${winners.map(w => `${w.name} (${w.score})`).join(', ') || 'No players'}. Restarting soon.`);
  setTimeout(() => {
    // Reset all scores and start a fresh game at round 1
    for (const [, p] of state.players.entries()) {
      p.score = 0;
    }
    resetRound(0);
    broadcast(fullSnapshot());
  }, GAME_END_RESET_DELAY_MS);
}

function advanceRoundOrEnd() {
  if (state.roundIndex < ROUND_WORD_LENGTHS.length - 1) {
    resetRound(state.roundIndex + 1);
    broadcast(fullSnapshot());
  } else {
    endGameAndScheduleRestart();
  }
}

// Server + WS setup
const server = http.createServer(app);

let wss = null;

function send(ws, obj) {
  try { ws.send(JSON.stringify(obj)); } catch (e) { /* noop */ }
}

function broadcast(obj) {
  // No-op if wss isn't initialized yet (e.g., during boot logging)
  if (!wss || wss.clients.size === 0) return;
  const payload = JSON.stringify(obj);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  }
}



function send(ws, obj) {
  try { ws.send(JSON.stringify(obj)); } catch (e) { /* noop */ }
}

function broadcast(obj) {
  const payload = JSON.stringify(obj);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  }
}

function sanitizeName(name) {
  if (!name || typeof name !== 'string') return 'Player';
  return name.trim().slice(0, 16) || 'Player';
}

function ensurePlayer(playerId, name) {
  let p = state.players.get(playerId);
  if (!p) {
    p = { id: playerId, name: sanitizeName(name), score: 0, connected: true, lastSeen: Date.now() };
    state.players.set(playerId, p);
    logEvent(`${p.name} joined the game.`);
  } else {
    p.name = sanitizeName(name || p.name);
    p.connected = true;
    p.lastSeen = Date.now();
  }
  return p;
}

function recordGuess(playerId, word) {
  const len = state.targetWord.length;
  if (!word || word.length !== len) {
    return { ok: false, reason: 'Invalid length' };
  }
  const bank = WORDS[String(len)] || [];
  const mask = scoreMask(word, state.targetWord);
  if (!state.roundGuesses[playerId]) state.roundGuesses[playerId] = [];
  state.roundGuesses[playerId].push({ word, mask, ts: Date.now() });

  // Win?
  if (word === state.targetWord) {
    const p = state.players.get(playerId);
    if (p) p.score += 1;
    logEvent(`${p?.name || 'Unknown'} guessed the word "${state.targetWord}" and won Round ${state.roundIndex + 1}.`);

    // Tell everyone who won the round
    broadcast({ type: 'roundWin', playerId, name: p?.name, word, roundIndex: state.roundIndex });

    // If final round, go to game end flow; otherwise, show round-over banner and delay next round
    if (state.roundIndex < ROUND_WORD_LENGTHS.length - 1) {
      broadcast({
        type: 'roundOver',
        roundIndex: state.roundIndex,
        nextRoundIndex: state.roundIndex + 1,
        delayMs: ROUND_TRANSITION_DELAY_MS,
        winner: { id: p?.id, name: p?.name, score: p?.score ?? 0 }
      });

      // Schedule the next round; this also clears all prior guesses server-side
      setTimeout(() => {
        resetRound(state.roundIndex + 1);
        broadcast(fullSnapshot()); // clients will rebuild from scratch (no guesses)
      }, ROUND_TRANSITION_DELAY_MS);
    } else {
      endGameAndScheduleRestart();
    }

    return { ok: true, mask, win: true };
  }
  return { ok: true, mask, win: false };
}

// Periodic housekeeping
setInterval(() => {
  pruneStalePlayers();
  broadcast({ type: 'leaderboard', players: leaderboardTop10() });
}, 5000);

// WS connection handling
wss = new WebSocket.Server({ server });

wss.on('connection', (ws) => {
  ws.isAlive = true;

  ws.on('pong', () => { ws.isAlive = true; });

  send(ws, { type: 'hello', serverTime: Date.now() });
  send(ws, fullSnapshot());

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    const now = Date.now();

    if (msg.type === 'identify') {
      const { playerId = uuidv4(), name = 'Player' } = msg;
      const p = ensurePlayer(playerId, name);
      ws.playerId = p.id;
      send(ws, { type: 'identified', playerId: p.id, name: p.name });
      broadcast({ type: 'leaderboard', players: leaderboardTop10() });
      return;
    }

    if (!ws.playerId) return;

    if (msg.type === 'heartbeat') {
      const p = state.players.get(ws.playerId);
      if (p) p.lastSeen = now;
      return;
    }

    if (msg.type === 'setName') {
      const p = state.players.get(ws.playerId);
      if (!p) return;
      const old = p.name;
      p.name = sanitizeName(msg.name);
      p.lastSeen = now;
      logEvent(`${old} is now ${p.name}.`);
      broadcast({ type: 'leaderboard', players: leaderboardTop10() });
      return;
    }

    if (msg.type === 'guess') {
      const { word } = msg;
      const p = state.players.get(ws.playerId);
      if (!p) return;
      p.lastSeen = now;
      const result = recordGuess(ws.playerId, (word || '').toLowerCase());
      if (!result.ok) {
        send(ws, { type: 'error', message: result.reason });
        return;
      }
      // Broadcast the guess feedback to the player only; others can infer via event log and their own UI
      send(ws, { type: 'guessResult', word, mask: result.mask, win: !!result.win });
      // For shared viewing, also push a minimal guess event
      broadcast({ type: 'guessEcho', playerId: ws.playerId, name: p.name, word, mask: result.mask });
      return;
    }

  });

  ws.on('close', () => {
    if (ws.playerId) {
      const p = state.players.get(ws.playerId);
      if (p) {
        p.connected = false;
        p.lastSeen = Date.now();
        logEvent(`${p.name} left the game.`);
        broadcast({ type: 'leaderboard', players: leaderboardTop10() });
      }
    }
  });
});

// Liveness ping to terminate dead sockets
const interval = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { try { ws.terminate(); } catch (e) {} continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  }
}, PING_INTERVAL_MS);

resetRound(0);

server.listen(PORT, () => {
  console.log(`✅ Word game server listening on http://${HOST}:${PORT}`);
});

broadcast(fullSnapshot());

process.on('SIGINT', () => { clearInterval(interval); process.exit(0); });
