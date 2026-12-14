# Verification report

## Upstream audit

Reviewed Zotero Highlights Sync 1.1.1 at `e777442` and created the local branch `zotero-atomic` from its history. The upstream MIT license names Timur. Its TypeScript project used esbuild, ESLint, the Obsidian SDK and PDF.js. Both upstream `npm run lint` and `npm run build` passed. Upstream had no automated test command or test suite.

The upstream API client restricted the picker and normalization to books. Atomic note creation took the path of a generated annotations note to obtain the publication context. This fork keeps the TypeScript/esbuild setup, Zotero read API approach, marker replacement pattern, variable substitution and filename sanitization. The new importer obtains source, attachment and annotation records directly from Zotero. It no longer needs PDF.js because Zotero supplies the text and reader coordinates.

## Automated checks

| Check | Result |
| --- | --- |
| Clean `npm ci` | Passed on Node.js 24 |
| `npm run lint` | Passed |
| `npm test` | 24 passed |
| `npm run build` | TypeScript check and esbuild passed |
| `npm audit --omit=dev` | No advisories for the shipped runtime dependency at the time of verification |
| ZIP integrity | Archive opens successfully and contains the plugin manifest, bundle, stylesheet and licenses |

The tests use a mock Zotero HTTP transport and an in-memory implementation of the Obsidian vault adapter. They cover an article, book, chapter and further item types, multiple PDFs, YAML and Unicode, filenames and collisions, literal Markdown and template variables, Zotero links, selection filters, duplicate and damaged notes, rename and move, incomplete responses, deletion and recovery, interrupted import, source-note linking and the Bases YAML examples.

The full npm audit reports four moderate advisories in the development-only ESLint dependency chain. That chain is excluded from the compiled bundle and release ZIP.

## Desktop smoke test

Tested in isolated Obsidian vaults with Obsidian 1.8.9 and 1.15.1 and with the local Zotero 10.0.6 API. The final ZIP was extracted into the Obsidian 1.15.1 test vault. The plugin loaded, all six commands registered, and the connection check passed from inside Obsidian. A direct import created one atomic note and its optional source note. The atomic note had the expected annotation identity and Zotero link. After moving and renaming it and appending user text, current-note sync and repeated import preserved the text and produced no duplicate.

The smoke test exercised the plugin entry points programmatically in Obsidian. The interactive modal and reader navigation still have the manual checks below. Bases were checked against the current schema and parsed as YAML. The actual views should be opened on an Obsidian version with Bases. See the [Bases syntax](https://obsidian.md/help/bases/syntax).

## Manual integration check

Use an empty test vault and a disposable Zotero publication. The plugin itself only reads Zotero.

1. Extract the ZIP into the test vault’s `.obsidian/plugins/`. Enable Zotero Atomic and Zotero’s local API, then run **Test connection**.
2. In Zotero, add a journal article and two PDFs. Create two highlights in the first PDF, one sticky note in the second, and assign different colors and tags. Add one item to a collection.
3. In Obsidian, run **Import from collection**. Pick the collection, search by author or title, and preview the publication. Confirm that both PDFs appear and that the displayed create count changes when you deselect a PDF or set a tag filter. Import one annotation.
4. Verify the Markdown fields, including page label, DOI, authors, Zotero tags, and `status: inbox`. Run **Open source in Zotero** and confirm the exact annotation opens. Restart Obsidian and repeat the import. The existing note should appear as already imported.
5. Rename the note, move it outside the configured folder, add your own properties and edit **Notes**. Change the annotation comment in Zotero. Run **Sync current note** and verify that the Zotero block changes and that your text and properties remain.
6. Quit Zotero or disable its local API. Sync and confirm that the note is retained and stays at `source_deleted: false`. Restore the connection, remove the disposable Zotero annotation and sync. Check that the retained note has `source_deleted: true`. Restore the same annotation in Zotero, if possible, and verify that sync clears the flag.
7. In a disposable copy of the test note, remove a marker or edit the managed block. Run the integrity check and verify that sync reports a conflict. Follow the [conflict recovery instructions](../README.md#recover-a-conflict).
8. Enable source notes and sync. Rename the source note and sync again. Open the `source` property from the atomic note. Enable Bases, copy the examples to the vault, and verify the inbox, publication grouping, author/year filters and annotation-type or color views.

## Connected publications in 0.2.0

Integration tests cover imports from multiple PDFs, the connection date, changes to default filters, deduplication, Zotero outages and disconnection. A separate smoke test loaded the 0.2.0 bundle with a mock vault and timer. It confirmed that connecting a source saves its settings, starts the configured interval, creates a note on a scheduled run, and clears the timer after disconnecting the last source. The timed 0.2.0 smoke test used simulated Zotero data.

To test manually in a test vault, run **Connect Zotero sources**, choose a publication with a PDF, then create a text annotation in Zotero. Run **Sync connected sources now**. Confirm that the new note appears and older unimported annotations stay in Zotero. Set the interval to one minute, add a second annotation and wait for the next check with both apps open. Disconnect the publication, add one more annotation and confirm the automatic import stops for that publication.

## First import on connection in 0.3.0

Connect a publication that already has annotations, including one previously imported note. Check the create count in **Preview connection** and choose **Connect and import**. Check that the missing notes appear immediately and the existing file is reused. Add a Zotero annotation and edit a previously imported annotation. Run **Sync connected sources now** and check both changes. If Zotero goes offline after confirmation, restore the connection and sync again to complete the import.

The automated tests cover initial imports including annotations without creation timestamps, deduplication, later edits, new annotations, preservation of old connection cutoffs and resuming an interrupted backlog.
