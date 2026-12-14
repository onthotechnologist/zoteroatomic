import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "yaml";

test("optional Bases examples are valid YAML with supported filters and table views", () => {
  const folder = new URL("../examples/bases/", import.meta.url);
  const files = readdirSync(folder).filter(file => file.endsWith(".base"));
  assert.equal(files.length, 4);
  for (const file of files) {
    const base = parse(readFileSync(new URL(file, folder), "utf8"));
    assert.ok(base.filters.and.includes('note.type == "annotation"'));
    assert.ok(base.filters.and.includes("note.zotero_library_id != null"));
    assert.ok(base.views.every(view => view.type === "table" && view.order.includes("file.name")));
    if (file === "By Source.base") {
      assert.equal(base.views[0].groupBy.property, "formula.publication");
      assert.ok(base.formulas.publication.includes("note.zotero_item_key"));
    } else if (file.startsWith("By ")) {
      assert.ok(base.views.every(view => view.groupBy?.property.startsWith("note.")));
    }
  }
});
