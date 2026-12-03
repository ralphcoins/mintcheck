#!/usr/bin/env node
// Same version guard for the test suite, which is where an older Node would otherwise fail first.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(
    `MintCheck's tests need Node 22.18 or newer (they run TypeScript natively); this is ${process.versions.node}. ` +
      `Use \`nvm use\` (see .nvmrc) or \`fnm use 22.18.0\`.`,
  );
  process.exit(1);
}
const files = readdirSync("test")
  .filter((name) => name.endsWith(".test.ts"))
  .map((name) => `test/${name}`);
const child = spawn(process.execPath, ["--test", ...files], { stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));
