import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MissingInvoiceDocumentOption } from "../client/src/components/MissingInvoiceDocumentOption";

const render = (checked = false, hasAttachment = false) => renderToStaticMarkup(createElement(MissingInvoiceDocumentOption, {
  id: "missing-invoice-test", checked, hasAttachment, onCheckedChange: () => undefined,
}));

describe("Gasto Sin Factura Disponible: opción compartida", () => {
  it("se presenta desmarcada e independiente del IVA", () => {
    const html = render();
    expect(html).toContain("Gasto Sin Factura Disponible");
    expect(html).toContain('data-state="unchecked"');
    expect(html).toContain('for="missing-invoice-test"');
    expect(html).toContain("Se guardará un PDF con los datos del gasto");
    expect(html).not.toContain("IVA");
  });
  it("muestra el modo seleccionado y aclara que no es la factura del proveedor", () => {
    expect(render(true)).toContain('data-state="checked"');
    expect(render(true)).toContain("No sustituye la factura del proveedor");
  });
  it("no permite sustituir silenciosamente una factura ya adjunta", () => {
    const html = render(false, true);
    expect(html).toContain("disabled");
    expect(html).toContain("Elimina el adjunto");
  });
});
