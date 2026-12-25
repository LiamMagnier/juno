/**
 * Client-safe barrel for the normalized model registry.
 *
 * Intentionally excludes server-only Node I/O modules (`adapters.ts`, `cache.ts`,
 * `service.ts`, `reconciler.ts`) so browser bundles can import schemas, badges,
 * normalizers, redactors, and harness contracts without pulling in `node:fs` or `node:crypto`.
 */

export * from "./schema";
export * from "./redact";
export * from "./normalizer";
export * from "./badges";
export * from "./harness-contract";
