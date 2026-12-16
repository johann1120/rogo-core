#!/usr/bin/env bash
# What this harness needs beyond `pnpm install` in this folder: the grok binary
# itself. xAI's platform package (`@xai-official/grok-linux-<arch>`, an optional
# dependency of the pinned one) ships it brotli-compressed as `bin/grok.br`;
# this unpacks it to `bin/grok` here — byte-identical to the x.ai download —
# and proves it starts. No network, no login, no state: `--version` with a
# throwaway GROK_HOME and the updater off.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

node --input-type=module -e '
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import path from "node:path";
const main = createRequire(path.resolve("package.json")).resolve("@xai-official/grok/package.json");
const arch = { arm64: "arm64", x64: "x64" }[process.arch];
const platform = { linux: "linux", darwin: "darwin" }[process.platform];
if (arch === undefined || platform === undefined) throw new Error(`grok: no package for ${process.platform}-${process.arch}`);
const pkg = createRequire(main).resolve(`@xai-official/grok-${platform}-${arch}/package.json`);
const packed = path.join(path.dirname(pkg), "bin", "grok.br");
mkdirSync("bin", { recursive: true });
writeFileSync("bin/grok", brotliDecompressSync(readFileSync(packed)));
chmodSync("bin/grok", 0o755);
'
GROK_HOME="$(mktemp -d)" GROK_DISABLE_AUTOUPDATER=1 bin/grok --no-auto-update --version >/dev/null
