// node dist/api/openapi/guide-cli.js <guide.md> [--check]
// Writes the current error table of the description into a markdown guide between its two markers. With --check it only says whether the guide is up to date (exit 1 if not).
import { readFileSync, writeFileSync } from "node:fs";
import { fillErrorTable } from "./llms.js";

const [file, flag] = process.argv.slice(2);
if (!file || (flag !== undefined && flag !== "--check")) { console.error("usage: guide-cli <guide.md> [--check]"); process.exit(2); }
const before = readFileSync(file, "utf8");
const after = fillErrorTable(before);
if (flag === "--check") { console.log(before === after ? "the error table is up to date" : "the error table is out of date"); process.exit(before === after ? 0 : 1); }
if (before !== after) writeFileSync(file, after);
console.log(before === after ? "no change" : "error table written");
