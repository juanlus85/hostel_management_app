import fs from "node:fs";
import path from "node:path";
import { createMissingInvoicePdf, missingInvoiceFileName, type MissingInvoiceExpense } from "./missingInvoiceDocument";

export function saveMissingInvoiceAttachment(
  expense: MissingInvoiceExpense,
  uploadsDirectory = path.join(process.cwd(), "uploads", "invoices")
) {
  const buffer = createMissingInvoicePdf(expense);
  const originalName = missingInvoiceFileName(expense);
  const baseName = originalName.slice(0, -4);
  fs.mkdirSync(uploadsDirectory, { recursive: true });
  let counter = 1;
  while (true) {
    const fileName = counter === 1 ? originalName : `${baseName} (${counter}).pdf`;
    const filePath = path.join(uploadsDirectory, fileName);
    let descriptor: number;
    try {
      descriptor = fs.openSync(filePath, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      counter++;
      continue;
    }
    try {
      fs.writeFileSync(descriptor, buffer);
    } catch (error) {
      fs.closeSync(descriptor);
      fs.unlinkSync(filePath);
      throw error;
    }
    fs.closeSync(descriptor);
    return {
      url: `/uploads/invoices/${fileName}`,
      key: `invoices/${fileName}`,
    };
  }
}
