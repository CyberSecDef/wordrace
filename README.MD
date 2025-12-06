# Word Race — 5 Rounds (Node + WebSocket)

Multiplayer, round-based word game. Mobile-first, colorful UI. Five rounds, word lengths 4–8. First to guess the server-chosen word each round gains a point. After round five, winners are shown with confetti; game resets in 15 seconds.

## Features

- Express static hosting + `ws` WebSocket server on **TCP 8007**.
- Unlimited players; leaderboard (Top 10 by total points), stale/disconnected players auto-pruned.
- Sticky status bar, event log (joins, leaves, wins, new rounds).
- Name entry (max 16 chars), stored in cookie/localStorage; auto reconnection & page auto-refresh if broken >10s.
- Start word hint row, per-guess color feedback, alphabet strip summarizing best-known letter status.
- Word cloud of currently possible matches filtered by your guesses (limited to 500 words per length for payload sanity).
- Game ends after 5 rounds; confetti celebration; restart after 15s with scores reset.

## Install & Run

```bash
npm install
npm start
# visit http://localhost:8007
