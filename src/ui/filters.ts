import { Setting } from "obsidian";
import { ANNOTATION_TYPES, listValue, type Filters } from "../settings";

export function filterSettings(container: HTMLElement, filters: Filters, onChange: () => void): void {
  const panel = container.createDiv();
  const refresh = () => { panel.hidden = filters.mode !== "selective"; };
  new Setting(container).setName("Import mode").addDropdown(dropdown => dropdown
    .addOption("all", "Import all").addOption("selective", "Selective import")
    .setValue(filters.mode).onChange(value => {
      filters.mode = value === "selective" ? "selective" : "all";
      refresh();
      onChange();
    }));
  container.appendChild(panel);
  const fields = [
    { key: "colors", label: "Colors", placeholder: "#a28ae5, #ffd400" },
    { key: "tags", label: "Zotero tags", placeholder: "atomic, method" },
    { key: "types", label: "Annotation types", placeholder: ANNOTATION_TYPES.join(", ") }
  ] as const;
  for (const { key, label, placeholder } of fields) {
    new Setting(panel).setName(label)
      .addText(text => text.setPlaceholder(placeholder).setValue(filters[key].join(", ")).onChange(value => {
        filters[key] = listValue(value);
        onChange();
      }));
  }
  new Setting(panel).setName("Require a Zotero comment").addToggle(toggle => toggle
    .setValue(filters.commented).onChange(value => {
      filters.commented = value;
      onChange();
    }));
  refresh();
}
