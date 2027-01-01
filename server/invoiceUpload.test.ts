import { describe, expect, it } from "vitest";
import { getSupportedInvoiceContentType, invoiceAttachmentFileName } from "../shared/invoiceUpload";

describe("getSupportedInvoiceContentType", () => {
  it("allows the PDF and image formats available in manual upload", () => {
    expect(getSupportedInvoiceContentType({ name: "factura.PDF", type: "" })).toBe("application/pdf");
    expect(getSupportedInvoiceContentType({ name: "ticket.jpg", type: "image/jpeg" })).toBe("image/jpeg");
    expect(getSupportedInvoiceContentType({ name: "factura.png", type: "image/png" })).toBe("image/png");
    expect(getSupportedInvoiceContentType({ name: "ticket.webp", type: "image/webp" })).toBe("image/webp");
  });

  it("rejects unsupported manual uploads", () => {
    expect(getSupportedInvoiceContentType({ name: "documento.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })).toBeNull();
  });
});

describe("invoiceAttachmentFileName", () => {
  const name = "Proveedor - 1T 2027 - 010127.pdf";

  it("prefixes a received invoice explicitly marked without VAT", () => {
    expect(invoiceAttachmentFileName(name, false)).toBe(`SIN FACTURA - ${name}`);
  });

  it("preserves names for VAT invoices and callers without the new field", () => {
    expect(invoiceAttachmentFileName(name, true)).toBe(name);
    expect(invoiceAttachmentFileName(name)).toBe(name);
    expect(invoiceAttachmentFileName("EMITIDA - Hostel.pdf")).toBe("EMITIDA - Hostel.pdf");
  });

  it("does not duplicate the prefix or alter the extension", () => {
    expect(invoiceAttachmentFileName(`SIN FACTURA - ${name}`, false)).toBe(`SIN FACTURA - ${name}`);
    expect(invoiceAttachmentFileName("Ticket - 010127.JPG", false)).toBe("SIN FACTURA - Ticket - 010127.JPG");
  });
});
