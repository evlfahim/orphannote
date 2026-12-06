/**
 * Obsidian VaultAdapter for OrphanNote.
 *
 * Implements the core `VaultAdapter` interface over Obsidian's `Vault`/`TFile`
 * API: listing markdown/code files, reading/writing through `Vault.read` and
 * `Vault.modify`, and resolving link targets via `MetadataCache`'s shortest-path
 * matching (with a basename fallback). Pure of any DOM usage; the `obsidian`
 * module is only used for its types.
 */

import { TFile, type MetadataCache, type Vault } from "obsidian";
import type { VaultAdapter } from "@orphanote/core";

/** File extensions treated as code files by the candidate engine. */
const CODE_EXTENSIONS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rb", "go", "rs", "java",
  "c", "h", "cpp", "hpp", "cs", "php", "sh", "sql", "json", "yaml", "yml",
  "toml", "css", "scss", "html", "vue", "svelte",
]);

/**
 * A VaultAdapter over Obsidian's vault. `listFiles` walks `Vault.getFiles()`
 * and keeps markdown plus known code extensions; `resolvePath` uses the
 * metadata cache's shortest-path link resolution, falling back to a basename
 * match over markdown files.
 */
export class ObsidianVaultAdapter implements VaultAdapter {
  constructor(
    private readonly vault: Vault,
    private readonly metadata: MetadataCache,
  ) {}

  async listFiles(): Promise<string[]> {
    const out: string[] = [];
    for (const file of this.vault.getFiles()) {
      if (file.extension === "md" || CODE_EXTENSIONS.has(file.extension.toLowerCase())) {
        out.push(file.path);
      }
    }
    out.sort();
    return out;
  }

  async readFile(path: string): Promise<string> {
    const file = this.getTFile(path);
    if (!file) throw new Error(`OrphanNote: file not found: ${path}`);
    return this.vault.read(file);
  }

  async writeFile(path: string, content: string): Promise<void> {
    const file = this.getTFile(path);
    if (file) {
      await this.vault.modify(file, content);
      return;
    }
    // Create missing parents and the file itself.
    const parts = path.split("/");
    let dir = "";
    for (const part of parts.slice(0, -1)) {
      dir = dir === "" ? part : `${dir}/${part}`;
      if (!this.vault.getAbstractFileByPath(dir)) {
        await this.vault.createFolder(dir);
      }
    }
    await this.vault.create(path, content);
  }

  async exists(path: string): Promise<boolean> {
    return this.getTFile(path) !== null;
  }

  async resolvePath(target: string): Promise<string | null> {
    const raw = target.split("#")[0] ?? target;
    if (raw === "") return null;

    // Exact path first.
    const direct = this.vault.getAbstractFileByPath(raw);
    if (direct instanceof TFile) return direct.path;

    // Obsidian's own shortest-path resolution (handles aliases, folders,
    // case-insensitivity). Source path only affects relative resolution, so
    // any markdown file works as the source.
    const source = this.firstMarkdownPath();
    if (source !== null) {
      const dest = this.metadata.getFirstLinkpathDest(raw, source);
      if (dest) return dest.path;
    }

    // Basename fallback over markdown files.
    const base = raw.slice(raw.lastIndexOf("/") + 1).toLowerCase();
    for (const file of this.vault.getMarkdownFiles()) {
      if (file.basename.toLowerCase() === base) return file.path;
    }
    return null;
  }

  /** Look up a TFile by vault path (null when missing or a folder). */
  private getTFile(path: string): TFile | null {
    const file = this.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? file : null;
  }

  /** Any markdown file path, used as the source path for link resolution. */
  private firstMarkdownPath(): string | null {
    for (const file of this.vault.getMarkdownFiles()) return file.path;
    return null;
  }
}