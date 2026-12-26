import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

const PROJECT_ROOT = join(import.meta.dirname, "..");

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

describe("Paseo cross-platform client bundle boundaries", () => {
  it("contains zero DOM, HTML, Node.js, or server-only imports in index.client.tsx, client/, and shared/", async () => {
    const clientFiles = [
      join(PROJECT_ROOT, "index.client.tsx"),
      ...(await collectFiles(join(PROJECT_ROOT, "client"))),
      ...(await collectFiles(join(PROJECT_ROOT, "shared"))),
    ];

    const forbiddenPatterns: Array<{ regex: RegExp; reason: string }> = [
      { regex: /from\s+["']node:/, reason: "Node.js built-in import in client/shared bundle" },
      { regex: /from\s+["'](fs|path|os|crypto|child_process)["']/, reason: "Bare Node.js module import" },
      { regex: /from\s+["']@getpaseo\/plugin\/server/, reason: "Server SDK import in client/shared bundle" },
      { regex: /from\s+["']@getpaseo\/plugin\/client\/host/, reason: "Private host import" },
      { regex: /from\s+["'](jsonc-parser|ajv|yaml|saxes|@decimalturn\/toml-patch|lucide-react-native)/, reason: "Disallowed external runtime dependency in client bundle" },
      { regex: /\b(window|document|localStorage|sessionStorage)\./, reason: "DOM global usage breaks React Native iOS/Android" },
      { regex: /<(div|span|button|input|select|textarea|form|p|h1|h2|h3)\b/, reason: "HTML element tag breaks React Native" },
      { regex: /\bclassName=/, reason: "Web className attribute in React Native" },
      { regex: /\bonClick=/, reason: "Web onClick handler instead of React Native onPress" },
    ];

    for (const file of clientFiles) {
      const content = await readFile(file, "utf8");
      for (const rule of forbiddenPatterns) {
        assert.equal(
          rule.regex.test(content),
          false,
          `${rule.reason} found in ${file}`,
        );
      }
    }
  });
});
