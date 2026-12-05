// Sign-in details for store adapters. They are read only from the machine the
// fetcher runs on: a file named by NAME_FILE (a Docker or Unraid secret), or the
// NAME environment variable. They are never read from the sources file, never
// written anywhere, and scrubbed from everything the fetcher prints.
import { readFileSync, statSync } from 'node:fs';

export type Env = Record<string, string | undefined>;

export interface Secret {
  value: string;
  /** A warning to show, such as a file others can read. */
  warning?: string;
}

/** Reads one secret, or null when it is not set. */
export function readSecret(name: string, env: Env = process.env): Secret | null {
  const file = env[`${name}_FILE`];
  if (file) {
    const value = readFileSync(file, 'utf8').trim();
    if (!value) return null;
    let warning: string | undefined;
    // Windows has no group and world bits, so this is a POSIX-only check.
    if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) {
      warning = `${name}_FILE can be read by other users. Run: chmod 600 <that file>`;
    }
    return { value, warning };
  }
  const value = env[name]?.trim();
  return value ? { value } : null;
}

/** Replaces every known secret in text, also in its URL- and JSON-encoded forms. */
export class Redactor {
  private values: string[] = [];

  add(value: string) {
    // Very short values would blank out ordinary words.
    if (value.length < 4) return;
    for (const v of [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)]) {
      if (!this.values.includes(v)) this.values.push(v);
    }
    // Longest first, so a value that contains another is replaced whole.
    this.values.sort((a, b) => b.length - a.length);
  }

  scrub(text: string): string {
    let out = text;
    for (const v of this.values) out = out.split(v).join('***');
    return out;
  }
}
