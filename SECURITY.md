# Security

Orbit Browser is an early, personal project (v0.1.0). It has had no independent security audit and has no automatic
updates, so Chromium fixes arrive only when the Electron version in this repo is raised and you pull and rebuild.

## Reporting a vulnerability

Please do not open a public issue. Use **Security → Report a vulnerability** on this repository's GitHub page and include
the steps to reproduce. Only the latest commit on `master` is supported.

## Known limits

- Saved passwords are encrypted with the Windows user account (Electron `safeStorage`, DPAPI). This does not protect them
  from other programs running as the same Windows user.
- Login forms inside iframes and OAuth popup windows are neither saved nor filled.
