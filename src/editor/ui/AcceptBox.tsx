"use client";
/** "This is intended, because …": the reason that is recorded when check findings are accepted. */
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";

export function AcceptBox({ count = 1, onAccept, onCancel }: { count?: number; onAccept: (reason: string) => Promise<void>; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await onAccept(reason.trim());
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1.5">
      <Textarea
        autoFocus
        rows={2}
        value={reason}
        maxLength={2000}
        aria-label="Why this is intended"
        placeholder={count > 1 ? "Why are these intended?" : "Why is this intended?"}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onCancel();
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && reason.trim().length > 2) void go();
        }}
      />
      <p className="text-2xs text-subtle">Approvers see the reason. It stays accepted in later versions and variants until the wiring it is about changes.</p>
      <div className="flex gap-1.5">
        <Button size="xs" variant="primary" disabled={busy || reason.trim().length < 3} onClick={go}>
          <ShieldCheck /> Accept{count > 1 ? ` ${count}` : ""}
        </Button>
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
