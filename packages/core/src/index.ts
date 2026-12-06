/**
 * @orphanote/core — pure, framework-free library.
 *
 * No Obsidian, DOM, or Node-specific dependencies: everything here must run
 * in the CLI, the web UI, and the Obsidian plugin alike.
 */

export const VERSION = "0.1.0";

export * from "./types.js";
export * from "./config.js";
export * from "./parse.js";
export * from "./indexer.js";
export * from "./cache.js";
export * from "./suggest.js";
export * from "./apply.js";

