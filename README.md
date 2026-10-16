# TallyHo! 🃏

A lightweight, mobile-first card game scorekeeper. Dark theme, chartreuse accents, zero backend.

## Features

- **Setup** — add 2–16 players (late arrivals can join mid-game, up to 16), optional target score, highest-or-lowest-wins toggle
- **Scoreboard** — ranked ladder with running totals, progress bars toward the target, leader highlighted
- **Score entry** — bottom-sheet keypad, negatives allowed, animated totals on save
- **Winner screen** — confetti when a player crosses the target, with rematch / keep-playing options
- **Hand history** — collapsible log of every hand, undo the last hand
- **Persistence** — game state lives in localStorage; a refresh never loses the game

## Running

It's plain static files — no build step, no dependencies. Serve the folder any way you like:

```sh
npx serve .
```

or just open `index.html` in a browser.

## Stack

Vanilla HTML/CSS/JS. Fonts: [Anton](https://fonts.google.com/specimen/Anton) and [Space Grotesk](https://fonts.google.com/specimen/Space+Grotesk) via Google Fonts.
