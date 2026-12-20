# LinkedIn Connections Agent (Firefox + Playwright)

Opens Firefox with your logged-in LinkedIn cookies, collects your connections, checks each profile's latest Experience entry, and writes `data/connections.csv` (`name,company_name,role,profile_link`).

## Setup

Install Playwright's Firefox browser once:

```bash
npm run install-browser
```

## Usage

```bash
# Test with your first 5 connections
npm start -- --limit 5

# Full run (resumes automatically from data/checkpoint.json if interrupted)
npm start

# Re-clone cookies from your main Firefox profile & start fresh
npm start -- --fresh-session --no-resume
```

### Options
- `--profile <path>`: Explicit Firefox profile directory (auto-detected from `~/.mozilla/firefox/profiles.ini` by default). Only used when cookies are copied, so add `--fresh-session` to switch profiles.
- `--limit <n>`: Only process the first `n` connections. A later run without it collects the full list and keeps the profiles already done.
- `--delay-ms <ms>`: Base delay between profile visits (default `3500` ms + random jitter; minimum `1000`).
- `--no-resume`: Re-fetch connection URLs and re-scan all profiles.
- `--fresh-session`: Re-copy cookies from your Firefox profile.

> **Note**: If LinkedIn prompts for login or a security check, complete it manually in the visible Firefox window and press `Enter` in the terminal.
