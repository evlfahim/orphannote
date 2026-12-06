"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/main.ts
var main_exports = {};
__export(main_exports, {
  default: () => OrphanNotePlugin
});
module.exports = __toCommonJS(main_exports);
var import_obsidian3 = require("obsidian");
var import_core2 = require("@orphanote/core");

// src/vault.ts
var import_obsidian = require("obsidian");
var CODE_EXTENSIONS = /* @__PURE__ */ new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "sql",
  "json",
  "yaml",
  "yml",
  "toml",
  "css",
  "scss",
  "html",
  "vue",
  "svelte"
]);
var ObsidianVaultAdapter = class {
  constructor(vault, metadata) {
    this.vault = vault;
    this.metadata = metadata;
  }
  vault;
  metadata;
  async listFiles() {
    const out = [];
    for (const file of this.vault.getFiles()) {
      if (file.extension === "md" || CODE_EXTENSIONS.has(file.extension.toLowerCase())) {
        out.push(file.path);
      }
    }
    out.sort();
    return out;
  }
  async readFile(path) {
    const file = this.getTFile(path);
    if (!file) throw new Error(`OrphanNote: file not found: ${path}`);
    return this.vault.read(file);
  }
  async writeFile(path, content) {
    const file = this.getTFile(path);
    if (file) {
      await this.vault.modify(file, content);
      return;
    }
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
  async exists(path) {
    return this.getTFile(path) !== null;
  }
  async resolvePath(target) {
    const raw = target.split("#")[0] ?? target;
    if (raw === "") return null;
    const direct = this.vault.getAbstractFileByPath(raw);
    if (direct instanceof import_obsidian.TFile) return direct.path;
    const source = this.firstMarkdownPath();
    if (source !== null) {
      const dest = this.metadata.getFirstLinkpathDest(raw, source);
      if (dest) return dest.path;
    }
    const base = raw.slice(raw.lastIndexOf("/") + 1).toLowerCase();
    for (const file of this.vault.getMarkdownFiles()) {
      if (file.basename.toLowerCase() === base) return file.path;
    }
    return null;
  }
  /** Look up a TFile by vault path (null when missing or a folder). */
  getTFile(path) {
    const file = this.vault.getAbstractFileByPath(path);
    return file instanceof import_obsidian.TFile ? file : null;
  }
  /** Any markdown file path, used as the source path for link resolution. */
  firstMarkdownPath() {
    for (const file of this.vault.getMarkdownFiles()) return file.path;
    return null;
  }
};

// src/modal.ts
var import_obsidian2 = require("obsidian");
var import_core = require("@orphanote/core");
var STRATEGIES = ["inline", "section", "frontmatter"];
var CANDIDATES_PER_ORPHAN = 5;
var OrphanNoteModal = class extends import_obsidian2.Modal {
  adapter;
  config;
  journal;
  constructor(options) {
    super(options.app);
    this.adapter = options.adapter;
    this.config = options.config;
    this.journal = options.journal;
    this.modalEl.addClass("orphanote-modal");
  }
  async onOpen() {
    this.titleEl.setText("OrphanNote \u2014 find orphan notes");
    this.contentEl.setText("Indexing vault\u2026");
    let index;
    try {
      index = await (0, import_core.indexVault)(this.adapter, {
        rules: this.config.orphan,
        isIgnored: (0, import_core.makeIgnorePredicate)(this.config.ignore)
      });
    } catch (err) {
      this.contentEl.setText(`Indexing failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    this.render(index);
  }
  /* ---------------------------------------------------------------- */
  /* Rendering                                                         */
  /* ---------------------------------------------------------------- */
  render(index) {
    this.contentEl.empty();
    if (index.orphans.length === 0) {
      const p = this.contentEl.createEl("p");
      p.setText("No orphan notes found \u2014 every note has links in and out. \u{1F389}");
      return;
    }
    const summary = this.contentEl.createEl("p", { cls: "orphanote-summary" });
    summary.setText(
      `${index.orphans.length} orphan note${index.orphans.length === 1 ? "" : "s"} found. Link a candidate with one click; changes are undoable.`
    );
    for (const orphan of index.orphans) {
      this.renderOrphan(index, orphan);
    }
    this.renderUndoButton();
  }
  renderOrphan(index, orphan) {
    const section = this.contentEl.createEl("section", { cls: "orphanote-orphan" });
    const heading = section.createEl("h3");
    heading.setText(orphan.path);
    heading.createEl("span", {
      cls: "orphanote-kinds",
      text: orphan.kinds.map((k) => k.replace("-", " ")).join(", ")
    });
    const candidates = (0, import_core.suggest)(index, {
      sources: [orphan.path],
      minScore: this.config.minScore,
      limitPerSource: CANDIDATES_PER_ORPHAN
    });
    if (candidates.length === 0) {
      section.createEl("p", { cls: "orphanote-reason", text: "No candidates above the minimum score." });
      return;
    }
    const strategyRow = section.createEl("div", { cls: "orphanote-strategy-row" });
    strategyRow.appendText("Strategy: ");
    const select = new import_obsidian2.DropdownComponent(strategyRow);
    select.selectEl.addClass("orphanote-strategy");
    for (const strategy of STRATEGIES) {
      select.addOption(strategy, strategy);
    }
    const list = section.createEl("ul", { cls: "orphanote-candidates" });
    for (const candidate of candidates) {
      this.renderCandidate(list, candidate, select);
    }
  }
  renderCandidate(list, candidate, strategySelect) {
    const item = list.createEl("li", { cls: "orphanote-candidate" });
    const row = item.createEl("div", { cls: "orphanote-candidate-row" });
    const label = row.createEl("span", { cls: "orphanote-target" });
    label.setText(`[[${candidate.target}]]`);
    label.setAttr("title", "Open the suggested target");
    label.addEventListener("click", () => {
      void this.openNote(candidate.target);
    });
    const score = row.createEl("span", {
      cls: "orphanote-score",
      text: `${Math.round(candidate.score.total * 100)}%`
    });
    score.setAttr("title", Object.entries(candidate.score.components).map(([name, value]) => `${name}: ${value.toFixed(2)}`).join("\n"));
    const button = new import_obsidian2.ButtonComponent(row);
    button.setClass("orphanote-link-button").setButtonText("Link");
    button.buttonEl.addEventListener("click", () => {
      void this.applyCandidate(candidate, strategySelect.getValue(), button);
    });
    const reasons = item.createEl("div", { cls: "orphanote-reason" });
    reasons.setText(candidate.score.reasons.join(" \xB7 ") || "weak signal");
  }
  renderUndoButton() {
    if (this.journal.size === 0) return;
    const row = this.contentEl.createEl("div", { cls: "orphanote-undo-row" });
    const button = new import_obsidian2.ButtonComponent(row);
    button.setClass("orphanote-undo-button").setButtonText(`Undo last link (${this.journal.size} recorded)`);
    button.buttonEl.addEventListener("click", () => {
      void this.undoLast(button);
    });
  }
  /* ---------------------------------------------------------------- */
  /* Actions                                                           */
  /* ---------------------------------------------------------------- */
  /** Apply one candidate through the core applier and write via the adapter. */
  async applyCandidate(candidate, strategy, button) {
    button.setDisabled(true);
    try {
      const before = await this.adapter.readFile(candidate.source);
      const result = (0, import_core.applyLink)(candidate.source, before, candidate.target, {
        strategy,
        frontmatterField: this.config.frontmatterField
      });
      await this.adapter.writeFile(candidate.source, result.patched);
      this.journal.record(result.undo);
      new import_obsidian2.Notice(`OrphanNote: linked ${candidate.source} \u2192 ${candidate.target}`);
      button.setButtonText("Linked \u2713");
    } catch (err) {
      button.setDisabled(false);
      new import_obsidian2.Notice(`OrphanNote: apply failed \u2014 ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  /** Restore the last applied link through the shared undo journal. */
  async undoLast(button) {
    button.setDisabled(true);
    try {
      const restored = await this.journal.undo(this.adapter, 1);
      new import_obsidian2.Notice(`OrphanNote: restored ${restored.join(", ") || "(nothing)"}`);
      const index = await (0, import_core.indexVault)(this.adapter, {
        rules: this.config.orphan,
        isIgnored: (0, import_core.makeIgnorePredicate)(this.config.ignore)
      });
      this.render(index);
    } catch (err) {
      button.setDisabled(false);
      new import_obsidian2.Notice(`OrphanNote: undo failed \u2014 ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  /** Open a vault note in the active leaf. */
  async openNote(path) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof import_obsidian2.TFile) {
      const leaf = this.app.workspace.getLeaf(false);
      await leaf.openFile(file);
    }
  }
};

// src/main.ts
var OrphanNotePlugin = class extends import_obsidian3.Plugin {
  /** Shared undo journal so 'Undo last link' works across modal sessions. */
  journal = new import_core2.UndoJournal();
  async onload() {
    this.addCommand({
      id: "find-orphan-notes",
      name: "Find orphan notes",
      callback: () => {
        void this.openFinder();
      }
    });
    this.addCommand({
      id: "undo-last-link",
      name: "Undo last link",
      callback: () => {
        void this.undoLast();
      }
    });
  }
  onunload() {
    this.journal.clear();
  }
  /** Index the vault and open the orphan finder modal. */
  async openFinder() {
    const config = await this.loadConfig();
    const adapter = new ObsidianVaultAdapter(this.app.vault, this.app.metadataCache);
    new OrphanNoteModal({ app: this.app, adapter, config, journal: this.journal }).open();
  }
  /** Restore the most recent applied link through the shared journal. */
  async undoLast() {
    if (this.journal.size === 0) {
      new import_obsidian3.Notice("OrphanNote: nothing to undo.");
      return;
    }
    const adapter = new ObsidianVaultAdapter(this.app.vault, this.app.metadataCache);
    try {
      const restored = await this.journal.undo(adapter, 1);
      new import_obsidian3.Notice(`OrphanNote: restored ${restored.join(", ")}`);
    } catch (err) {
      new import_obsidian3.Notice(`OrphanNote: undo failed \u2014 ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  /**
   * Load `.orphanrc.json` from the vault root when present; fall back to the
   * core defaults on a missing or malformed config.
   */
  async loadConfig() {
    try {
      const file = this.app.vault.getAbstractFileByPath(".orphanrc.json");
      if (file instanceof import_obsidian3.TFile) {
        const raw = await this.app.vault.read(file);
        return (0, import_core2.loadConfig)(raw);
      }
    } catch {
    }
    return (0, import_core2.loadConfig)(null);
  }
};
