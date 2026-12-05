#!/usr/bin/env node
/**
 * @orphanote/cli — entry point.
 *
 * Commands (scan, suggest, apply, undo, watch) are wired up in later steps;
 * this stub keeps the package buildable and runnable from step 1.
 */

import { VERSION } from "@orphanote/core";

const args = process.argv.slice(2);

if (args.includes("--version") || args.includes("-v")) {
  console.log(`orphanote ${VERSION}`);
} else {
  console.log("orphanote — local-first orphan note finder");
  console.log("Usage: orphanote <command> [options]");
  console.log("Commands: scan, suggest, apply, undo, watch (wired up in later steps)");
}