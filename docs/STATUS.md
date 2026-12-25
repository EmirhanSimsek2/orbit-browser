# Status — Orbit Browser

## Now
- v0.1.0, MIT licensed, runs from source (`npm start` or the desktop shortcut); there is no installer or release.
- Workspaces, themes, tab sleep, split view, adblock, bookmarks, favicons, snapshots and saved passwords are in place.
- Typecheck, unit tests, build and the smoke test on a real Electron pass (2026-12-25). Saving a password worked on one real site; the Windows check before copying is not tried yet. CI runs typecheck, tests and build on every push and PR.

## Next target
- TODO: not set yet (the user decides).

## Open questions
- Add a linter (new dependency)?
- Run `npm run test:smoke` in CI too? It passes on this PC; the screen-share part is untested on a GitHub runner.

## Last known deploy
- None (desktop app, no release yet).
