# Zotero Atomic

Zotero Atomic turns each selected Zotero PDF annotation into a standalone Obsidian note. Each note includes publication metadata, the highlight, the Zotero comment and a link that opens the original annotation. You can rename, move and edit the notes after import.

## Install

1. Download the [Zotero Atomic 0.3.0 installation ZIP](zotero-atomic-0.3.0.zip?raw=1) and extract its `zotero-atomic` folder into your vault’s `.obsidian/plugins/`. Check that `.obsidian/plugins/zotero-atomic/manifest.json` exists alongside `main.js` and `styles.css`.
2. Reload desktop Obsidian. In **Settings → Community plugins**, enable **Zotero Atomic**. If the vault uses a custom configuration folder, use its `plugins` subfolder.
3. In Zotero desktop, open **Settings → Advanced** and enable **Allow other applications on this computer to communicate with Zotero**. Keep Zotero running. In Obsidian, run **Zotero Atomic: Test connection**.

The plugin uses the Zotero Local API on the same computer. The supported minimum is Obsidian 1.8.9 desktop. Bases examples require an Obsidian release with the core Bases plugin.

## Import and sync

- Run **Import annotations** to browse the whole library, or **Import from collection** to browse a selected collection. The library picker includes local Zotero group libraries.
- Search by title, author or year. Select one or more publications and open **Preview annotations**. All PDFs start selected. Uncheck any PDFs or individual annotations you want to omit.
- **Import all** offers all supported text annotations selected by default. **Selective import** applies the color, tag, type and comment filters to the preview. Within a field, comma-separated values are alternatives. Across fields, all specified conditions must match. Enter Zotero tag names as shown in Zotero and colors as hex values, for example `#a28ae5` for purple.
- The preview shows the number selected and how many new notes it will create. Existing notes are labeled and can be selected explicitly. The **Sync existing notes** and **Sync current note** commands work independently of import filters.
- Use **Open source in Zotero** on an atomic note to open its PDF annotation. On a source note, the command selects the publication.
- The default destination is `Research/Atomic Notes/`. Set a different vault-relative path in Settings, or enter `/` to use the vault root. Optional source notes go to `Research/Sources/` and are disabled initially. Startup and background synchronization are opt-in.

## Automatically import from connected publications

1. Run **Zotero Atomic: Connect Zotero sources** and select one or more publications. You can search by author, title or year, or narrow the list by Zotero collection.
2. Click **Preview connection**. Zotero Atomic shows how many notes the default import filters will create and how many already exist. Click **Connect and import** to import the existing annotations. The plugin then checks all PDFs in the connected publications, including any added later, every 15 minutes while Obsidian is open. Change the interval in **Settings → Zotero Atomic → Synchronization**.
3. Use **Sync connected sources now** to check immediately. In Settings, **Connected Zotero sources** lists the publications and lets you disconnect them. Existing notes stay in your vault when you disconnect.

New connections include annotations already present in Zotero, with the current default import filters applied. Later checks catch up if the initial import was interrupted, add annotations and update already imported notes by their IDs. Connections saved by version 0.2.0 keep their original start date. To include their older annotations, disconnect and reconnect the publication using the preview. Enable **Background synchronization** to also refresh existing notes outside the connected list.

If Zotero is closed, the next successful check catches up. Keep Zotero’s Local API enabled. Enable **Sync at startup** to catch up as soon as the vault opens.

## What sync preserves

Zotero owns the source metadata, annotation metadata, sync fields and marked highlight/comment block. You own the note title, filename, location, status, Obsidian tags, additional properties and Markdown outside the block. The default `Notes` and `Connections` headings are available for this work.

The plugin indexes annotation identity across the vault. If Zotero changes the comment or title later, the note keeps its filename and location. A sync that finds no changes leaves the file and its timestamp alone. When the plugin confirms a source deletion, it sets `source_deleted: true` and retains the note and its last imported text. Restoring the annotation clears that flag.

Source notes carry the same publication identity after a move or rename. Obsidian updates the wikilink if automatic link updates are enabled. Zotero Atomic also reconciles that link on the next sync with source notes enabled.

### Recover a conflict

Open **Settings → Zotero Atomic → Check note integrity** to identify the files. A sync report also shows affected paths.

- **Missing markers or edited managed block.** Keep a copy of the complete note. Move any text you want to keep from the previous block under **Notes**. In the original note, replace the damaged block with an empty pair of standalone lines, `<!-- zotero-atomic:begin -->` and `<!-- zotero-atomic:end -->`, keeping only one of each. Remove the `zotero_block_hash` property, keep the Zotero identity properties, then run **Sync current note**. The plugin restores the imported block and checksum from Zotero. If the source has been deleted, leave the archived text under **Notes**.
- **Duplicate identities.** Pick the file that should keep syncing. To keep the other file as a standalone copy, first save its original contents, then remove its Zotero identity fields and the two managed-block markers. Keep its text. For a copied source note, change its `type` to an ordinary user type and remove `zotero_library_id`. Run the integrity check again.
- **Invalid YAML or unreadable files.** Correct the frontmatter or restore access to the affected path. New note creation pauses when vault indexing cannot establish whether a copy exists.

## Bases and templates

Copy the optional `.base` files from [examples/bases](examples/bases/) into your vault and open them with Bases enabled. In **All Annotations**, use the native **Filter** control with `authors`, `year` or `source_title`. See the [template reference](docs/templates.md) for all variables and examples.

## Known limitations

- Desktop only. The import supports text-bearing Zotero PDF highlights, underlines, sticky notes and text annotations. Image and ink extraction, EPUBs, and webpage snapshots are outside this release.
- The Zotero API can provide metadata and text annotations while the PDF file is unavailable locally. Import still works. Download the file in Zotero before opening the annotation.
- Collection browsing shows publications directly in the chosen collection. Select nested collections separately. Publication results are paginated.
- Signed-in personal libraries use the account ID. An unsigned-in personal library is addressed by Zotero’s local `users/0` alias. Use a single unsigned-in Zotero profile with a given vault. Signing in can change the namespace used for future imports.
- The plugin reads a citation key supplied by Zotero or a `Citation Key:` entry in Extra. Better BibTeX is optional. No keys are generated.
- Zotero Highlights Sync notes and settings are left in place. The two plugins have distinct IDs. There is no automatic conversion of legacy notes.
- A custom template applies to new notes. Zotero Atomic refreshes the managed block in existing notes and preserves their surrounding Markdown. In YAML, use ordinary block-style Obsidian properties for managed fields.

## Development

Use Node.js 24 and npm. Run `npm ci`, `npm run lint`, `npm test` and `npm run build`. The build emits `main.js`. See the [verification report and manual test procedure](docs/testing.md).

This local fork is based on [Zotero Highlights Sync](https://github.com/jesterspot1-svg/zotero-highlights-sync) by Timur. MIT license. [Original copyright and license](LICENSE).
