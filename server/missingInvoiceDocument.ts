import { jsPDF } from "jspdf";

export type MissingInvoiceExpense = {
  supplier: string;
  invoiceDate: string;
  totalAmount: string;
  invoiceNumber?: string;
  paymentMethod?: string;
  notes?: string;
  baseAmount?: string;
  vatRate?: string;
  vatAmount?: string;
  hasVAT?: boolean;
};

const PAYMENT_METHODS: Record<string, string> = {
  cuenta_bancaria: "Cuenta Bancaria",
  tarjeta: "Tarjeta",
  ana: "Ana",
  juanlu: "Juanlu",
  caja_hostel: "Caja Hostel",
  caja_tienda: "Caja Tienda",
  caja_fuerte: "Caja Fuerte",
  caja_fuerte_cambio: "Caja Fuerte Cambio",
  otros: "Otros",
};

const PAGE_WIDTH = 210;
const PAGE_HEIGHT = 297;
const MARGIN = 16;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const BOTTOM_LIMIT = PAGE_HEIGHT - 20;

function parseCivilDate(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  return { year, month, day };
}

function displayDate(value: string): string {
  const parts = parseCivilDate(value);
  return parts ? `${String(parts.day).padStart(2, "0")}/${String(parts.month).padStart(2, "0")}/${parts.year}` : value;
}

function safeText(value: unknown, fallback = "No indicado"): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  return value.trim();
}

function paymentLabel(value?: string): string {
  if (!value) return "No indicado";
  return PAYMENT_METHODS[value] || value;
}

function safeSupplier(value: string): string {
  const cleaned = value
    .normalize("NFC")
    .replace(/[<>:"/\\|?*#%]/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\.\.+/g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 100)
    .trim();
  return cleaned || "Proveedor no indicado";
}

function addPdfPage(pdf: jsPDF, pageNumber: number): number {
  if (pageNumber > 1) pdf.addPage();
  pdf.setFillColor(31, 78, 121);
  pdf.rect(0, 0, PAGE_WIDTH, 7, "F");
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(105, 105, 105);
  pdf.text("Documento interno · Gasto y pago efectuado", MARGIN, PAGE_HEIGHT - 10);
  pdf.text(`Página ${pageNumber}`, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 10, { align: "right" });
  pdf.setTextColor(30, 30, 30);
  return 16;
}

export function createMissingInvoicePdf(input: MissingInvoiceExpense): Buffer {
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  let page = 1;
  let y = addPdfPage(pdf, page);
  const ensureSpace = (height: number) => {
    if (y + height > BOTTOM_LIMIT) {
      page += 1;
      y = addPdfPage(pdf, page);
    }
  };

  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(22);
  pdf.setTextColor(31, 78, 121);
  const titleLines = pdf.splitTextToSize("Factura No Disponible - Gasto y Pago Efectuado", CONTENT_WIDTH);
  ensureSpace(titleLines.length * 9 + 12);
  pdf.text(titleLines, MARGIN, y);
  y += titleLines.length * 9 + 3;
  pdf.setDrawColor(31, 78, 121);
  pdf.setLineWidth(0.5);
  pdf.line(MARGIN, y, PAGE_WIDTH - MARGIN, y);
  y += 10;

  const addHighlighted = (label: string, value: string) => {
    const lines = pdf.splitTextToSize(value, CONTENT_WIDTH - 42);
    const height = Math.max(16, lines.length * 6 + 10);
    ensureSpace(height);
    pdf.setFillColor(241, 247, 252);
    pdf.roundedRect(MARGIN, y - 5, CONTENT_WIDTH, height, 2, 2, "F");
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(10);
    pdf.setTextColor(31, 78, 121);
    pdf.text(label, MARGIN + 5, y + 2);
    pdf.setFontSize(13);
    pdf.text(lines, MARGIN + 42, y + 2);
    y += height + 4;
  };

  addHighlighted("Proveedor", safeText(input.supplier));
  addHighlighted("Fecha", displayDate(input.invoiceDate));
  addHighlighted("Importe", `${safeText(input.totalAmount)} EUR`);

  const addSection = (heading: string) => {
    ensureSpace(14);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(11);
    pdf.setTextColor(31, 78, 121);
    pdf.text(heading, MARGIN, y);
    y += 2;
    pdf.setDrawColor(190, 205, 215);
    pdf.setLineWidth(0.25);
    pdf.line(MARGIN, y, PAGE_WIDTH - MARGIN, y);
    y += 7;
    pdf.setTextColor(30, 30, 30);
  };

  const addField = (label: string, value: string) => {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(9.5);
    const labelWidth = 43;
    const lines = pdf.splitTextToSize(value, CONTENT_WIDTH - labelWidth);
    lines.forEach((line: string, index: number) => {
      ensureSpace(7);
      pdf.setFontSize(9.5);
      pdf.setTextColor(30, 30, 30);
      if (index === 0) {
        pdf.setFont("helvetica", "bold");
        pdf.text(`${label}:`, MARGIN, y);
      }
      pdf.setFont("helvetica", "normal");
      pdf.text(line, MARGIN + labelWidth, y);
      y += 5;
    });
    y += 2;
  };

  addSection("DATOS DEL GASTO");
  addField("Número / referencia", safeText(input.invoiceNumber));
  addField("Forma de pago", paymentLabel(input.paymentMethod));

  addSection("DATOS ECONÓMICOS");
  if (input.baseAmount) addField("Base imponible", input.baseAmount);
  if (input.vatRate) addField("Tipo de IVA", input.vatRate);
  if (input.vatAmount) addField("Importe de IVA", input.vatAmount);
  if (typeof input.hasVAT === "boolean") addField("IVA", input.hasVAT ? "Sí" : "No");

  if (input.notes) {
    addSection("NOTAS");
    addField("Observaciones", input.notes);
  }

  ensureSpace(20);
  pdf.setFont("helvetica", "italic");
  pdf.setFontSize(8.5);
  pdf.setTextColor(90, 90, 90);
  const disclaimer = "Documento interno. No sustituye la factura del proveedor.";
  const disclaimerLines = pdf.splitTextToSize(disclaimer, CONTENT_WIDTH);
  pdf.text(disclaimerLines, MARGIN, y);
  return Buffer.from(pdf.output("arraybuffer"));
}

export function missingInvoiceFileName(input: MissingInvoiceExpense): string {
  const date = parseCivilDate(input.invoiceDate);
  const quarter = date ? Math.ceil(date.month / 3) : 0;
  const year = date ? date.year : "0000";
  const day = date ? String(date.day).padStart(2, "0") : "00";
  const month = date ? String(date.month).padStart(2, "0") : "00";
  const supplier = safeSupplier(input.supplier);
  return `SIN FACTURA - ${supplier} - ${quarter}T ${year} - ${day}${month}${date ? String(date.year).slice(-2) : "00"}.pdf`;
}
