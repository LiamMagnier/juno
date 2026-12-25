/**
 * Reproducible Production Agent Harness Evaluation CLI.
 *
 *   npx tsx scripts/eval-harness.ts          # human-readable table
 *   npx tsx scripts/eval-harness.ts --json   # machine-readable JSON report
 */

import { runHarnessResilienceSuite } from "../src/lib/eval/harness-resilience";

async function main() {
  const jsonMode = process.argv.includes("--json");
  const report = await runHarnessResilienceSuite();

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.allPassed ? 0 : 1);
  }

  console.log(`\nAlevr Production Agent Harness Resilience Eval (${report.suite})\n`);
  for (const scenario of report.scenarios) {
    const status = scenario.passed ? "PASS" : "FAIL";
    console.log(`  ${status.padEnd(5)} ${scenario.id.padEnd(46)} ${String(scenario.durationMs).padStart(4)}ms  ${scenario.title}`);
    for (const assertion of scenario.assertions) {
      const mark = assertion.passed ? "✓" : "✗";
      console.log(`        ${mark} ${assertion.name} (${assertion.detail})`);
    }
  }
  console.log(`\n  Summary: ${report.passed}/${report.total} scenarios passed (${report.failed} failed).\n`);
  process.exit(report.allPassed ? 0 : 1);
}

main().catch((err) => {
  console.error("Harness eval crashed:", err);
  process.exit(1);
});
