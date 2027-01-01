import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  createMissingInvoicePdf,
  missingInvoiceFileName,
  type MissingInvoiceExpense,
} from "./missingInvoiceDocument";

const tempDirectories: string[] = [];

afterAll(() => {
  for (const directory of tempDirectories) rmSync(directory, { recursive: true, force: true });
});

function extractText(input: MissingInvoiceExpense): string {
  const directory = mkdtempSync(join(tmpdir(), "missing-invoice-test-"));
  tempDirectories.push(directory);
  const pdfPath = join(directory, "document.pdf");
  const textPath = join(directory, "document.txt");
  writeFileSync(pdfPath, createMissingInvoicePdf(input));
  execFileSync("pdftotext", ["-layout", pdfPath, textPath]);
  return readFileSync(textPath, "utf8");
}

describe("missingInvoiceDocument", () => {
  it("crea un PDF real con título, campos principales y método traducido", () => {
    const input: MissingInvoiceExpense = {
      supplier: "Café Málaga, S.L.",
      invoiceDate: "2024-02-29",
      totalAmount: "123,45",
      invoiceNumber: "REF-29",
      paymentMethod: "cuenta_bancaria",
      notes: "Pago efectuado el mismo día.",
      hasVAT: false,
    };
    const pdf = createMissingInvoicePdf(input);
    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(pdf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    const text = extractText(input);
    expect(text).toContain("Factura No Disponible - Gasto y Pago Efectuado");
    expect(text).toContain("Café Málaga, S.L.");
    expect(text).toContain("29/02/2024");
    expect(text).toContain("123,45 EUR");
    expect(text).toContain("Cuenta Bancaria");
    expect(text).toContain("Pago efectuado el mismo día.");
    expect(text).toContain("Documento interno. No sustituye la factura del proveedor.");
  });

  it("mantiene el día civil de una fecha ISO con hora y no desplaza por UTC", () => {
    const text = extractText({
      supplier: "Proveedor Ñ", invoiceDate: "2025-12-31T23:30:00.000Z", totalAmount: "10.00", paymentMethod: "ana",
    });
    expect(text).toContain("31/12/2025");
    expect(text).toContain("Ana");
    expect(text).not.toContain("30/12/2025");
  });

  it("envuelve notas largas y pagina sin perder texto", () => {
    const notes = "Nota extensa con acentos: " + "Este gasto fue pagado y debe quedar documentado. ".repeat(95) + "FIN DE NOTA";
    const text = extractText({
      supplier: "Proveedor de suministros", invoiceDate: "2027-01-01", totalAmount: "999,99", paymentMethod: "caja_fuerte_cambio", notes,
    });
    expect(text).toContain("Nota extensa con acentos:");
    expect(text).toContain("FIN DE NOTA");
    expect(text).toContain("Caja Fuerte Cambio");
    expect((text.match(/Página/g) || []).length).toBeGreaterThan(1);
  });

  it("mantiene todas las líneas de notas dentro de los límites de página", () => {
    const directory = mkdtempSync(join(tmpdir(), "missing-invoice-bounds-"));
    tempDirectories.push(directory);
    const pdfPath = join(directory, "document.pdf");
    const xmlPath = join(directory, "document.html");
    writeFileSync(pdfPath, createMissingInvoicePdf({ supplier: "Proveedor", invoiceDate: "2027-01-01", totalAmount: "12.50", notes: "Detalle del gasto con información extensa. ".repeat(300) + "FINAL DE NOTAS" }));
    execFileSync("pdftotext", ["-bbox", pdfPath, xmlPath]);
    const xml = readFileSync(xmlPath, "utf8");
    const pageHeight = Number(/<page[^>]*height="([\d.]+)"/.exec(xml)![1]);
    const lowerBounds = [...xml.matchAll(/yMax="([-\d.]+)"/g)].map(match => Number(match[1]));
    expect(lowerBounds.length).toBeGreaterThan(100);
    expect(lowerBounds.every(value => value <= pageHeight && value >= 0)).toBe(true);
    expect(xml).toContain("NOTAS");
  });

  it("muestra solo los datos económicos suministrados", () => {
    const text = extractText({
      supplier: "Proveedor", invoiceDate: "2026-04-01", totalAmount: "20", baseAmount: "20", vatRate: "10%", vatAmount: "2", hasVAT: true,
    });
    expect(text).toContain("Base imponible");
    expect(text).toContain("10%");
    expect(text).toContain("Importe de IVA");
    expect(text).not.toContain("21%");
  });

  it("genera nombre trimestral seguro con proveedor limitado y sin traversal", () => {
    const name = missingInvoiceFileName({
      supplier: "../../Proveedor\\\u0000: muy largo ".repeat(10), invoiceDate: "2024-02-29", totalAmount: "1",
    });
    expect(name).toMatch(/^SIN FACTURA - /);
    expect(name).not.toMatch(/[\\/\u0000-\u001f]/);
    expect(name.length).toBeLessThanOrEqual("SIN FACTURA - ".length + 100 + " - 1T 2024 - 290224.pdf".length);
    expect(name.endsWith(".pdf")).toBe(true);
  });

  it("calcula correctamente trimestre, año y fecha en enero y diciembre", () => {
    expect(missingInvoiceFileName({ supplier: "A", invoiceDate: "2027-01-01", totalAmount: "1" })).toBe("SIN FACTURA - A - 1T 2027 - 010127.pdf");
    expect(missingInvoiceFileName({ supplier: "A", invoiceDate: "2024-12-31", totalAmount: "1" })).toBe("SIN FACTURA - A - 4T 2024 - 311224.pdf");
  });
});
