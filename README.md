# TallyHo! 🃏

A lightweight, mobile-first card game scorekeeper. Light theme, burgundy accents, no login.

## Features

- **Setup** — add 2–16 players (late arrivals can join mid-game, up to 16), optional target score, highest-or-lowest-wins toggle
- **Scoreboard** — running totals, last-hand and to-go stats, progress bars toward the target, leader highlighted
- **Score entry** — bottom-sheet keypad, negatives allowed, animated totals on save
- **Winner screen** — confetti when a player crosses the target, with rematch / keep-playing options
- **Hand history** — collapsible log of every hand, undo the last hand
- **Live sharing** — share a 4-letter code or link so friends can follow along live (view-only), or a scorekeeper code/link so they can enter scores too
- **Persistence** — your game lives in localStorage; a refresh never loses it

## Running locally

```sh
node dev-server.js
```

Serves the app on http://localhost:4173 along with the `/api/game` sharing endpoint, backed by an in-memory store (no database needed; shared games reset when the server restarts).

## Live sharing

`/api/game` is a Vercel serverless function that stores each shared game in Upstash Redis. It reads `KV_REST_API_URL` / `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`), which Vercel adds automatically when an Upstash for Redis store is connected to the project. Without them, sharing returns 503 and the rest of the app works as usual.

- Anyone with the 4-letter code can **view**. Writing needs the scorekeeper key (in scorekeeper links) or the owner key (stays on the device that started sharing). Only the owner can stop sharing.
- Devices poll every 3 seconds while the page is visible. Writes are versioned. If two scorekeepers save at once, the second device replays its change on top of the latest copy, so both hands are kept.
- Shared games expire 48 hours after their last change.

## Stack

Vanilla HTML/CSS/JS, plus one dependency-free Node serverless function. Font: [Space Grotesk](https://fonts.google.com/specimen/Space+Grotesk) via Google Fonts.
