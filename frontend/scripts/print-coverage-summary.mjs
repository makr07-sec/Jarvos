import { readFileSync } from "node:fs";

const summaryPath = new URL("../coverage/coverage-summary.json", import.meta.url);
const { total } = JSON.parse(readFileSync(summaryPath, "utf-8"));

const row = (label, metric) =>
  `| ${label} | ${total[metric].pct}% | ${total[metric].covered}/${total[metric].total} |`;

console.log("### Vitest coverage summary");
console.log("| Metric | Coverage | Covered/Total |");
console.log("| --- | --- | --- |");
console.log(row("Statements", "statements"));
console.log(row("Branches", "branches"));
console.log(row("Functions", "functions"));
console.log(row("Lines", "lines"));
