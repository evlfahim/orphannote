/**
 * Test stub for the `obsidian` module.
 *
 * The real `obsidian` package ships only type declarations (no runtime entry),
 * so vitest aliases `obsidian` to this file. It provides the minimal runtime
 * surface the plugin code touches; tests may still override it per-file with
 * `vi.mock("obsidian", ...)`.
 */

export class TFile {
  constructor(
    public path: string,
    public basename: string,
    public extension: string,
  ) {}
}

export class Modal {
  constructor(public app: unknown) {}
}

export class Notice {
  constructor(public message: string) {}
}

export class Plugin {
  constructor(public app: unknown, public manifest: unknown) {}
  addCommand(): void {}
}

export class ButtonComponent {
  constructor(public containerEl: unknown) {}
  setClass(): this {
    return this;
  }
  setButtonText(): this {
    return this;
  }
  setDisabled(): this {
    return this;
  }
}

export class DropdownComponent {
  constructor(public containerEl: unknown) {}
  addOption(): this {
    return this;
  }
  getValue(): string {
    return "inline";
  }
}