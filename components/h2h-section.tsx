import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { freguesiaLine } from "@/lib/view/match-tags";
import type { H2HView } from "@/lib/view/types";

type Props = {
  view: H2HView;
};

export function H2HSection({ view }: Props) {
  if (view.rows.length === 0) {
    return (
      <EmptyState
        className="py-6"
        title="Sem confrontos diretos recentes disponíveis."
      />
    );
  }
  return (
    <div className="flex flex-col">
      {/* Freguesia (ADR 0070): regra em código sobre os confrontos listados. */}
      {view.streak && (
        <p className="pb-2 text-body-sm font-medium tracking-tight text-foreground">
          {freguesiaLine(view.streak)}
        </p>
      )}
      {view.rows.map((r, i) => (
        <div
          key={i}
          className={cn(
            "flex items-center justify-between py-2",
            i !== view.rows.length - 1 && "border-b border-border-subtle",
          )}
        >
          <span className="font-mono text-meta tabular-nums text-muted-foreground">
            {r.date}
          </span>
          <div className="flex-1 px-3 text-body-sm tracking-tight">
            <span className="text-foreground">{r.h}</span>{" "}
            <span className="font-mono tabular-nums text-foreground">{r.s}</span>{" "}
            <span className="text-foreground">{r.a}</span>
          </div>
          <Badge
            variant="outline"
            className={
              r.tag === "over"
                ? "h-[18px] rounded-full border-border bg-secondary px-2 text-meta text-secondary-foreground"
                : "h-[18px] rounded-full border-border bg-transparent px-2 text-meta text-muted-foreground"
            }
          >
            {r.tag === "over" ? "3+ gols" : "< 3"}
          </Badge>
        </div>
      ))}
      <div className="flex items-center justify-between pt-3 text-meta text-muted-foreground">
        <span>
          {view.rows.length === 1 ? "último confronto" : `últimos ${view.rows.length} confrontos`}
        </span>
        <span className="font-mono tabular-nums">{view.summary}</span>
      </div>
    </div>
  );
}
