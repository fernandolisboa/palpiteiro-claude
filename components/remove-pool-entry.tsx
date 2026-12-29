"use client";

import { X } from "lucide-react";
import { useState } from "react";

import { removeFriendPoolEntry } from "@/app/actions/friend-pools";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { useFormAction } from "@/lib/client/use-form-action";

/** O "×" de cada aposta do bolão, com confirmação: tirar não dá pra desfazer. */
export function RemovePoolEntry({
  poolId,
  entryId,
  bettorName,
  bet,
}: {
  poolId: string;
  entryId: string;
  bettorName: string;
  bet: string;
}) {
  const [open, setOpen] = useState(false);
  const { state, pending, formProps } = useFormAction(removeFriendPoolEntry, {
    onSuccess: () => setOpen(false),
  });
  // O erro de uma tentativa anterior não reaparece ao abrir de novo.
  const [seen, setSeen] = useState<typeof state>(null);
  return (
    <ConfirmDialog
      open={open}
      busy={pending}
      onOpenChange={(next) => {
        setSeen(state);
        setOpen(next);
      }}
      trigger={
        <Button
          type="button"
          size="icon-lg"
          variant="ghost"
          aria-label={`Tirar a aposta de ${bettorName}`}
          className="-my-1 -mr-2 shrink-0 text-muted-fg-2"
        >
          <X className="size-3.5" />
        </Button>
      }
      title={`Tirar a aposta de ${bettorName}?`}
      description={`${bet}. Sai do bolão e da conta do pote.`}
      error={state && state !== seen && !state.ok ? state.error : null}
      confirm={
        <form {...formProps}>
          <input type="hidden" name="poolId" value={poolId} />
          <input type="hidden" name="entryId" value={entryId} />
          <Button type="submit" variant="destructive" pending={pending}>
            {pending ? "Tirando…" : "Tirar aposta"}
          </Button>
        </form>
      }
    />
  );
}
