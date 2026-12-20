import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { firefox, type Page } from 'playwright';
import { cloneFirefoxSession, resolveFirefoxProfileDir } from './firefoxProfile';

interface ConnectionSeed {
  name: string;
  headline: string;
  profileUrl: string;
}

interface ConnectionRecord {
  name: string;
  companyName: string;
  role: string;
  profileLink: string;
}

interface ConnectionList {
  /** False when collection stopped early because of --limit. */
  complete: boolean;
  seeds: ConnectionSeed[];
}

/** Login or security check was never completed; continuing would only record bad data. */
class AuthRequiredError extends Error {}

interface CliOptions {
  profilePath?: string;
  limit?: number;
  delayMs: number;
  resume: boolean;
  freshSession: boolean;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SESSION_DIR = path.resolve(process.cwd(), '.ff-session-profile');
const URLS_FILE = path.join(DATA_DIR, 'connections-urls.json');
const CHECKPOINT_FILE = path.join(DATA_DIR, 'checkpoint.json');
const CSV_FILE = path.join(DATA_DIR, 'connections.csv');

function parseIntOption(name: string, value: string | undefined, min: number): number {
  const n = Number(value);
  if (!value || !Number.isInteger(n) || n < min) {
    throw new Error(`${name} requires a whole number of at least ${min} (got: ${value ?? 'nothing'})`);
  }
  return n;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    delayMs: 3500,
    resume: true,
    freshSession: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--profile') {
      const value = argv[++i];
      if (!value) throw new Error('--profile requires a directory path');
      opts.profilePath = value;
    } else if (arg === '--limit') {
      opts.limit = parseIntOption(arg, argv[++i], 1);
    } else if (arg === '--delay-ms') {
      opts.delayMs = parseIntOption(arg, argv[++i], 1000);
    } else if (arg === '--no-resume') {
      opts.resume = false;
    } else if (arg === '--fresh-session') {
      opts.freshSession = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jitter(baseMs: number, spreadMs = 1500): number {
  return baseMs + Math.floor(Math.random() * spreadMs);
}

function csvEscape(value: string): string {
  let clean = (value ?? '').replace(/\r?\n/g, ' ').trim();
  // Stop spreadsheets from evaluating scraped text as a formula
  if (/^[=+\-@]/.test(clean)) clean = `'${clean}`;
  if (/[",]/.test(clean)) {
    return `"${clean.replace(/"/g, '""')}"`;
  }
  return clean;
}

function writeCsv(records: ConnectionRecord[]): void {
  const header = 'name,company_name,role,profile_link';
  const rows = records.map(
    (r) =>
      `${csvEscape(r.name)},${csvEscape(r.companyName)},${csvEscape(r.role)},${csvEscape(r.profileLink)}`
  );
  fs.writeFileSync(CSV_FILE, `${[header, ...rows].join('\n')}\n`, 'utf8');
}

async function waitForEnter(promptText: string): Promise<void> {
  const rl = readline.createInterface({ input, output });
  try {
    await rl.question(`\n${promptText}\nPress Enter to continue... `);
  } finally {
    rl.close();
  }
}

async function isAuthOrChallenge(page: Page): Promise<boolean> {
  const url = page.url().toLowerCase();
  if (
    url.includes('/login') ||
    url.includes('/authwall') ||
    url.includes('/checkpoint') ||
    url.includes('/uas/')
  ) {
    return true;
  }
  const hasCaptcha = await page
    .locator('iframe[src*="captcha"], iframe[src*="challenge"], #captcha-internal')
    .first()
    .isVisible()
    .catch(() => false);
  return hasCaptcha;
}

/** Navigates to a URL, pausing for the user until any login or security check is cleared. */
async function gotoAuthenticated(page: Page, url: string, promptText: string): Promise<void> {
  const maxPrompts = 3;
  for (let attempt = 0; ; attempt++) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    if (!(await isAuthOrChallenge(page))) return;
    if (attempt >= maxPrompts) {
      throw new AuthRequiredError('LinkedIn still requires login or a security check; stopping.');
    }
    await waitForEnter(promptText);
  }
}

async function collectConnections(page: Page, limit?: number): Promise<ConnectionList> {
  console.log('Navigating to LinkedIn Connections...');
  await gotoAuthenticated(
    page,
    'https://www.linkedin.com/mynetwork/invite-connect/connections/',
    'LinkedIn requires login or a security check in Firefox. Please complete it in the browser window.'
  );

  await page.waitForTimeout(2500);

  const collected = new Map<string, ConnectionSeed>();
  let stagnantRounds = 0;

  while (stagnantRounds < 5) {
    const batch = await page.evaluate(() => {
      const items: { name: string; headline: string; profileUrl: string }[] = [];
      const root = document.querySelector('main, [role="main"]') ?? document;
      const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="/in/"]'));

      for (const link of links) {
        // Skip links that are page furniture (e.g. your own profile) rather than connections
        if (link.closest('nav, header, footer, aside')) continue;
        const rawHref = link.getAttribute('href') || '';
        const match = rawHref.match(/(https:\/\/www\.linkedin\.com)?(\/in\/[^/?#]+)/i);
        if (!match) continue;
        const profileUrl = `https://www.linkedin.com${match[2].replace(/\/+$/, '')}`;

        const card = link.closest('li, div[data-view-name], div.mn-connection-card');
        const nameEl = card?.querySelector('.mn-connection-card__name');
        const occEl = card?.querySelector('.mn-connection-card__occupation');

        // Without the known class names, read the link's text blocks in order: name, then headline
        const texts = Array.from(link.querySelectorAll('*'))
          .filter((el) => el.childElementCount === 0 && !el.closest('.visually-hidden'))
          .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean);
        const linkText = (link.textContent || '').replace(/\s+/g, ' ').trim();

        const name =
          (nameEl?.textContent || '').replace(/\s+/g, ' ').trim() || texts[0] || linkText;
        const headline =
          (occEl?.textContent || '').replace(/\s+/g, ' ').trim() || texts[1] || '';
        if (name && name.length < 120) {
          items.push({ name, headline, profileUrl });
        }
      }
      return items;
    });

    const beforeCount = collected.size;
    for (const item of batch) {
      if (!collected.has(item.profileUrl)) {
        collected.set(item.profileUrl, item);
      }
    }

    console.log(`Collected ${collected.size} connection URLs...`);
    if (limit && collected.size >= limit) break;

    if (collected.size === beforeCount) {
      stagnantRounds++;
    } else {
      stagnantRounds = 0;
    }

    // Scroll down or click "Show more results" if present
    const showMore = page.locator('button:has-text("Show more results")').first();
    if (await showMore.isVisible().catch(() => false)) {
      await showMore.click().catch(() => {});
    } else {
      // LinkedIn scrolls inside <main>; the window itself doesn't move
      await page.evaluate(() => {
        const main = document.querySelector('main');
        if (main && main.scrollHeight > main.clientHeight) main.scrollTo(0, main.scrollHeight);
        window.scrollTo(0, document.body.scrollHeight);
      });
    }

    await sleep(jitter(1400, 1000));
  }

  const all = Array.from(collected.values());
  if (all.length === 0) {
    throw new Error('No connections found; the page may not have loaded or its layout may have changed.');
  }
  const reachedLimit = limit !== undefined && all.length >= limit;
  return { complete: !reachedLimit, seeds: reachedLimit ? all.slice(0, limit) : all };
}

async function extractLatestExperience(
  page: Page,
  seed: ConnectionSeed
): Promise<{ companyName: string; role: string }> {
  // The details page lists experience straight away; on the main profile it only loads on scroll
  await gotoAuthenticated(
    page,
    `${seed.profileUrl}/details/experience/`,
    `Security check / login prompted while visiting ${seed.name}. Please resolve it in Firefox.`
  );

  // Entries are listed latest first; some profiles have none
  const firstEntry = page
    .locator('[componentkey*="ExperienceDetailsSection"] [componentkey^="entity-collection-item"]')
    .first();
  const hasEntry = await firstEntry
    .waitFor({ state: 'attached', timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  if (hasEntry) await page.waitForTimeout(500);

  const extracted = !hasEntry ? { companyName: '', role: '' } : await firstEntry.evaluate((entry) => {
    // Matches date captions such as "Jan 2020 - Present · 3 yrs" or "Jan 2020 · 1 mo"
    const isDateCaption = (s: string) => s.length < 80 && /(19|20)\d{2}\s*([-–—·]|$)/.test(s);
    // Text lines in order, without free-text descriptions
    const lines = (els: Element[]) =>
      els
        .filter((el) => !el.querySelector('[data-testid="expandable-text-box"]'))
        .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);

    const nestedItems = Array.from(entry.querySelectorAll('ul > li'));
    // Lines of the entry itself, excluding nested lists
    const own = lines(
      Array.from(entry.querySelectorAll('p')).filter(
        (el) => !nestedItems.some((item) => item.contains(el))
      )
    );

    // Several roles at one company: the dates sit on the nested roles, not on the entry
    if (!own.slice(1).some(isDateCaption)) {
      for (const item of nestedItems) {
        const roleLines = lines(Array.from(item.querySelectorAll('p')));
        if (roleLines.slice(1).some(isDateCaption)) {
          return { companyName: own[0] ?? '', role: roleLines[0] };
        }
      }
    }

    // Single role: title, then company with an optional suffix like "Google · Full-time"
    const company = own[1] && !isDateCaption(own[1]) ? own[1] : '';
    return { companyName: company.split(' · ')[0].trim(), role: own[0] ?? '' };
  });

  if (extracted.companyName || extracted.role) {
    return extracted;
  }

  // Fallback to headline if Experience section is hidden/empty
  console.warn(`  No Experience entry found for ${seed.name}; using headline instead.`);
  // e.g. "SDE @ Acme | Speaker": only the first segment describes the current job
  const match = seed.headline.split('|')[0].match(/^(.+?)\s+(?:at\s+|@\s*)(.+)$/i);
  if (match) {
    return { role: match[1].trim(), companyName: match[2].trim() };
  }

  return {
    role: seed.headline,
    companyName: '',
  };
}

/** Returns the saved list only if it covers this run; a list cut short by --limit may not. */
function loadConnectionList(limit?: number): ConnectionList | null {
  if (!fs.existsSync(URLS_FILE)) return null;
  const saved = JSON.parse(fs.readFileSync(URLS_FILE, 'utf8')) as Partial<ConnectionList>;
  if (!Array.isArray(saved.seeds) || saved.seeds.length === 0) return null;
  const coversLimit = limit !== undefined && saved.seeds.length >= limit;
  return saved.complete || coversLimit ? { complete: !!saved.complete, seeds: saved.seeds } : null;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(DATA_DIR, { recursive: true });

  if (!fs.existsSync(SESSION_DIR) || opts.freshSession) {
    const sourceDir = resolveFirefoxProfileDir(opts.profilePath);
    if (!sourceDir && opts.profilePath) {
      throw new Error(`Firefox profile directory not found: ${opts.profilePath}`);
    }
    fs.rmSync(SESSION_DIR, { recursive: true, force: true });
    if (sourceDir) {
      console.log(`Cloning Firefox cookies/session from: ${sourceDir}`);
      cloneFirefoxSession(sourceDir, SESSION_DIR);
    } else {
      console.log('No existing Firefox profile found; launching fresh session.');
      fs.mkdirSync(SESSION_DIR, { recursive: true });
    }
  } else {
    console.log(`Reusing existing session in ${SESSION_DIR} (pass --fresh-session to re-clone).`);
  }

  const context = await firefox.launchPersistentContext(SESSION_DIR, {
    headless: false,
    viewport: { width: 1280, height: 860 },
  });

  // tsx compiles named functions to call a __name helper that doesn't exist in the browser page
  await context.addInitScript('globalThis.__name = (fn) => fn;');

  const page = context.pages()[0] ?? (await context.newPage());

  try {
    let list = opts.resume ? loadConnectionList(opts.limit) : null;
    if (list) {
      console.log(`Loaded ${list.seeds.length} connection URLs from checkpoint.`);
    } else {
      list = await collectConnections(page, opts.limit);
      fs.writeFileSync(URLS_FILE, JSON.stringify(list, null, 2), 'utf8');
      console.log(`Saved ${list.seeds.length} connection URLs to ${URLS_FILE}`);
    }

    let seeds = list.seeds;
    if (opts.limit && seeds.length > opts.limit) {
      seeds = seeds.slice(0, opts.limit);
    }

    const doneMap = new Map<string, ConnectionRecord>();
    if (opts.resume && fs.existsSync(CHECKPOINT_FILE)) {
      const prev = JSON.parse(fs.readFileSync(CHECKPOINT_FILE, 'utf8')) as ConnectionRecord[];
      for (const r of prev) {
        doneMap.set(r.profileLink, r);
      }
      console.log(`Resuming: ${doneMap.size}/${seeds.length} profiles already processed.`);
    }

    let failed = 0;
    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i];
      if (doneMap.has(seed.profileUrl)) continue;

      console.log(`[${i + 1}/${seeds.length}] Checking ${seed.name}...`);
      try {
        const exp = await extractLatestExperience(page, seed);
        const record: ConnectionRecord = {
          name: seed.name,
          companyName: exp.companyName,
          role: exp.role,
          profileLink: seed.profileUrl,
        };
        doneMap.set(seed.profileUrl, record);

        const allRecords = Array.from(doneMap.values());
        fs.writeFileSync(CHECKPOINT_FILE, JSON.stringify(allRecords, null, 2), 'utf8');
        writeCsv(allRecords);
      } catch (err) {
        // Every later profile would fail the same way, so stop here; progress is already saved
        if (err instanceof AuthRequiredError || page.isClosed()) throw err;
        failed++;
        console.warn(`Failed on ${seed.profileUrl}:`, (err as Error).message);
      }

      await sleep(jitter(opts.delayMs, 1800));
    }

    writeCsv(Array.from(doneMap.values()));
    console.log(`\nDone! Exported ${doneMap.size} connections to ${CSV_FILE}`);
    if (failed > 0) {
      console.warn(`${failed} profiles failed; run again without --no-resume to retry them.`);
      process.exitCode = 1;
    }
  } finally {
    await context.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
