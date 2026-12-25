"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Download, RefreshCw, ShieldAlert, ShieldCheck } from "@/components/ui/icons";
import type { AuditChainVerification, ChainedAuditEntry } from "@/lib/sandbox/runtime/audit-chain";
import { fetchSandboxAudit, sandboxAuditExportUrl } from "./agents-transport";
import { cn } from "@/lib/utils";

export function SandboxAuditDrawer({
  agentId,
  agentName,
  open,
  onOpenChange,
}: {
  agentId: string;
  agentName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [entries, setEntries] = React.useState<ChainedAuditEntry[]>([]);
  const [verification, setVerification] = React.useState<AuditChainVerification | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchSandboxAudit(agentId, { limit: 500 });
    setLoading(false);
    if (res.kind === "ok") {
      setEntries(res.value.entries);
      setVerification(res.value.chainVerification);
    } else if (res.kind === "failed") {
      setError(res.message);
    }
  }, [agentId]);

  React.useEffect(() => {
    if (open) void load();
  }, [open, load]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span>{agentName}’s immutable audit log</span>
            {verification ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-micro font-normal",
                  verification.valid
                    ? "border-success-ink/30 bg-success-ink/10 text-success-ink"
                    : "border-destructive/30 bg-destructive/10 text-destructive-ink",
                )}
              >
                {verification.valid ? (
                  <ShieldCheck className="size-3" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="size-3" aria-hidden="true" />
                )}
                {verification.valid ? `Hash-chain verified (${verification.checkedCount})` : "Chain integrity mismatch"}
              </span>
            ) : null}
          </DialogTitle>
          <DialogDescription>
            Tamper-evident record of sandbox lifecycle, egress decisions, quota events, and kill-switch activations. Zero plaintext secrets are stored.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-96 min-h-40 overflow-y-auto rounded-control border border-border/60 bg-background/60">
          {loading ? (
            <p role="status" className="p-4 text-ui text-muted-foreground">
              Verifying audit chain…
            </p>
          ) : error ? (
            <p role="alert" className="p-4 text-ui text-destructive-ink">
              {error}
            </p>
          ) : entries.length === 0 ? (
            <p className="p-4 text-ui text-muted-foreground">No sandbox audit events recorded yet.</p>
          ) : (
            <table className="w-full border-collapse text-left font-mono text-micro">
              <thead className="sticky top-0 border-b border-border/60 bg-card text-muted-foreground">
                <tr>
                  <th className="px-2.5 py-1.5">#</th>
                  <th className="px-2.5 py-1.5">Time (UTC)</th>
                  <th className="px-2.5 py-1.5">Event</th>
                  <th className="px-2.5 py-1.5">Actor</th>
                  <th className="px-2.5 py-1.5">Hash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {[...entries].reverse().map((row) => (
                  <tr key={row.id} className="hover:bg-accent/40">
                    <td className="px-2.5 py-1.5 tabular-nums text-muted-foreground">{row.seq}</td>
                    <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums text-muted-foreground">
                      {row.createdAt.replace("T", " ").slice(0, 19)}
                    </td>
                    <td className="px-2.5 py-1.5 font-medium text-foreground">{row.kind}</td>
                    <td className="px-2.5 py-1.5 text-muted-foreground">{row.actor}</td>
                    <td className="px-2.5 py-1.5 text-muted-foreground" title={row.entryHash}>
                      {row.entryHash.slice(0, 10)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <DialogFooter className="flex-wrap items-center justify-between gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => void load()}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            Refresh
          </Button>
          <div className="flex items-center gap-2">
            <Button asChild size="sm" variant="outline">
              <a href={sandboxAuditExportUrl(agentId, "json")} download>
                <Download className="size-3.5" aria-hidden="true" />
                Export JSON
              </a>
            </Button>
            <Button asChild size="sm" variant="outline">
              <a href={sandboxAuditExportUrl(agentId, "csv")} download>
                <Download className="size-3.5" aria-hidden="true" />
                Export CSV
              </a>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
