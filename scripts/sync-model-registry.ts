/**
 * Dynamic Model Registry Sync CLI
 *
 *   npx tsx scripts/sync-model-registry.ts                # discover + reconcile + write .cache/model-registry/snapshot.v1.json
 *   npx tsx scripts/sync-model-registry.ts --dry-run      # discover + reconcile without writing cache
 *   npx tsx scripts/sync-model-registry.ts --json         # print sanitized JSON summary
 *   npx tsx scripts/sync-model-registry.ts --only openai,anthropic
 *   npx tsx scripts/sync-model-registry.ts --cache /path/to/snapshot.v1.json
 *
 * Works cleanly offline or with zero API keys: unconfigured providers report
 * `unconfigured` and the snapshot deterministically falls back to the curated baseline.
 * Never logs or persists API keys.
 */
import { ModelRegistryCache } from "../src/lib/model-registry/cache";
import { syncModelRegistry } from "../src/lib/model-registry/service";
import { REGISTRY_PROVIDER_VALUES, type RegistryProviderId } from "../src/lib/model-registry/schema";

function parseArgs(argv: string[]) {
  const has = (flag: string) => argv.includes(`--${flag}`);
  const value = (flag: string): string | undefined => {
    const exact = argv.indexOf(`--${flag}`);
    if (exact >= 0 && argv[exact + 1] && !argv[exact + 1].startsWith("--")) return argv[exact + 1];
    const inline = argv.find((a) => a.startsWith(`--${flag}=`));
    return inline ? inline.slice(flag.length + 3) : undefined;
  };
  const validProviders = new Set<string>(REGISTRY_PROVIDER_VALUES);
  const onlyRaw = value("only");
  const providers = onlyRaw
    ? onlyRaw
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s): s is RegistryProviderId => validProviders.has(s))
    : undefined;
  return {
    dryRun: has("dry-run"),
    json: has("json"),
    providers,
    cachePath: value("cache"),
  };
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const cache = args.cachePath ? new ModelRegistryCache(args.cachePath) : undefined;

  const outcome = await syncModelRegistry({
    cache,
    providers: args.providers,
    dryRun: args.dryRun,
  });

  const { snapshot, diff, changed, persisted, previousVersion } = outcome;
  const summary = {
    snapshotVersion: snapshot.snapshotVersion,
    previousVersion,
    changed,
    persisted,
    mode: snapshot.mode,
    fallbackUsed: snapshot.fallbackUsed,
    fallbackReason: snapshot.fallbackReason,
    syncedAt: snapshot.syncedAt,
    entryCount: snapshot.entries.length,
    discoveredCount: snapshot.entries.filter((e) => e.origin === "discovered").length,
    newlySyncedCount: snapshot.entries.filter((e) => e.provenance.newlySynced).length,
    diff,
    providers: snapshot.providers,
  };

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
    return 0;
  }

  console.log(
    `model-registry sync: ${snapshot.snapshotVersion} (mode=${snapshot.mode}, entries=${summary.entryCount}, discovered=${summary.discoveredCount}, fallback=${snapshot.fallbackUsed})`,
  );
  for (const [provider, status] of Object.entries(snapshot.providers).sort(([a], [b]) => a.localeCompare(b))) {
    const err = status.errorCode ? ` [${status.errorCode}]` : "";
    console.log(
      `  - ${provider.padEnd(11)} ${status.status.padEnd(13)} models=${status.modelCount} new=${status.newlyDiscovered}${err}`,
    );
  }
  if (diff.added.length > 0 || diff.removed.length > 0) {
    console.log(`  diff: +${diff.added.length} added, -${diff.removed.length} removed`);
  }
  if (args.dryRun) {
    console.log("  dry-run: cache not written");
  }
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("sync-model-registry failed:", err instanceof Error ? err.message : "unknown_error");
    process.exit(1);
  });
