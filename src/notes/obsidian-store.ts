import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { FileSystemAdapter, TFile, TFolder, type Vault } from "obsidian";
import { folderPath, type Settings } from "../settings";
import type { NoteStore } from "./store";

export class ObsidianStore implements NoteStore<TFile> {
  private readonly paths: Set<string>;

  constructor(private readonly vault: Vault) {
    this.paths = new Set(vault.getAllLoadedFiles().map(file => this.pathKey(file.path)));
  }

  private pathKey(path: string): string {
    return path.normalize("NFC").toLowerCase();
  }

  list() { return this.vault.getMarkdownFiles(); }
  read(file: TFile) { return this.vault.cachedRead(file); }
  async process(file: TFile, callback: (content: string) => string) {
    await this.assertInsideVault(file.path);
    return this.vault.process(file, callback);
  }

  exists(path: string): boolean {
    return this.paths.has(this.pathKey(path)) || this.vault.getAbstractFileByPath(path) !== null;
  }

  async create(path: string, content: string): Promise<TFile> {
    await this.assertInsideVault(path);
    const slash = path.lastIndexOf("/");
    if (slash >= 0) await this.ensureFolders(path.slice(0, slash));
    const file = await this.vault.create(path, content);
    this.paths.add(this.pathKey(file.path));
    return file;
  }

  private async assertInsideVault(path: string): Promise<void> {
    const adapter = this.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) throw new Error("Zotero Atomic requires a desktop filesystem vault.");
    const base = adapter.getBasePath();
    const root = await realpath(base);
    let cursor = resolve(base, path);
    let target: string;
    while (true) {
      try {
        target = await realpath(cursor);
        break;
      } catch (error) {
        const parent = dirname(cursor);
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT"
          || cursor === base || cursor === parent) throw error;
        cursor = parent;
      }
    }
    const subpath = relative(root, target);
    if (subpath === ".." || subpath.startsWith(".." + sep) || isAbsolute(subpath)) {
      throw new Error("A destination resolves outside the vault.");
    }
  }

  private async ensureFolders(path: string): Promise<void> {
    let parent = "";
    for (const segment of folderPath(path).split("/")) {
      parent = parent ? parent + "/" + segment : segment;
      if (this.vault.getAbstractFileByPath(parent) instanceof TFolder) continue;
      try {
        await this.vault.createFolder(parent);
      } catch (error) {
        if (!(this.vault.getAbstractFileByPath(parent) instanceof TFolder)) throw error;
      }
    }
  }

  async templates(settings: Settings): Promise<{ atomic: string; source: string }> {
    const get = async (filename: string, inline: string) => {
      if (!filename.trim()) return inline;
      const name = filename.trim();
      if (!/^[^.\\/][^\\/]*\.md$/iu.test(name)) throw new Error("Use a Markdown filename inside the templates folder.");
      const folder = folderPath(settings.templateFolder);
      const file = this.vault.getAbstractFileByPath(folder ? folder + "/" + name : name);
      if (!(file instanceof TFile) || file.extension !== "md") throw new Error("Template file not found in the templates folder.");
      return this.vault.cachedRead(file);
    };
    return {
      atomic: await get(settings.atomicTemplateFile, settings.atomicTemplate),
      source: settings.sourceNotes ? await get(settings.sourceTemplateFile, settings.sourceTemplate) : settings.sourceTemplate
    };
  }
}
