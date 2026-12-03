#!/usr/bin/env node
// Plain JavaScript entry point: the Node version is checked before any TypeScript is loaded,
// so an unsupported Node gets a readable message instead of ERR_UNKNOWN_FILE_EXTENSION.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(
    `MintCheck needs Node 22.18 or newer (it runs TypeScript natively); this is ${process.versions.node}. ` +
      `Use \`nvm use\` (see .nvmrc) or \`fnm use 22.18.0\`.`,
  );
  process.exit(1);
}
const { main } = await import("../src/cli.ts");
const { explainError } = await import("../src/analyze.ts");
main(process.argv.slice(2)).catch((error) => {
  console.error(explainError(error));
  process.exitCode = 1;
});
