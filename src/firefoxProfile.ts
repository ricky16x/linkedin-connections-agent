import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Resolves the user's default Firefox profile directory from ~/.mozilla/firefox/profiles.ini
 * (or uses an explicit path if provided).
 */
export function resolveFirefoxProfileDir(explicitPath?: string): string | null {
  if (explicitPath) {
    const resolved = path.resolve(explicitPath);
    return fs.existsSync(resolved) ? resolved : null;
  }

  const ffRoot = path.join(os.homedir(), '.mozilla', 'firefox');
  const iniPath = path.join(ffRoot, 'profiles.ini');
  if (!fs.existsSync(iniPath)) return null;

  const raw = fs.readFileSync(iniPath, 'utf8');
  const blocks = raw.split(/\r?\n(?=\[)/);

  interface ProfileEntry {
    path?: string;
    isRelative: boolean;
    isDefault: boolean;
  }

  const entries: ProfileEntry[] = [];
  // Modern Firefox records the profile it really uses in [Install<hash>] sections;
  // the Default=1 flag on a [Profile] section is often a stale, empty profile.
  const installDefaults: string[] = [];
  for (const block of blocks) {
    if (block.startsWith('[Install')) {
      const installDefault = block.match(/^Default=(.+)$/m)?.[1].trim();
      if (installDefault) installDefaults.push(installDefault);
      continue;
    }
    if (!block.startsWith('[Profile')) continue;
    const lines = block.split(/\r?\n/);
    const entry: ProfileEntry = { isRelative: true, isDefault: false };
    for (const line of lines) {
      const [k, v] = line.split('=');
      if (!k || v === undefined) continue;
      const key = k.trim();
      const val = v.trim();
      if (key === 'Path') entry.path = val;
      if (key === 'IsRelative') entry.isRelative = val === '1';
      if (key === 'Default' && val === '1') entry.isDefault = true;
    }
    if (entry.path) entries.push(entry);
  }

  const chosen =
    entries.find((e) => e.path !== undefined && installDefaults.includes(e.path)) ??
    entries.find((e) => e.isDefault) ??
    entries.find((e) => e.path?.includes('default-release')) ??
    entries[0];

  if (!chosen?.path) return null;
  const fullPath = chosen.isRelative ? path.join(ffRoot, chosen.path) : chosen.path;
  return fs.existsSync(fullPath) ? fullPath : null;
}

/**
 * Clones only cookie/session files from the user's Firefox profile into a local
 * working directory so Playwright doesn't collide with an already-open Firefox lock
 * and never modifies the user's real profile.
 */
export function cloneFirefoxSession(sourceProfileDir: string, targetDir: string): void {
  fs.mkdirSync(targetDir, { recursive: true });

  const filesToCopy = [
    'cookies.sqlite',
    'cookies.sqlite-wal',
    'cookies.sqlite-shm',
    'webappsstore.sqlite',
    'webappsstore.sqlite-wal',
    'webappsstore.sqlite-shm',
    'cert9.db',
    'key4.db',
    'pkcs11.txt',
    'prefs.js',
  ];

  for (const file of filesToCopy) {
    const src = path.join(sourceProfileDir, file);
    const dst = path.join(targetDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dst);
    }
  }
}
