# LinkedIn Connections Agent (Firefox + Playwright)

Opens Firefox with your logged-in LinkedIn cookies, collects your connections, checks each profile's latest Experience entry, and writes `data/connections.csv` (`name,company_name,role,profile_link`).

## ⚠️ Read before using

- **This breaks LinkedIn's rules.** LinkedIn's [User Agreement](https://www.linkedin.com/legal/user-agreement) prohibits scraping and automated access. Using this tool can get your account restricted or permanently banned. The delays between visits do not make it safe or undetectable.
- **Profile visits may be visible.** The tool opens each connection's profile while logged in as you, so people may see that you viewed them, depending on your settings.
- **The export is other people's personal data.** Privacy laws such as the GDPR may apply to how you store and use it. Don't publish or sell it, or use it for spam.
- **Never share `.ff-session-profile/`.** It holds a copy of your Firefox cookies for every site, not just LinkedIn, along with your Firefox key database. Anyone who gets it may be able to use your logged-in accounts. Delete the folder when you're done.
- **Keep `data/` private.** It contains your connections' names, jobs and profile links. Both folders are in `.gitignore`; don't force-add them.

LinkedIn's official alternative is its [data export](https://www.linkedin.com/mypreferences/d/download-my-data), which can include your connections.

This project is not affiliated with or endorsed by LinkedIn. It is provided as is, with no warranty, and you use it at your own risk.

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
