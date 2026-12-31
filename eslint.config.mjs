import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  // Build output, Node build and test configuration, and the fake test server are not plugin code.
  globalIgnores(["node_modules", "main.js", "esbuild.config.mjs", "vitest.config.mjs", "tests/**/*.mjs", "tests/**/*.d.mts"]),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.mjs"],
        },
      },
    },
  },
  {
    // The directory scan also checks callbacks that return Obsidian's chainable settings.
    files: ["src/**/*.ts"],
    rules: { "@typescript-eslint/no-misused-promises": "error" },
  },
  {
    // Tests run under Node and talk to the fake server with fetch.
    files: ["tests/**/*.ts"],
    rules: { "no-restricted-globals": "off" },
  },
]);
