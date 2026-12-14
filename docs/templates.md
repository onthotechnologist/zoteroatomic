# Zotero Atomic templates

Set a template in **Settings → Zotero Atomic → Templates** or provide a Markdown filename in the configured templates folder. The default folder is `Research/Templates/`. A file takes precedence over the corresponding inline template. You can preview either template using a sample record in Settings.

Templates describe the Markdown body. The plugin adds typed YAML Properties itself. The default atomic body is:

```markdown
{{annotation.managed_block}}

## Notes

## Connections
```

Include the managed block token exactly once, on a standalone line. Insert your own Markdown around it. The optional source-note template defaults to `## Notes`. Zotero Atomic adds bibliographic Properties including a `zotero_fields` list for additional Zotero fields and creator roles.

| Scope | Variables |
| --- | --- |
| `source` | `title`, `authors`, `author`, `year`, `date`, `type`, `publication`, `publisher`, `volume`, `issue`, `doi`, `isbn`, `citekey`, `key`, `url` |
| `source.fields` | Zotero API strings available on this publication, using their API spelling such as `source.fields.pages`, `source.fields.ISSN` or `source.fields.language` |
| `annotation` | `key`, `type`, `text`, `comment`, `color`, `tags`, `page`, `created`, `modified`, `url`, `managed_block` |
| `attachment` | `key`, `title`, `filename` |
| `library` | `id` |
| `note` | `title` |
| `sync` | `imported_at`, `last_synced_at`, `source_deleted` |

Write a variable as `{{source.title}}`. `source.author` is the first author and `source.authors` and `annotation.tags` render as comma-separated text. The source template has publication, library, note and sync variables. Annotation and attachment variables are available in atomic templates. Standard fields with no value render as empty text. An unknown variable or an unavailable `source.fields` key produces a template error. The preview has sample values, including `source.fields.pages`.

Body substitutions escape Markdown and HTML metacharacters and flatten embedded line breaks. The managed block preserves the excerpt’s paragraph breaks in a literal quote. Syntax is value substitution only. Use the generated Zotero URL Properties or the Obsidian command for clickable source navigation. Reserve the managed block for content that should follow Zotero. Any additional interpolated text in the body is a snapshot from creation time.

For custom filenames use variables such as `{{source.author}} {{source.year}} p {{annotation.page}}`. The name is sanitized and limited to 160 UTF-8 bytes before a collision suffix. Avoid multiline templates for filenames.
