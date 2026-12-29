"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

/**
 * Confirmação de exclusão: nada se apaga com um toque só. O gatilho abre o diálogo e só o
 * botão vermelho de dentro (`confirm`, o conteúdo do form ou um botão) executa.
 */
export function ConfirmDialog({
  open,
  busy,
  onOpenChange,
  trigger,
  title,
  description,
  error,
  confirm,
}: {
  open: boolean;
  // Com a exclusão em andamento o diálogo não fecha: a resposta aparece nele.
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  title: string;
  description: string;
  error?: string | null;
  confirm: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      {/* `!`: o tailwind-merge não conhece max-w-form e deixaria o max-w-reading vencer. */}
      <DialogContent className="max-w-form!">
        <DialogHeader>
          <DialogTitle className="break-words">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-body-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" pending={busy}>
              Cancelar
            </Button>
          </DialogClose>
          {confirm}
        </div>
      </DialogContent>
    </Dialog>
  );
}
