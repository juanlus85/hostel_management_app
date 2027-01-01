import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { deleteLocalInvoiceAttachment } from "./localInvoiceAttachments";

let directory: string;
const name = "Proveedor - 1T 2027 - 010127.pdf";
const data = Buffer.from("%PDF-1.4 contenido de prueba sin cambios");
const input = { fileData: `data:application/pdf;base64,${data.toString("base64")}`, fileName: name, contentType: "application/pdf" };
const user = { id: 1, openId: "invoice-file-test", name: "Prueba", email: "test@example.com", loginMethod: "manus", role: "user" as const, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() };
const context = { user, req: { protocol: "https", headers: {} }, res: {} } as TrpcContext;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "invoice-name-"));
  vi.spyOn(process, "cwd").mockReturnValue(directory);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("invoices.uploadFile physical attachment name", () => {
  it("stores a no-VAT PDF with SIN FACTURA at the start and keeps its contents", async () => {
    const result = await appRouter.createCaller(context).invoices.uploadFile({ ...input, hasVAT: false });
    expect(result).toEqual({ url: `/uploads/invoices/SIN FACTURA - ${name}`, key: `invoices/SIN FACTURA - ${name}` });
    expect(fs.readFileSync(path.join(directory, "uploads/invoices", `SIN FACTURA - ${name}`))).toEqual(data);
    expect(fs.readdirSync(path.join(directory, "uploads/invoices"))).toEqual([`SIN FACTURA - ${name}`]);
  });

  it("keeps the original name when VAT is enabled", async () => {
    const result = await appRouter.createCaller(context).invoices.uploadFile({ ...input, hasVAT: true });
    expect(result.url).toBe(`/uploads/invoices/${name}`);
    expect(fs.existsSync(path.join(directory, "uploads/invoices", name))).toBe(true);
  });

  it("keeps legacy and issued invoice names when hasVAT is omitted", async () => {
    const result = await appRouter.createCaller(context).invoices.uploadFile({ ...input, fileName: "EMITIDA - Hostel.pdf" });
    expect(result.url).toBe("/uploads/invoices/EMITIDA - Hostel.pdf");
  });

  it("adds collision numbering after the prefixed base without overwriting", async () => {
    const caller = appRouter.createCaller(context);
    await caller.invoices.uploadFile({ ...input, hasVAT: false });
    const second = await caller.invoices.uploadFile({ ...input, hasVAT: false, fileData: Buffer.from("segundo").toString("base64") });
    expect(second.url).toBe("/uploads/invoices/SIN FACTURA - Proveedor - 1T 2027 - 010127 (2).pdf");
    expect(fs.readFileSync(path.join(directory, "uploads/invoices", `SIN FACTURA - ${name}`))).toEqual(data);
  });

  it("remains compatible with the existing local attachment cleanup", async () => {
    const result = await appRouter.createCaller(context).invoices.uploadFile({ ...input, hasVAT: false });
    const uploads = path.join(directory, "uploads/invoices");
    expect(deleteLocalInvoiceAttachment(result.url, uploads)).toBe(true);
    expect(fs.readdirSync(uploads)).toEqual([]);
  });
});
