import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { containsSecretLeak } from "./redact";
import { registrySnapshotSchema, type RegistrySnapshot } from "./schema";

/**
 * Two-tier local cache for reconciled `RegistrySnapshot`s:
 *   - L1: in-process memory cache (zero I/O on hot paths)
 *   - L2: atomic local JSON cache file (`.cache/model-registry/snapshot.v1.json`)
 *
 * Security & reliability invariants:
 *   - Atomic write via sibling temp file + rename so concurrent readers never observe partial JSON.
 *   - Strict Zod schema validation on read; corrupted or incompatible versions return `null`
 *     with a clean fallback reason instead of throwing.
 *   - Hard secret-leak assertion before writing to disk: refuses to persist any payload
 *     containing credential patterns.
 */

export const DEFAULT_CACHE_RELATIVE_PATH = ".cache/model-registry/snapshot.v1.json";

export interface CacheReadResult {
  snapshot: RegistrySnapshot | null;
  source: "memory" | "disk" | "none";
  errorReason: string | null;
}

export class ModelRegistryCache {
  private memory: RegistrySnapshot | null = null;
  private readonly filePath: string;

  constructor(cachePath?: string) {
    this.filePath = resolve(cachePath ?? process.env.MODEL_REGISTRY_CACHE_PATH ?? DEFAULT_CACHE_RELATIVE_PATH);
  }

  get path(): string {
    return this.filePath;
  }

  /** Fast synchronous L1 lookup (never performs disk or network I/O). */
  peekMemory(): RegistrySnapshot | null {
    return this.memory;
  }

  /** Clear L1 memory cache (useful for tests or forced disk reload). */
  clearMemory(): void {
    this.memory = null;
  }

  /** Read L1 memory, falling back to L2 disk JSON with strict schema validation. */
  async read(): Promise<CacheReadResult> {
    if (this.memory) {
      return { snapshot: this.memory, source: "memory", errorReason: null };
    }
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") {
        return { snapshot: null, source: "none", errorReason: null };
      }
      return { snapshot: null, source: "none", errorReason: "cache_read_error" };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { snapshot: null, source: "none", errorReason: "cache_corrupt_json" };
    }

    const validated = registrySnapshotSchema.safeParse(parsed);
    if (!validated.success) {
      return { snapshot: null, source: "none", errorReason: "cache_schema_mismatch" };
    }

    this.memory = validated.data;
    return { snapshot: validated.data, source: "disk", errorReason: null };
  }

  /** Validate, scrub-check, and atomically write snapshot to L1 + L2 disk cache. */
  async write(snapshot: RegistrySnapshot): Promise<void> {
    const validated = registrySnapshotSchema.parse(snapshot);
    const serialized = `${JSON.stringify(validated, null, 2)}\n`;
    if (containsSecretLeak(serialized)) {
      throw new Error("Refusing to persist model registry cache: secret pattern detected in snapshot payload.");
    }

    this.memory = validated;
    const dir = dirname(this.filePath);
    await mkdir(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
      await rename(tmpPath, this.filePath);
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  /** Remove disk cache file and clear memory cache. */
  async clear(): Promise<void> {
    this.memory = null;
    await rm(this.filePath, { force: true }).catch(() => {});
  }
}

let defaultCacheInstance: ModelRegistryCache | null = null;

export function getDefaultRegistryCache(): ModelRegistryCache {
  defaultCacheInstance ??= new ModelRegistryCache();
  return defaultCacheInstance;
}
