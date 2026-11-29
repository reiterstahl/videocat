import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { changelog } from "../../apps/web/src/changelog.ts";
import { changelogMarkdown } from "../../apps/web/src/changelog-markdown.ts";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("CHANGELOG.md and CHANGELOG.es.md are the in-app list, written by npm run changelog", () => {
  assert.equal(read("CHANGELOG.md"), changelogMarkdown("en"), "Run npm run changelog");
  assert.equal(read("CHANGELOG.es.md"), changelogMarkdown("es"), "Run npm run changelog");
});

test("the changelog goes newest first, once per release, in both languages", () => {
  const seen = new Set<string>();
  for (const [index, entry] of changelog.entries()) {
    assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/);
    if (index > 0) assert.ok(entry.date <= changelog[index - 1].date, `${entry.product} ${entry.version} is out of order`);
    const key = `${entry.product} ${entry.version}`;
    assert.ok(!seen.has(key), `${key} twice`);
    seen.add(key);
    assert.ok(entry.items.length > 0, key);
    for (const item of entry.items) assert.ok(item.es.trim() && item.en.trim(), key);
  }
});

test("the stack and the app being released have their entry", () => {
  const stack = read("apps/web/Dockerfile").match(/ARG VITE_VIDEOCAT_VERSION=(\S+)/)?.[1];
  const app = read("apps/android/app/build.gradle.kts").match(/versionName = "([^"]+)"/)?.[1];
  assert.ok(changelog.some((entry) => entry.product === "stack" && entry.version === stack), `No changelog entry for stack ${stack}`);
  assert.ok(changelog.some((entry) => entry.product === "android" && entry.version === app), `No changelog entry for app ${app}`);
});
