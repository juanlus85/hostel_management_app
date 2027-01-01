import React from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

type Props = {
  id: string;
  checked: boolean;
  hasAttachment?: boolean;
  onCheckedChange: (checked: boolean) => void;
};

export function MissingInvoiceDocumentOption({
  id,
  checked,
  hasAttachment = false,
  onCheckedChange,
}: Props) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex min-w-0 items-center space-x-2">
        <Checkbox
          id={id}
          checked={checked}
          disabled={hasAttachment}
          onCheckedChange={(value) => onCheckedChange(value === true)}
          aria-describedby={`${id}-description`}
        />
        <Label htmlFor={id} className="min-w-0 cursor-pointer text-sm font-normal">
          Gasto Sin Factura Disponible
        </Label>
      </div>
      <p id={`${id}-description`} className="text-xs text-muted-foreground">
        {hasAttachment
          ? "Elimina el adjunto si quieres generar un PDF del gasto sin factura."
          : "Se guardará un PDF con los datos del gasto. No sustituye la factura del proveedor."}
      </p>
    </div>
  );
}
