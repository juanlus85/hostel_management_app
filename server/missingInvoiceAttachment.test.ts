import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import * as db from "./db";
import * as email from "./email";
import type { TrpcContext } from "./_core/context";
import { resolveLocalInvoiceAttachmentPath } from "./localInvoiceAttachments";

const input = {
  businessId: 1,
  supplier: "Proveedor de prueba",
  invoiceDate: "2027-01-01",
  totalAmount: "123.45",
  paymentMethod: "tarjeta" as const,
  notes: "Compra realizada sin factura disponible",
  hasVAT: true,
  missingInvoiceDocument: true,
};
const user = { id: 1, openId: "missing-invoice-test", name: "Prueba", email: "test@example.com", loginMethod: "manus", role: "user" as const, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() };
const context = { user, req: { protocol: "https", headers: {} }, res: {} } as TrpcContext;
let directory: string;
const uploads = () => path.join(directory, "uploads", "invoices");
const files = () => fs.existsSync(uploads()) ? fs.readdirSync(uploads()) : [];

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "missing-invoice-"));
  vi.spyOn(process, "cwd").mockReturnValue(directory);
  vi.spyOn(db, "createInvoice").mockResolvedValue(42);
  vi.spyOn(email, "sendInvoiceNotificationEmail").mockResolvedValue({ success: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("invoices.create: gasto sin factura disponible", () => {
  it("genera un PDF, lo adjunta al registro y reutiliza el correo sin alterar el IVA", async () => {
    const result = await appRouter.createCaller(context).invoices.create(input);
    expect(result).toMatchObject({ success: true, id: 42 });
    const filePath = resolveLocalInvoiceAttachmentPath(result.documentUrl, uploads())!;
    expect(path.basename(filePath)).toBe("SIN FACTURA - Proveedor de prueba - 1T 2027 - 010127.pdf");
    expect(fs.readFileSync(filePath).subarray(0, 4).toString()).toBe("%PDF");
    expect(files()).toHaveLength(1);
    expect(fs.existsSync(path.join(directory, result.documentUrl!.replace(/^\//, "")))).toBe(true);
    expect(db.createInvoice).toHaveBeenCalledWith(expect.objectContaining({
      supplier: input.supplier, invoiceDate: input.invoiceDate, totalAmount: "123.45",
      imageUrl: result.documentUrl, imageKey: `invoices/${path.basename(filePath)}`, hasVAT: true,
    }));
    expect(db.createInvoice).toHaveBeenCalledWith(expect.not.objectContaining({ missingInvoiceDocument: expect.anything() }));
    expect(email.sendInvoiceNotificationEmail).toHaveBeenCalledWith("Sin número", input.supplier, 123.45, input.invoiceDate, "tarjeta", input.notes, result.documentUrl);
  });

  it("normaliza el importe con coma y mantiene el IVA desmarcado", async () => {
    await appRouter.createCaller(context).invoices.create({ ...input, totalAmount: "12,50", hasVAT: false });
    expect(db.createInvoice).toHaveBeenCalledWith(expect.objectContaining({ totalAmount: "12.50", hasVAT: false }));
    expect(files()[0]).toMatch(/^SIN FACTURA - /);
  });

  it("conserva la creación normal por defecto sin generar archivos", async () => {
    const { missingInvoiceDocument, ...normal } = input;
    await appRouter.createCaller(context).invoices.create({ ...normal, imageUrl: "/uploads/invoices/original.pdf", imageKey: "invoices/original.pdf" });
    expect(files()).toEqual([]);
    expect(db.createInvoice).toHaveBeenCalledWith(expect.objectContaining({ imageUrl: "/uploads/invoices/original.pdf", hasVAT: true }));
    expect(email.sendInvoiceNotificationEmail).toHaveBeenCalledWith("Sin número", input.supplier, 123.45, input.invoiceDate, "tarjeta", input.notes, "/uploads/invoices/original.pdf");
  });

  it.each([
    { invoiceDate: "" }, { invoiceDate: "2027-02-29" }, { invoiceDate: "2027-04-31" },
    { totalAmount: "" }, { totalAmount: "0" }, { totalAmount: "-12" },
    { totalAmount: "1.001" }, { totalAmount: "NaN" }, { totalAmount: "100000000" },
    { imageUrl: "/uploads/invoices/existente.pdf" }, { imageKey: "invoices/existente.pdf" },
  ])("rechaza datos incompletos o adjuntos simultáneos %j sin guardar ni enviar", async (patch) => {
    await expect(appRouter.createCaller(context).invoices.create({ ...input, ...patch })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.createInvoice).not.toHaveBeenCalled();
    expect(email.sendInvoiceNotificationEmail).not.toHaveBeenCalled();
    expect(files()).toEqual([]);
  });

  it("no sobrescribe PDF existentes al registrar gastos con el mismo proveedor y fecha", async () => {
    const caller = appRouter.createCaller(context);
    const first = await caller.invoices.create(input);
    const firstPath = resolveLocalInvoiceAttachmentPath(first.documentUrl, uploads())!;
    const buffer = fs.readFileSync(firstPath);
    const second = await caller.invoices.create({ ...input, totalAmount: "222.00" });
    expect(first.documentUrl).not.toBe(second.documentUrl);
    expect(files()).toHaveLength(2);
    expect(fs.readFileSync(firstPath)).toEqual(buffer);
  });

  it("usa nombres seguros compatibles con correo, descarga y limpieza", async () => {
    const result = await appRouter.createCaller(context).invoices.create({ ...input, supplier: "Café 100% #1 / Sevilla" });
    expect(result.documentUrl).not.toMatch(/[%#]/);
    const filePath = resolveLocalInvoiceAttachmentPath(result.documentUrl, uploads())!;
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.existsSync(path.join(directory, result.documentUrl!.replace(/^\//, "")))).toBe(true);
    expect(files()).toHaveLength(1);
  });

  it("elimina el PDF recién generado si falla la inserción en DB", async () => {
    vi.mocked(db.createInvoice).mockRejectedValue(new Error("DB no disponible"));
    await expect(appRouter.createCaller(context).invoices.create(input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(files()).toEqual([]);
    expect(email.sendInvoiceNotificationEmail).not.toHaveBeenCalled();
  });

  it("no confirma el gasto sin id de registro y limpia el PDF", async () => {
    vi.mocked(db.createInvoice).mockResolvedValue(undefined);
    await expect(appRouter.createCaller(context).invoices.create(input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(files()).toEqual([]);
    expect(email.sendInvoiceNotificationEmail).not.toHaveBeenCalled();
  });

  it("no guarda el registro ni envía correo si falla la escritura del PDF", async () => {
    vi.spyOn(fs, "writeFileSync").mockImplementation(() => { throw new Error("Disco no disponible"); });
    await expect(appRouter.createCaller(context).invoices.create(input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(files()).toEqual([]);
    expect(db.createInvoice).not.toHaveBeenCalled();
    expect(email.sendInvoiceNotificationEmail).not.toHaveBeenCalled();
  });

  it("permite eliminar el gasto y su PDF mediante la limpieza existente", async () => {
    const caller = appRouter.createCaller(context);
    const result = await caller.invoices.create(input);
    vi.spyOn(db, "getInvoiceById").mockResolvedValue({ id: 42, imageUrl: result.documentUrl } as NonNullable<Awaited<ReturnType<typeof db.getInvoiceById>>>);
    vi.spyOn(db, "deleteInvoice").mockResolvedValue(undefined);
    await caller.invoices.delete({ id: 42 });
    expect(files()).toEqual([]);
    expect(db.deleteInvoice).toHaveBeenCalledWith(42);
  });

  it("permite reemplazar el PDF por una factura real eliminando el archivo anterior", async () => {
    const caller = appRouter.createCaller(context);
    const result = await caller.invoices.create(input);
    const real = await caller.invoices.uploadFile({ fileName: "Factura real.pdf", fileData: Buffer.from("%PDF-real").toString("base64"), contentType: "application/pdf" });
    vi.spyOn(db, "getInvoiceById").mockResolvedValue({ id: 42, imageUrl: result.documentUrl } as NonNullable<Awaited<ReturnType<typeof db.getInvoiceById>>>);
    vi.spyOn(db, "updateInvoice").mockResolvedValue(undefined);
    await caller.invoices.update({ id: 42, imageUrl: real.url, imageKey: real.key });
    expect(files()).toEqual(["Factura real.pdf"]);
  });

  it("exige autenticación antes de generar el documento", async () => {
    await expect(appRouter.createCaller({ ...context, user: null }).invoices.create(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(db.createInvoice).not.toHaveBeenCalled();
    expect(files()).toEqual([]);
  });
});
