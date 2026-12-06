/**
 * Node filesystem VaultAdapter for OrphanNote.
 *
 * Lists markdown/code files under a directory (skipping dotfolders and
 * node_modules), reads/writes through node:fs, and resolves link targets by
 * basename, title, and alias using the same rules as the core indexer.
 */

import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseNote, VaultError, type VaultAdapter } from "@orphanote/core";

const MD_RE = /\.mdx?$/i;
const SKIP_DIRS = new Set(["node_modules", ".git", ".obsidian", ".trash", "dist", "build"]);

/** Recursively list candidate files (markdown + code), vault-relative paths. */
export async function listVaultFiles(root: string, ignore: (rel: string) => boolean = () => false): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join("/");
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || ignore(rel + "/")) continue;
        await walk(abs);
      } else if (entry.isFile()) {
        if (ignore(rel)) continue;
        out.push(rel);
      }
    }
  }
  try {
    await walk(root);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) {
      throw new VaultError(
        `vault directory not found: ${root} — check the --vault path and try again`,
        root,
      );
    }
    throw err;
  }
  out.sort();
  return out;
}

/**
 * A VaultAdapter over a local directory. `resolvePath` matches targets by
 * exact path, basename (without extension), note title, or alias — the same
 * resolution order the core indexer uses.
 */
export class FsVaultAdapter implements VaultAdapter {
  private notes: Map<string, string> | null = null; // lowercased name -> path
  private paths: Set<string> | null = null;

  constructor(
    readonly root: string,
    private readonly ignore: (rel: string) => boolean = () => false,
  ) {}

  private abs(rel: string): string {
    return path.join(this.root, rel);
  }

  async listFiles(): Promise<string[]> {
    return listVaultFiles(this.root, this.ignore);
  }

  async readFile(rel: string): Promise<string> {
    return readFile(this.abs(rel), "utf8");
  }

  async writeFile(rel: string, content: string): Promise<void> {
    await writeFile(this.abs(rel), content, "utf8");
  }

  async exists(rel: string): Promise<boolean> {
    try {
      const s = await stat(this.abs(rel));
      return s.isFile();
    } catch {
      return false;
    }
  }

  /** Build the name -> path lookup from all markdown files (cached). */
  private async nameIndex(): Promise<Map<string, string>> {
    if (this.notes) return this.notes;
    const notes = new Map<string, string>();
    const paths = await this.listFiles();
    this.paths = new Set(paths.map((p) => p.toLowerCase()));
    for (const p of paths) {
      if (!MD_RE.test(p)) continue;
      const content = await this.readFile(p);
      const note = parseNote(p, content);
      const lower = (name: string): void => {
        const key = name.trim().toLowerCase();
        if (key !== "" && !notes.has(key)) notes.set(key, p);
      };
      lower(p);
      lower(p.slice(0, p.length - path.extname(p).length));
      lower(note.title);
      for (const alias of note.aliases) lower(alias);
    }
    this.notes = notes;
    return notes;
  }

  async resolvePath(target: string): Promise<string | null> {
    const notes = await this.nameIndex();
    const raw = target.split("#")[0] ?? target;
    const direct = raw.toLowerCase();
    if (this.paths?.has(direct)) return raw;
    const base = direct.slice(direct.lastIndexOf("/") + 1);
    const noExt = base.replace(MD_RE, "");
    return notes.get(direct) ?? notes.get(noExt) ?? null;
  }
}