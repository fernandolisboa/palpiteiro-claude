"use client";

import { useId, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CalendarDays } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  ChipClearLink,
  clearableChipBodyClassName,
  clearableChipClassName,
  filterChipClassName,
} from "@/components/filter-chip";
import { cn } from "@/lib/utils";
import type { ListFilters } from "@/lib/view/match-search";
import { buildRangeHref } from "@/lib/view/range-href";
import type { LeagueFilter } from "@/lib/view/types";

type Props = {
  league: LeagueFilter;
  // Busca e filtros da lista (#643): preservados ao aplicar ou limpar as datas.
  filters?: ListFilters;
  // Intervalo atual quando `preset=custom` ("2026-10-18"); preenche os campos.
  from?: string;
  to?: string;
  // Chip selecionado (preset custom ativo) e o texto dele: o intervalo ("18/10 –
  // 25/10") quando ativo, senão "Escolher datas".
  active: boolean;
  label: string;
  // Folha que sobe do rodapé no celular; popover ancorado no chip no desktop.
  surface: "sheet" | "popover";
};

const INPUT =
  "h-9 w-full rounded-md border border-input bg-transparent px-3 text-body-sm tabular-nums text-foreground outline-none [color-scheme:light] dark:[color-scheme:dark] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

function RangeForm({
  league,
  filters,
  from,
  to,
  active,
  onGo,
}: Pick<Props, "league" | "filters" | "from" | "to" | "active"> & {
  onGo: (href: string) => void;
}) {
  const [nextFrom, setNextFrom] = useState(from ?? "");
  const [nextTo, setNextTo] = useState(to ?? "");
  // As duas datas e em ordem; fora disso o parse da página cairia no padrão.
  const ready = nextFrom !== "" && nextTo !== "" && nextFrom <= nextTo;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        onGo(buildRangeHref({ league, filters }, { preset: "custom", from: nextFrom, to: nextTo }));
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1.5 text-body-sm text-muted-foreground">
          De
          <input
            type="date"
            aria-label="De"
            value={nextFrom}
            max={nextTo || undefined}
            onChange={(e) => setNextFrom(e.currentTarget.value)}
            className={INPUT}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-body-sm text-muted-foreground">
          Até
          <input
            type="date"
            aria-label="Até"
            value={nextTo}
            min={nextFrom || undefined}
            onChange={(e) => setNextTo(e.currentTarget.value)}
            className={INPUT}
          />
        </label>
      </div>
      <div className="flex justify-end gap-2">
        {/* "Limpar" só com um intervalo aplicado: sem ele, já se está nos próximos jogos. */}
        {active && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onGo(buildRangeHref({ league, filters }, { preset: "upcoming" }))}
          >
            Limpar
          </Button>
        )}
        <Button type="submit" size="sm" disabled={!ready}>
          Aplicar
        </Button>
      </div>
    </form>
  );
}

/**
 * Chip "Escolher datas" da lista de jogos (#577): abre os campos De e Até numa folha
 * (celular) ou num popover (desktop). "Aplicar" navega para o intervalo
 * (`preset=custom`, os mesmos parâmetros de URL de antes); "Limpar" (só com o
 * intervalo ativo) volta para os próximos jogos. Com o intervalo ativo, o chip mostra as datas,
 * fica selecionado (é o único lugar onde o período aparece) e ganha um × dentro dele.
 */
export function DateRangeSheet({
  league,
  filters,
  from,
  to,
  active,
  label,
  surface,
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // O seletor fecha na hora e o chip mostra que a lista está vindo.
  const [pending, startTransition] = useTransition();
  const go = (href: string) => {
    setOpen(false);
    startTransition(() => router.push(href));
  };
  // Nome acessível do popover (role=dialog): o título "Escolher datas".
  const titleId = useId();
  const trigger = (
    <button
      type="button"
      aria-current={active ? "true" : undefined}
      aria-busy={pending || undefined}
      className={
        active
          ? clearableChipBodyClassName("gap-1.5 tabular-nums")
          : filterChipClassName(false, "gap-1.5 tabular-nums")
      }
    >
      <CalendarDays aria-hidden="true" className="size-3.5" />
      {label}
    </button>
  );
  // Com intervalo aplicado, o × fica dentro do pill, ao lado das datas (como no chip de
  // time); o miolo segue abrindo De/Até.
  const chip = (wrappedTrigger: ReactNode) =>
    active ? (
      <span className={clearableChipClassName(pending ? "opacity-70" : undefined)}>
        {wrappedTrigger}
        <ChipClearLink
          href={buildRangeHref({ league, filters }, { preset: "upcoming" })}
          label="Limpar datas"
        />
      </span>
    ) : (
      <span className={cn("inline-flex shrink-0", pending && "opacity-70")}>{wrappedTrigger}</span>
    );
  const form = (
    <RangeForm
      league={league}
      filters={filters}
      from={from}
      to={to}
      active={active}
      onGo={go}
    />
  );

  if (surface === "popover") {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>{chip(<PopoverTrigger asChild>{trigger}</PopoverTrigger>)}</PopoverAnchor>
        <PopoverContent align="end" aria-labelledby={titleId} className="w-80 p-4">
          <p id={titleId} className="pb-3 text-label font-medium tracking-tight">
            Escolher datas
          </p>
          {form}
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      {chip(<SheetTrigger asChild>{trigger}</SheetTrigger>)}
      <SheetContent side="bottom" className="gap-0 rounded-t-xl pb-[max(1rem,env(safe-area-inset-bottom))]">
        <SheetHeader className="pb-2">
          <SheetTitle className="text-label">Escolher datas</SheetTitle>
          <SheetDescription className="text-body-sm">
            Mostra os jogos entre as duas datas, inclusive os que já passaram.
          </SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-2">{form}</div>
      </SheetContent>
    </Sheet>
  );
}
