/**
 * In-memory VaultAdapter for the OrphanNote web UI.
 *
 * The web build is fully offline: it runs the core against an in-memory copy
 * of a vault (the demo vault by default). The adapter mirrors the CLI's
 * resolution rules (exact path, basename without extension, title, alias).
 */

import { parseNote, type VaultAdapter } from "@orphanote/core";

const MD_RE = /\.mdx?$/i;

/** A VaultAdapter backed by a plain path -> contents map. */
export class MemoryVaultAdapter implements VaultAdapter {
  private files: Map<string, string>;
  private names: Map<string, string> | null = null; // lowercased name -> path

  constructor(initial: Readonly<Record<string, string>>) {
    this.files = new Map(Object.entries(initial));
  }

  async listFiles(): Promise<string[]> {
    return [...this.files.keys()].sort();
  }

  async readFile(path: string): Promise<string> {
    const content = this.files.get(path);
    if (content === undefined) throw new Error(`file not found: ${path}`);
    return content;
  }

  async writeFile(path: string, content: string): Promise<void> {
    this.files.set(path, content);
    this.names = null; // contents changed: rebuild the name index
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  /** Build the name -> path lookup from all markdown files (cached). */
  private async nameIndex(): Promise<Map<string, string>> {
    if (this.names) return this.names;
    const notes = new Map<string, string>();
    const paths = await this.listFiles();
    for (const p of paths) {
      if (!MD_RE.test(p)) continue;
      const note = parseNote(p, await this.readFile(p));
      const lower = (name: string): void => {
        const key = name.trim().toLowerCase();
        if (key !== "" && !notes.has(key)) notes.set(key, p);
      };
      lower(p);
      lower(p.slice(0, p.length - 3));
      lower(note.title);
      for (const alias of note.aliases) lower(alias);
    }
    this.names = notes;
    return notes;
  }

  async resolvePath(target: string): Promise<string | null> {
    const notes = await this.nameIndex();
    const raw = target.split("#")[0] ?? target;
    if (this.files.has(raw)) return raw;
    const base = raw.slice(raw.lastIndexOf("/") + 1);
    const noExt = base.replace(MD_RE, "");
    return notes.get(raw.toLowerCase()) ?? notes.get(noExt.toLowerCase()) ?? null;
  }
}