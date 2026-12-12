import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

// The agent executable (scans, tunnel, uploads, deletions, the local listener) runs on its own Node,
// built from .nvmrc: it must carry the latest security release.
// https://nodejs.org/en/blog/vulnerability/december-2026-security-releases
const agentMinimums = new Map([[22, [24, 0]], [24, [24, 0]], [26, [15, 0]]]);
const agentRelease = { names: "22.24.0, 24.24.0 or 26.15.0", url: "https://nodejs.org/en/blog/vulnerability/december-2026-security-releases" };

// The tray (Electron) only shows its own windows and talks to the agent on 127.0.0.1. No Electron
// carries the December release yet (43.9.2 embeds 24.23.0), so it needs the November one.
// https://nodejs.org/en/blog/vulnerability/november-2026-security-releases
const electronMinimums = new Map([[22, [23, 5]], [24, [22, 3]], [26, [13, 1]]]);
const electronRelease = { names: "22.23.5, 24.22.3 or 26.13.1", url: "https://nodejs.org/en/blog/vulnerability/november-2026-security-releases" };

export function isPatchedNode(version, minimums = agentMinimums) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  const [major, minor, patch] = match ? match.slice(1).map(Number) : [];
  const minimum = minimums.get(major);
  return Boolean(minimum) && (minor > minimum[0] || (minor === minimum[0] && patch >= minimum[1]));
}

export function assertPatchedNode(version, label, { minimums = agentMinimums, release = agentRelease } = {}) {
  if (!isPatchedNode(version, minimums)) {
    throw new Error(`${label} uses Node ${version}. Packaging requires Node ${release.names} (or a later patch in those branches). See ${release.url}`);
  }
}

// The agent executable (Node SEA) that installed Companions run: scans, tunnel, uploads, deletions
// and the local listener all run on its Node, so it must always be patched.
export function agentNodeVersion(executable) {
  const result = spawnSync(executable, ["runtime"], { encoding: "utf8", windowsHide: true });
  if (result.error || result.status !== 0) {
    throw new Error(`Cannot run the agent executable ${executable}: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout.trim()).node;
}

if (process.argv[2] === "--agent") {
  const executable = process.argv[3];
  if (!executable) throw new Error("Usage: check-node-security.mjs --agent <videocat-agent executable>");
  const version = agentNodeVersion(executable);
  assertPatchedNode(`v${version}`, "The agent executable");
  console.log(`The agent executable runs Node ${version}, which contains the December 2026 fixes.`);
} else if (process.argv[2] === "--electron") {
  const require = createRequire(import.meta.url);
  const executable = require("electron");
  const result = spawnSync(executable, ["-p", "process.versions.node"], {
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`Cannot verify Electron's embedded Node runtime: ${result.error?.message ?? result.stderr.trim()}`);
  }
  const electronNode = result.stdout.trim();
  assertPatchedNode(electronNode, "Electron", { minimums: electronMinimums, release: electronRelease });
  console.log(`Electron's embedded Node ${electronNode} contains the November 2026 fixes.`);
} else if (process.argv[2] === "--host") {
  assertPatchedNode(process.versions.node, "SEA build runtime");
  console.log(`Node ${process.versions.node} contains the December 2026 fixes.`);
}
