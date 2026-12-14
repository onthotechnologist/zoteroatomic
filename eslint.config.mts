import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig(
  globalIgnores([
    "node_modules",
    "dist",
    "esbuild.config.mjs",
    "version-bump.mjs",
    "versions.json",
    "main.js",
    "package.json",
    "package-lock.json",
    "tsconfig.json"
  ]),
  {
    languageOptions: {
      globals: {
        ...globals.browser
      },
      parserOptions: {
        projectService: {
          allowDefaultProject: [
            "eslint.config.mts",
            "manifest.json"
          ]
        },
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: [
          ".json"
        ]
      }
    }
  },
  ...obsidianmd.configs.recommended,
  {
    files: ["src/settings-tab.ts"],
    rules: {
      // The declarative Settings API starts in Obsidian 1.13.
      "obsidianmd/settings-tab/prefer-setting-definitions": "off",
      "@typescript-eslint/no-deprecated": "off"
    }
  },
  {
    files: ["src/main.ts", "src/settings-tab.ts"],
    rules: {
      // The native labels quote Zotero's interface and use the plugin's proper name.
      "obsidianmd/ui/sentence-case": "off"
    }
  }
);

