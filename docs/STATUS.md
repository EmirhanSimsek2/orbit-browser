# Status — Orbit Browser

## Now
- v0.1.0, private repo, runs from source (`npm start` or the desktop shortcut); there is no installer or release.
- Workspaces, themes, tab sleep, split view, adblock, bookmarks, favicons and snapshots are in place.
- 34 unit tests and the typecheck pass (2026-12-23). CI runs typecheck, tests and build on every push and PR.

## Next target
- TODO: not set yet (the user decides).

## Open questions
- `src/main/adblockEngine.ts` imports `tldts-experimental`, which `package.json` does not list (it only comes in through
  another package). Add it as a direct dependency?

## Last known deploy
- None (desktop app, no release yet).
