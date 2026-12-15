import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("все статические ID, используемые интерфейсом, существуют в HTML", async () => {
  const [html, script] = await Promise.all([
    readFile(path.join(root, "public", "index.html"), "utf8"),
    readFile(path.join(root, "public", "app.js"), "utf8")
  ]);
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
  const selectors = new Set([...script.matchAll(/\$\("#([a-zA-Z0-9_-]+)"\)/g)].map((match) => match[1]));
  const missing = [...selectors].filter((id) => !ids.has(id));
  assert.deepEqual(missing, []);
});

test("каждому пункту навигации соответствует экран", async () => {
  const html = await readFile(path.join(root, "public", "index.html"), "utf8");
  const views = [...html.matchAll(/data-view="([^"]+)"/g)].map((match) => match[1]);
  for (const view of views) assert.match(html, new RegExp(`id="view-${view}"`));
});
