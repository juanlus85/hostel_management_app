import React from "react";

export function RevenueRoomScopeSelect({
  excludeSharedRoom42,
  onChange,
}: {
  excludeSharedRoom42: boolean;
  onChange: (exclude: boolean) => void;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm sm:max-w-sm">
      Habitación 42 · compartida de 3 camas
      <select
        aria-label="Incluir o excluir la habitación compartida 42"
        className="h-10 w-full min-w-0 rounded-md border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600"
        value={excludeSharedRoom42 ? "exclude" : "include"}
        onChange={event => onChange(event.target.value === "exclude")}
      >
        <option value="include">Con compartida · todas las habitaciones</option>
        <option value="exclude">Sin compartida · excluir habitación 42</option>
      </select>
    </label>
  );
}
