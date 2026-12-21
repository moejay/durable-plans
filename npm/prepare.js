// Stage the canonical sources; never package the worker or its dependencies.
import { copyFileSync, chmodSync } from "node:fs";
for (const file of ["mcp-bridge.js", "crypto.js", "store.js", "LICENSE"]) copyFileSync(`../${file}`, file);
chmodSync("mcp-bridge.js", 0o755);
