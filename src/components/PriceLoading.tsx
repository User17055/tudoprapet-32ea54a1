import { cn } from "@/lib/utils";

/** Reserva o lugar do preço até o valor definitivo chegar. */
export const PriceLoading = ({ className }: { className?: string }) => (
  <span
    role="status"
    aria-label="Carregando preço"
    className={cn("inline-block h-[1em] w-24 animate-pulse rounded bg-muted align-middle", className)}
  />
);
