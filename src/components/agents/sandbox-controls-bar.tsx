"use client";

import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Camera,
  Globe,
  History,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  WifiOff,
  Zap,
} from "@/components/ui/icons";
import type {
  SandboxEgressPolicy,
  SandboxSnapshotRecord,
  SandboxTelemetry,
} from "@/lib/sandbox/runtime/types";
import {
  announceAgentsChanged,
  computerAction,
  createSandboxSnapshot,
  deleteSandboxSnapshot,
  fetchSandboxSnapshots,
  restoreSandboxSnapshot,
  triggerKillSwitch,
  updateSandboxEgressPolicy,
} from "./agents-transport";
import { cn } from "@/lib/utils";

export function SandboxControlsBar({
  agentId,
  agentName,
  telemetry,
  egressPolicy,
  onChanged,
  onOpenAudit,
  className,
}: {
  agentId: string;
  agentName: string;
  telemetry: SandboxTelemetry | null;
  egressPolicy: SandboxEgressPolicy | null;
  onChanged: () => void;
  onOpenAudit: () => void;
  className?: string;
}) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [confirmKill, setConfirmKill] = React.useState(false);
  const [confirmDestroy, setConfirmDestroy] = React.useState(false);
  const [snapshotsOpen, setSnapshotsOpen] = React.useState(false);
  const [snapshots, setSnapshots] = React.useState<SandboxSnapshotRecord[]>([]);
  const [snapshotLabel, setSnapshotLabel] = React.useState("");
  const [egressOpen, setEgressOpen] = React.useState(false);
  const [domainsText, setDomainsText] = React.useState("");
  const [egressMode, setEgressMode] = React.useState<SandboxEgressPolicy["mode"]>("allowlist");

  const status = telemetry?.status ?? "asleep";
  const isPaused = status === "paused" || status === "resting";
  const isAwake = status === "awake";
  const cutOff = telemetry?.egressCutOff === true || egressPolicy?.cutOff === true;

  const loadSnapshots = React.useCallback(async () => {
    const res = await fetchSandboxSnapshots(agentId);
    if (res.kind === "ok") setSnapshots(res.value);
  }, [agentId]);

  const openSnapshots = () => {
    setSnapshotsOpen(true);
    void loadSnapshots();
  };

  const openEgress = () => {
    setEgressMode(egressPolicy?.mode ?? "allowlist");
    setDomainsText((egressPolicy?.allowedDomains ?? []).join("\n"));
    setEgressOpen(true);
  };

  const runAction = async (kind: "pause" | "resume" | "destroy") => {
    setBusy(kind);
    const res = await computerAction(agentId, kind);
    setBusy(null);
    if (res.kind === "ok") {
      toast.success(
        kind === "pause"
          ? `${agentName}’s sandbox paused.`
          : kind === "resume"
            ? `${agentName}’s sandbox resumed.`
            : `${agentName}’s sandbox destroyed.`,
      );
      announceAgentsChanged();
      onChanged();
    } else if (res.kind === "failed") {
      toast.error(res.message);
    }
  };

  const fireKillSwitch = async () => {
    setBusy("kill");
    const res = await triggerKillSwitch(agentId, { reason: "User triggered kill-switch in Orbit UI" });
    setBusy(null);
    setConfirmKill(false);
    if (res.kind === "ok") {
      toast.success(`Kill-switch engaged: ${agentName}’s sandbox stopped and egress severed.`);
      announceAgentsChanged();
      onChanged();
    } else if (res.kind === "failed") {
      toast.error(res.message);
    }
  };

  const toggleEgressCutOff = async () => {
    setBusy("egress");
    const nextCutOff = !cutOff;
    const res = await updateSandboxEgressPolicy(agentId, { cutOff: nextCutOff });
    setBusy(null);
    if (res.kind === "ok") {
      toast.success(nextCutOff ? "Outbound network cut off immediately." : "Outbound network restored to policy.");
      onChanged();
    } else if (res.kind === "failed") {
      toast.error(res.message);
    }
  };

  const saveEgressPolicy = async () => {
    setBusy("egress-save");
    const allowedDomains = domainsText
      .split(/[\n,]+/)
      .map((d) => d.trim())
      .filter(Boolean);
    const res = await updateSandboxEgressPolicy(agentId, {
      mode: egressMode,
      allowedDomains,
      cutOff: false,
    });
    setBusy(null);
    if (res.kind === "ok") {
      toast.success("Sandbox egress allowlist updated.");
      setEgressOpen(false);
      onChanged();
    } else if (res.kind === "failed") {
      toast.error(res.message);
    }
  };

  const takeSnapshot = async () => {
    setBusy("snapshot");
    const res = await createSandboxSnapshot(agentId, snapshotLabel.trim() || undefined);
    setBusy(null);
    if (res.kind === "ok") {
      setSnapshotLabel("");
      toast.success(`Snapshot "${res.value.label}" captured.`);
      void loadSnapshots();
    } else if (res.kind === "failed") {
      toast.error(res.message);
    }
  };

  const restore = async (snap: SandboxSnapshotRecord) => {
    setBusy(`restore:${snap.id}`);
    const res = await restoreSandboxSnapshot(agentId, snap.id);
    setBusy(null);
    if (res.kind === "ok") {
      toast.success(`Restored snapshot "${snap.label}".`);
      onChanged();
    } else if (res.kind === "failed") {
      toast.error(res.message);
    }
  };

  const removeSnapshot = async (snap: SandboxSnapshotRecord) => {
    setBusy(`del:${snap.id}`);
    const res = await deleteSandboxSnapshot(agentId, snap.id);
    setBusy(null);
    if (res.kind === "ok") {
      setSnapshots((prev) => prev.filter((item) => item.id !== snap.id));
    } else if (res.kind === "failed") {
      toast.error(res.message);
    }
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {isAwake ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={busy === "pause"}
          disabled={busy !== null}
          onClick={() => void runAction("pause")}
        >
          <Pause className="size-3.5" aria-hidden="true" />
          <span>Pause</span>
        </Button>
      ) : isPaused ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={busy === "resume"}
          disabled={busy !== null}
          onClick={() => void runAction("resume")}
        >
          <Play className="size-3.5" aria-hidden="true" />
          <span>Resume</span>
        </Button>
      ) : null}

      <Button type="button" size="sm" variant="outline" onClick={openSnapshots}>
        <Camera className="size-3.5" aria-hidden="true" />
        <span className="hidden sm:inline">Snapshots</span>
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="sm" variant="outline" disabled={busy === "egress"}>
            {cutOff ? <WifiOff className="size-3.5 text-destructive-ink" aria-hidden="true" /> : <Globe className="size-3.5" aria-hidden="true" />}
            <span className="hidden sm:inline">{cutOff ? "Network Cut" : "Egress"}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuLabel>Network Egress</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => void toggleEgressCutOff()}>
            {cutOff ? <ShieldCheck className="size-4" aria-hidden="true" /> : <WifiOff className="size-4 text-destructive-ink" aria-hidden="true" />}
            {cutOff ? "Lift network cutout" : "Cut network immediately"}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={openEgress}>
            <Globe className="size-4" aria-hidden="true" />
            Configure allowlist…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive-ink focus:text-destructive-ink" onSelect={() => setConfirmDestroy(true)}>
            <Trash2 className="size-4" aria-hidden="true" />
            Destroy sandbox…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Button type="button" size="sm" variant="outline" onClick={onOpenAudit}>
        <History className="size-3.5" aria-hidden="true" />
        <span className="hidden sm:inline">Audit</span>
      </Button>

      <Button
        type="button"
        size="sm"
        variant="destructive"
        loading={busy === "kill"}
        disabled={busy !== null}
        onClick={() => setConfirmKill(true)}
        aria-label={`Kill-switch ${agentName}’s sandbox`}
      >
        <Zap className="size-3.5" aria-hidden="true" />
        <span>Kill-switch</span>
      </Button>

      <ConfirmDialog
        open={confirmKill}
        onOpenChange={setConfirmKill}
        title={`Engage kill-switch for ${agentName}?`}
        description="Immediately freezes and stops the sandbox container, cuts all outbound network egress, cancels any active task run, and records a tamper-evident audit entry."
        confirmLabel="Engage kill-switch"
        busy={busy === "kill"}
        onConfirm={() => void fireKillSwitch()}
      />

      <ConfirmDialog
        open={confirmDestroy}
        onOpenChange={setConfirmDestroy}
        title={`Destroy ${agentName}’s sandbox?`}
        description="Permanently destroys the container, mounted workspace volume, and saved sessions. Snapshots can still be inspected in audit."
        confirmLabel="Destroy sandbox"
        busy={busy === "destroy"}
        onConfirm={() => {
          setConfirmDestroy(false);
          void runAction("destroy");
        }}
      />

      <Dialog open={snapshotsOpen} onOpenChange={setSnapshotsOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sandbox snapshots</DialogTitle>
            <DialogDescription>Capture a verified checkpoint of {agentName}’s workspace or restore an earlier state.</DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Input
              value={snapshotLabel}
              onChange={(e) => setSnapshotLabel(e.target.value)}
              placeholder="Checkpoint label (optional)"
              aria-label="Snapshot label"
            />
            <Button type="button" size="sm" loading={busy === "snapshot"} onClick={() => void takeSnapshot()}>
              Capture
            </Button>
          </div>
          <div className="max-h-72 overflow-y-auto">
            {snapshots.length === 0 ? (
              <p className="py-4 text-ui text-muted-foreground">No snapshots captured yet.</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {snapshots.map((snap) => (
                  <li key={snap.id} className="flex items-center gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-ui font-medium text-foreground">{snap.label}</p>
                      <p className="font-mono text-micro text-muted-foreground">
                        {snap.fileCount} files · {Math.max(1, Math.round(snap.sizeBytes / 1024))} KB · {snap.sha256.slice(0, 10)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      loading={busy === `restore:${snap.id}`}
                      onClick={() => void restore(snap)}
                    >
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                      Restore
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete snapshot ${snap.label}`}
                      onClick={() => void removeSnapshot(snap)}
                    >
                      <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={egressOpen} onOpenChange={setEgressOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="size-4" aria-hidden="true" />
              Egress allowlist policy
            </DialogTitle>
            <DialogDescription>
              Private networks, loopback, and cloud metadata endpoints are always blocked. Choose default-deny allowlist domains below.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              {(["none", "allowlist", "public_filtered"] as const).map((m) => (
                <Button
                  key={m}
                  type="button"
                  size="sm"
                  variant={egressMode === m ? "default" : "outline"}
                  onClick={() => setEgressMode(m)}
                >
                  {m === "none" ? "No network" : m === "allowlist" ? "Allowlist only" : "Filtered public"}
                </Button>
              ))}
            </div>
            {egressMode === "allowlist" ? (
              <textarea
                value={domainsText}
                onChange={(e) => setDomainsText(e.target.value)}
                rows={5}
                className="w-full rounded-field border border-border bg-background px-3 py-2 font-mono text-caption text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                placeholder="registry.npmjs.org&#10;pypi.org&#10;.github.com"
                aria-label="Allowed egress domains"
              />
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setEgressOpen(false)}>
              Cancel
            </Button>
            <Button type="button" loading={busy === "egress-save"} onClick={() => void saveEgressPolicy()}>
              Save policy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
