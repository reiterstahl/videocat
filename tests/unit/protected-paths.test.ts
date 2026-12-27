import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ??= "postgresql://videocat:videocat@localhost:5432/videocat";
process.env.JWT_SECRET ??= "test-jwt-secret-that-is-long-enough";
process.env.AGENT_TOKEN ??= "test-agent-token-that-is-long-enough";
process.env.ADMIN_USER ??= "admin";
process.env.ADMIN_PASSWORD ??= "test-password-12345";
process.env.PROTECTED_FOLDER_PIN ??= "5678";
process.env.PROTECTED_FOLDER_PATTERNS = "Private,Protected";
process.env.WEB_ORIGIN ??= "http://localhost:5173";

const { isProtectedPath, mentionsProtected, visibleNames } = await import("../../apps/server/src/lib/protected-paths.ts");
const { removesProtectedPattern } = await import("../../apps/server/src/lib/protected-settings.ts");
const { upgradePath } = await import("../../apps/server/src/lib/companion-control-tunnel.ts");

test("a path is protected by any of its folders, with either slash and any case", () => {
  assert.equal(isProtectedPath("Fotos/PRIVATE 2020/a.mp4"), true);
  assert.equal(isProtectedPath("Fotos\\my protected\\a.mp4"), true);
  assert.equal(isProtectedPath("Fotos/2020/a.mp4"), false);
});

test("a protected folder is noticed inside messages, lists and JSON details", () => {
  assert.equal(mentionsProtected("Familia/x, Private/y"), true);
  assert.equal(mentionsProtected({ destination: "Private\\z" }), true);
  assert.equal(mentionsProtected(null, undefined, "Familia/x", { bytes: 3 }), false);
});

test("a name shows only when it is known and never inside a protected folder", () => {
  const places = [
    { filename: "a.mp4", path: "Familia/a.mp4" },
    { filename: "b.mp4", path: "Private/b.mp4" },
    { filename: "c.mp4", path: "Familia/c.mp4" },
    { filename: "c.mp4", path: "Private/c.mp4" }
  ];
  assert.deepEqual([...visibleNames(["a.mp4", "b.mp4", "c.mp4", "desconocido.mp4"], places)], ["a.mp4"]);
});

test("only taking a pattern away uncovers folders", () => {
  assert.equal(removesProtectedPattern(["Private", "Protected"], ["protected", "PRIVATE", "Otro"]), false);
  assert.equal(removesProtectedPattern(["Private", "Protected"], ["Private"]), true);
  assert.equal(removesProtectedPattern(["Private"], []), true);
  assert.equal(removesProtectedPattern([], []), false);
});

test("the path of an upgrade request is read without parsing it as a URL", () => {
  assert.equal(upgradePath("/api/agent/tunnel?x=1"), "/api/agent/tunnel");
  assert.equal(upgradePath("//[/"), "//[/");
  assert.equal(upgradePath(undefined), "/");
});
