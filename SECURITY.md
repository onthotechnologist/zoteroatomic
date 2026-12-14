# Data handling

Zotero Atomic reads the Zotero Local API at `http://localhost:23119/api/`. Its HTTP client sends GET requests and does not follow redirects. This plugin does not fetch the PDF, access Zotero’s database, or send analytics.

Writes use Obsidian’s vault and plugin settings APIs. The diagnostic console contains aggregate counts. The JSON export includes counts and predefined issue categories. The interactive sync and integrity reports can show vault paths to help the user resolve conflicts.

Imported Zotero excerpts and comments are rendered as literal Markdown text. The template renderer substitutes variables without executing code.
