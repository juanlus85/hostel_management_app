import { useBusinessContext } from "@/components/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { trpc } from "@/lib/trpc";
import { Receipt, Plus, Camera, Upload, Check, AlertCircle, Search, Building2, Store, Loader2, Sparkles, Edit2, FileText, CheckCircle2, Trash2, FileDown, UploadCloud } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { useEffect, useMemo, useState, useRef, type DragEvent } from "react";
import { toast } from "sonner";
import { findCommercialSupplier } from "@shared/supplierMatching";
import { getSupportedInvoiceContentType } from "@shared/invoiceUpload";
import { ISSUER_BUSINESSES, issuedInvoiceFileName, type IssuerBusiness } from "@shared/issuedInvoiceFileName";
import { amountMatchesSearch } from "@shared/amountSearch";
import { filterIssuedInvoices } from "@shared/issuedInvoiceFilters";
import { useLocation } from "wouter";
import { MissingInvoiceDocumentOption } from "@/components/MissingInvoiceDocumentOption";

// Helper para formatear fecha como YYYY-MM-DD sin conversión de timezone
function formatDateLocal(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const PAYMENT_METHODS = [
  { value: "cuenta_bancaria", label: "Cuenta Bancaria" },
  { value: "tarjeta", label: "Tarjeta" },
  { value: "ana", label: "Ana" },
  { value: "juanlu", label: "Juanlu" },
  { value: "caja_hostel", label: "Caja Hostel" },
  { value: "caja_tienda", label: "Caja Tienda" },
  { value: "caja_fuerte", label: "Caja Fuerte" },
  { value: "caja_fuerte_cambio", label: "Caja Fuerte Cambio" },
  { value: "otros", label: "Otros" },
] as const;

type PaymentMethodValue = typeof PAYMENT_METHODS[number]["value"];

export default function Facturas() {
  const { selectedBusiness } = useBusinessContext();
  const [location] = useLocation();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState<any>(null);
  const [supplier, setSupplier] = useState("");
  const [customSupplier, setCustomSupplier] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().split('T')[0]);
  const [totalAmount, setTotalAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodValue | "">("cuenta_bancaria");
  const [notes, setNotes] = useState("");
  const [hasVAT, setHasVAT] = useState(true);
  const [missingInvoiceDocument, setMissingInvoiceDocument] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [invoiceBusinessFilter, setInvoiceBusinessFilter] = useState<"context" | "all" | "hostel" | "tienda" | "organizus">("context");
  const [isProcessingOCR, setIsProcessingOCR] = useState(false);
  const [isDraggingInvoice, setIsDraggingInvoice] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dropZoneFileInputRef = useRef<HTMLInputElement>(null);
  const [formBusinessId, setFormBusinessId] = useState<number | null>(null);
  const [isIssuedDialogOpen, setIsIssuedDialogOpen] = useState(false);
  const [issuedIssuerBusiness, setIssuedIssuerBusiness] = useState<IssuerBusiness>("The Spot Central Hostel");
  const [issuedRecipient, setIssuedRecipient] = useState("");
  const [issuedInvoiceNumber, setIssuedInvoiceNumber] = useState("");
  const [issuedInvoiceDate, setIssuedInvoiceDate] = useState(formatDateLocal(new Date()));
  const [issuedTotalAmount, setIssuedTotalAmount] = useState("");
  const [issuedNotes, setIssuedNotes] = useState("");
  const [issuedFile, setIssuedFile] = useState<File | null>(null);
  const issuedFileInputRef = useRef<HTMLInputElement>(null);
  
  // Filtro de mes/año
  const currentDate = new Date();
  const [filterType, setFilterType] = useState<string>("last30"); // "last30" | "last3months" | "all" | "by_month"
  const [selectedMonth, setSelectedMonth] = useState<string>("0"); // 0-11
  const [selectedYear, setSelectedYear] = useState(currentDate.getFullYear().toString());

  // Edit form states
  const [editSupplier, setEditSupplier] = useState("");
  const [editInvoiceNumber, setEditInvoiceNumber] = useState("");
  const [editInvoiceDate, setEditInvoiceDate] = useState("");
  const [editTotalAmount, setEditTotalAmount] = useState("");
  const [editPaymentMethod, setEditPaymentMethod] = useState<PaymentMethodValue | "">("");
  const [editNotes, setEditNotes] = useState("");

  const utils = trpc.useUtils();
  
  // Get available years dynamically from database
  const { data: availableYears } = trpc.utils.getAvailableYears.useQuery();
  const yearOptions = availableYears || [currentDate.getFullYear()];

  const { data: businesses } = trpc.businesses.list.useQuery();
  const ensureOrganizus = trpc.businesses.ensureOrganizus.useMutation({
    onSuccess: () => utils.businesses.list.invalidate(),
  });
  const hostelBusiness = businesses?.find(b => b.code === "hostel");
  const tiendaBusiness = businesses?.find(b => b.code === "tienda");
  const organizusBusiness = businesses?.find(b => b.code === "organizus");
  const invoiceScope = invoiceBusinessFilter === "context" ? selectedBusiness : invoiceBusinessFilter;

  useEffect(() => {
    if (businesses && !organizusBusiness && !ensureOrganizus.isPending) {
      ensureOrganizus.mutate();
    }
  }, [businesses, organizusBusiness, ensureOrganizus]);

  useEffect(() => {
    const query = new URLSearchParams(location.split("?")[1] || "");
    const quickAction = query.get("new");
    if (quickAction === "received") setIsDialogOpen(true);
    if (quickAction === "issued") {
      setIsIssuedDialogOpen(true);
      const recipient = query.get("recipient");
      if (recipient) setIssuedRecipient(recipient);
    }
  }, [location]);
  
  const currentBusinessId = useMemo(() => {
    if (selectedBusiness === "all") return hostelBusiness?.id;
    return businesses?.find(b => b.code === selectedBusiness)?.id;
  }, [businesses, selectedBusiness, hostelBusiness]);

  // Calcular rango de fechas según filtro
  const dateRange = useMemo(() => {
    if (filterType === "last30") {
      const end = new Date();
      const start = new Date();
      start.setDate(start.getDate() - 30);
      return {
        startDate: formatDateLocal(start),
        endDate: formatDateLocal(end)
      };
    } else if (filterType === "last3months") {
      const end = new Date();
      const start = new Date();
      start.setMonth(start.getMonth() - 3);
      return {
        startDate: formatDateLocal(start),
        endDate: formatDateLocal(end)
      };
    } else if (filterType === "all") {
      return { startDate: undefined, endDate: undefined };
    } else if (filterType === "by_month") {
      const year = parseInt(selectedYear);
      const month = parseInt(selectedMonth);
      const start = new Date(year, month, 1);
      const end = new Date(year, month + 1, 0);
      return {
        startDate: formatDateLocal(start),
        endDate: formatDateLocal(end)
      };
    }
    return { startDate: undefined, endDate: undefined };
  }, [filterType, selectedMonth, selectedYear]);

  // Queries - obtener datos según selección global
  const { data: invoicesHostel } = trpc.invoices.list.useQuery(
    { businessId: hostelBusiness?.id!, startDate: dateRange.startDate, endDate: dateRange.endDate },
    { enabled: !!hostelBusiness && (invoiceScope === "hostel" || invoiceScope === "all") }
  );
  
  const { data: invoicesTienda } = trpc.invoices.list.useQuery(
    { businessId: tiendaBusiness?.id!, startDate: dateRange.startDate, endDate: dateRange.endDate },
    { enabled: !!tiendaBusiness && (invoiceScope === "tienda" || invoiceScope === "all") }
  );
  const { data: invoicesOrganizus } = trpc.invoices.list.useQuery(
    { businessId: organizusBusiness?.id!, startDate: dateRange.startDate, endDate: dateRange.endDate },
    { enabled: !!organizusBusiness && (invoiceScope === "organizus" || invoiceScope === "all") }
  );
  const { data: issuedInvoices } = trpc.issuedInvoices.list.useQuery({ startDate: dateRange.startDate, endDate: dateRange.endDate });
  
  // Combinar datos según selección
  const invoices = invoiceScope === "all"
    ? [...(invoicesHostel || []), ...(invoicesTienda || []), ...(invoicesOrganizus || [])].sort((a, b) => {
        const dateA = a.invoiceDate ? new Date(a.invoiceDate).getTime() : 0;
        const dateB = b.invoiceDate ? new Date(b.invoiceDate).getTime() : 0;
        return dateB - dateA;
      })
    : invoiceScope === "hostel"
    ? invoicesHostel || []
    : invoiceScope === "tienda"
    ? invoicesTienda || []
    : invoicesOrganizus || [];
  
  const isLoading = !businesses;

  // Get suppliers from database
  const { data: suppliers } = trpc.suppliers.list.useQuery();

  const createInvoice = trpc.invoices.create.useMutation({
    onSuccess: () => {
      toast.success(missingInvoiceDocument ? "Gasto registrado y PDF guardado correctamente" : "Factura registrada correctamente");
      utils.invoices.list.invalidate();
      setIsDialogOpen(false);
      resetForm();
    },
    onError: (error) => toast.error("Error: " + error.message),
  });

  const createIssuedInvoice = trpc.issuedInvoices.create.useMutation({
    onSuccess: () => {
      toast.success("Factura emitida registrada correctamente");
      utils.issuedInvoices.list.invalidate();
      setIsIssuedDialogOpen(false);
      setIssuedRecipient(""); setIssuedInvoiceNumber(""); setIssuedTotalAmount(""); setIssuedNotes(""); setIssuedFile(null);
    },
    onError: (error) => toast.error("Error: " + error.message),
  });
  const deleteIssuedInvoice = trpc.issuedInvoices.delete.useMutation({
    onSuccess: () => { toast.success("Factura emitida eliminada"); utils.issuedInvoices.list.invalidate(); },
    onError: (error) => toast.error("Error: " + error.message),
  });

  const updateInvoice = trpc.invoices.update.useMutation({
    onSuccess: () => {
      toast.success("Factura actualizada");
      utils.invoices.list.invalidate();
      setIsEditDialogOpen(false);
      setSelectedInvoice(null);
    },
    onError: (error) => toast.error("Error: " + error.message),
  });

  const deleteMutation = trpc.invoices.delete.useMutation({
    onSuccess: () => {
      toast.success("Factura eliminada correctamente");
      utils.invoices.list.invalidate();
      utils.dashboard.stats.invalidate();
    },
    onError: (error) => toast.error("Error al eliminar: " + error.message),
  });

  const uploadFile = trpc.invoices.uploadFile.useMutation({
    onError: (error) => toast.error("Error al subir archivo: " + error.message),
  });

  const processInvoiceFile = trpc.ocr.processInvoiceFile.useMutation();

  const resetForm = () => {
    setSupplier("");
    setCustomSupplier("");
    setInvoiceNumber("");
    setInvoiceDate(new Date().toISOString().split('T')[0]);
    setTotalAmount("");
    setPaymentMethod("cuenta_bancaria");
    setNotes("");
    setHasVAT(true);
    setMissingInvoiceDocument(false);
    setImageFile(null);
    setImagePreview(null);
  };

  const readFileAsDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  const applyExtractedInvoiceData = (data: any) => {
    if (!data) return;
    if (data.supplier?.trim()) {
      const recognisedSupplier = data.supplier.trim();
      const savedSupplier = findCommercialSupplier(suppliers, recognisedSupplier);
      if (savedSupplier) {
        setSupplier(savedSupplier.name);
        setCustomSupplier("");
      } else {
        setSupplier("_custom");
        setCustomSupplier(recognisedSupplier);
      }
    }
    if (data.invoiceNumber?.trim()) setInvoiceNumber(data.invoiceNumber.trim());
    if (/^\d{4}-\d{2}-\d{2}$/.test(data.invoiceDate || "")) setInvoiceDate(data.invoiceDate);
    if (data.totalAmount?.trim()) setTotalAmount(data.totalAmount.trim());
  };

  const handleAttachedInvoice = async (file: File) => {
    if (missingInvoiceDocument) {
      toast.error("Desmarca Gasto Sin Factura Disponible para adjuntar una factura");
      return;
    }
    const contentType = getSupportedInvoiceContentType(file);
    if (!contentType) {
      toast.error("Adjunta un PDF, JPG, PNG o WEBP de una factura");
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      toast.error("El archivo supera el límite de 15 MB");
      return;
    }

    resetForm();
    setInvoiceDate("");
    setImageFile(file);
    setImagePreview(contentType === "application/pdf" ? `pdf:${file.name}` : URL.createObjectURL(file));
    setIsDialogOpen(true);
    setIsProcessingOCR(true);

    try {
      const fileData = await readFileAsDataUrl(file);
      const data = await processInvoiceFile.mutateAsync({ fileData, fileName: file.name, contentType });
      applyExtractedInvoiceData(data);
      toast.success(data ? "Datos detectados. Revísalos antes de registrar la factura." : "No se detectaron datos. Completa los campos manualmente.");
    } catch (error: any) {
      toast.error(error?.message || "No se pudo analizar la factura. Completa los campos manualmente.");
    } finally {
      setIsProcessingOCR(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleAttachedInvoice(file);
    e.target.value = "";
  };

  const handleInvoiceDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDraggingInvoice(true);
  };

  const handleInvoiceDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDraggingInvoice(false);
  };

  const handleInvoiceDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDraggingInvoice(false);
    const file = event.dataTransfer.files?.[0];
    if (file) handleAttachedInvoice(file);
  };

  const handleCreateInvoice = async () => {
    // En vista global u Organizus, elegir explícitamente el negocio de la factura.
    const requiresBusinessChoice = selectedBusiness === "all" || invoiceScope === "organizus";
    const businessIdToUse = requiresBusinessChoice ? formBusinessId : currentBusinessId;
    
    if (!businessIdToUse) {
      toast.error(requiresBusinessChoice
        ? "Selecciona para qué negocio es esta factura" 
        : "Selecciona un negocio");
      return;
    }
    
    const finalSupplier = supplier === "_custom" ? customSupplier.trim() : supplier;
    const total = totalAmount.trim();
    
    if (!finalSupplier) {
      toast.error("El proveedor es obligatorio para registrar una factura");
      return;
    }
    
    // Upload file to S3 if present
    let fileUrl: string | undefined;
    let fileKey: string | undefined;
    
    if (imageFile && !missingInvoiceDocument) {
      try {
        toast.info("Subiendo archivo...");
        
        // Convert file to base64
        const reader = new FileReader();
        const fileData = await new Promise<string>((resolve, reject) => {
          reader.onloadend = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(imageFile);
        });
        
        // Upload to S3
        // Generate formatted filename: [Proveedor] - [Trimestre]T - [Fecha].pdf
        const fileExtension = imageFile.name.split('.').pop();
        const quarter = invoiceDate ? Math.ceil((new Date(invoiceDate).getMonth() + 1) / 3) : Math.ceil((new Date().getMonth() + 1) / 3);
        const year = invoiceDate ? new Date(invoiceDate).getFullYear() : new Date().getFullYear();
        // Formato DDMMAA (día-mes-año)
        const dateStr = invoiceDate ? (() => {
          const [year, month, day] = invoiceDate.split('-');
          return `${day}${month}${year.slice(2)}`;
        })() : (() => {
          const now = new Date();
          const day = String(now.getDate()).padStart(2, '0');
          const month = String(now.getMonth() + 1).padStart(2, '0');
          const year = String(now.getFullYear()).slice(2);
          return `${day}${month}${year}`;
        })();
        const supplierName = finalSupplier || supplier || 'Sin_Proveedor';
        const formattedFileName = `${supplierName} - ${quarter}T ${year} - ${dateStr}.${fileExtension}`;
        
        const uploadResult = await uploadFile.mutateAsync({
          fileData,
          fileName: formattedFileName,
          contentType: imageFile.type,
          hasVAT,
        });
        
        fileUrl = uploadResult.url;
        fileKey = uploadResult.key;
        console.log("[Frontend] File uploaded:", fileUrl);
      } catch (error) {
        console.error("[Frontend] Error uploading file:", error);
        toast.error("Error al subir el archivo");
        return;
      }
    }
    
    createInvoice.mutate({
      businessId: businessIdToUse,
      supplier: finalSupplier,
      invoiceNumber: invoiceNumber.trim() || undefined,
      invoiceDate: invoiceDate || undefined,
      totalAmount: total || undefined,
      paymentMethod: paymentMethod || undefined,
      hasVAT,
      notes: notes.trim() || undefined,
      missingInvoiceDocument,
      imageUrl: fileUrl,
      imageKey: fileKey,
    });
  };

  const handleCreateIssuedInvoice = async () => {
    if (!issuedInvoiceDate) { toast.error("Indica la fecha de la factura emitida"); return; }
    let imageUrl: string | undefined;
    let imageKey: string | undefined;
    if (issuedFile) {
      const contentType = getSupportedInvoiceContentType(issuedFile);
      if (!contentType) { toast.error("Adjunta un PDF, JPG, PNG o WEBP"); return; }
      try {
        const fileData = await readFileAsDataUrl(issuedFile);
        const extension = issuedFile.name.split(".").pop() || "pdf";
        const uploadResult = await uploadFile.mutateAsync({ fileData, fileName: issuedInvoiceFileName(issuedIssuerBusiness, issuedInvoiceDate, extension), contentType });
        imageUrl = uploadResult.url;
        imageKey = uploadResult.key;
      } catch {
        toast.error("No se pudo guardar el archivo de la factura emitida");
        return;
      }
    }
    createIssuedInvoice.mutate({ issuerBusiness: issuedIssuerBusiness, recipient: issuedRecipient.trim() || undefined, invoiceNumber: issuedInvoiceNumber.trim() || undefined, invoiceDate: issuedInvoiceDate, totalAmount: issuedTotalAmount.trim() || undefined, notes: issuedNotes.trim() || undefined, imageUrl, imageKey });
  };

  const openEditDialog = (invoice: any) => {
    setSelectedInvoice(invoice);
    setEditSupplier(invoice.supplier || "");
    setEditInvoiceNumber(invoice.invoiceNumber || "");
    setEditInvoiceDate(invoice.invoiceDate || "");
    setEditTotalAmount(invoice.totalAmount || "");
    setEditPaymentMethod(invoice.paymentMethod || "");
    setEditNotes(invoice.notes || "");
    setIsEditDialogOpen(true);
  };

  const handleUpdateInvoice = () => {
    if (!selectedInvoice) return;
    if (!editSupplier.trim()) {
      toast.error("El proveedor es obligatorio");
      return;
    }
    updateInvoice.mutate({
      id: selectedInvoice.id,
      supplier: editSupplier,
      invoiceNumber: editInvoiceNumber,
      invoiceDate: editInvoiceDate,
      totalAmount: editTotalAmount,
      paymentMethod: editPaymentMethod || undefined,
      notes: editNotes,
    });
  };

  const filteredInvoices = useMemo(() => {
    if (!invoices) return [];
    if (!searchTerm) return invoices;
    const term = searchTerm.toLowerCase();
    return invoices.filter(inv => 
      inv.supplier?.toLowerCase().includes(term) ||
      inv.invoiceNumber?.toLowerCase().includes(term) ||
      amountMatchesSearch(inv.totalAmount, searchTerm)
    );
  }, [invoices, searchTerm]);

  const filteredIssuedInvoices = useMemo(
    () => filterIssuedInvoices(issuedInvoices || [], invoiceScope, searchTerm),
    [issuedInvoices, invoiceScope, searchTerm]
  );

  const businessLabel = selectedBusiness === "hostel" ? "Hostel" : selectedBusiness === "tienda" ? "Tienda" : "Ambos";
  const BusinessIcon = selectedBusiness === "hostel" ? Building2 : Store;

  // Group invoices by month
  const invoicesByMonth = useMemo(() => {
    const groups: Record<string, typeof filteredInvoices> = {};
    filteredInvoices.forEach(inv => {
      const month = inv.invoiceDate ? new Date(inv.invoiceDate + 'T00:00:00').toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }) : 'Sin fecha';
      if (!groups[month]) groups[month] = [];
      groups[month].push(inv);
    });
    return groups;
  }, [filteredInvoices]);

  // Calculate totals
  const totals = useMemo(() => {
    return filteredInvoices.reduce((acc, inv) => {
      acc.total += parseFloat(inv.totalAmount || "0");
      return acc;
    }, { total: 0 });
  }, [filteredInvoices]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Receipt className="h-6 w-6 text-primary" />
            Facturas - {businessLabel}
          </h1>
          <p className="text-muted-foreground">Gestión de facturas y gastos con captura de tickets</p>
        </div>
        <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
          <div className="grid w-full grid-cols-4 gap-2 sm:w-[460px]">
            <DialogTrigger asChild>
              <Button className="col-span-3 w-full"><Plus className="h-4 w-4 mr-2" />Nueva factura recibida</Button>
            </DialogTrigger>
            <Button className="col-span-1 w-full px-2 text-xs sm:text-sm" variant="outline" onClick={() => setIsIssuedDialogOpen(true)}><Plus className="mr-1 h-4 w-4" />Emitida</Button>
          </div>
          <DialogContent className="w-[calc(100vw-2rem)] min-w-0 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-x-hidden overflow-y-auto sm:max-w-2xl">
            <DialogHeader className="min-w-0">
              <DialogTitle>Registrar factura</DialogTitle>
              <DialogDescription>Añade una nueva factura o ticket de gasto</DialogDescription>
            </DialogHeader>
            <div className="grid min-w-0 grid-cols-1 gap-4 py-4">
              {/* Selector de negocio cuando se está viendo el conjunto de facturas o Organizus */}
              {(selectedBusiness === "all" || invoiceScope === "organizus") && (
                <div className="grid min-w-0 grid-cols-1 gap-2 p-4 border-2 border-primary/30 rounded-lg bg-primary/5">
                  <Label className="text-base font-semibold">Negocio *</Label>
                  <Select 
                    value={formBusinessId?.toString() || ""} 
                    onValueChange={(v) => setFormBusinessId(parseInt(v))}
                  >
                    <SelectTrigger className="w-full min-w-0 max-w-full">
                      <SelectValue placeholder="Selecciona el negocio" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={hostelBusiness?.id.toString() || ""}>
                        <div className="flex items-center gap-2">
                          <Building2 className="h-4 w-4" />
                          Hostel
                        </div>
                      </SelectItem>
                      <SelectItem value={tiendaBusiness?.id.toString() || ""}>
                        <div className="flex items-center gap-2">
                          <Store className="h-4 w-4" />
                          Tienda
                        </div>
                      </SelectItem>
                      {organizusBusiness && (
                        <SelectItem value={organizusBusiness.id.toString()}>
                          <div className="flex items-center gap-2">
                            <Building2 className="h-4 w-4" />
                            Organizus
                          </div>
                        </SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Selecciona para qué negocio es esta factura. No se puede crear para ambos a la vez.
                  </p>
                </div>
              )}

              {/* Image/PDF Upload */}
              <div className="grid min-w-0 grid-cols-1 gap-2">
                <Label>Foto del ticket/factura o PDF</Label>
                <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:gap-4">
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    capture="environment"
                    ref={fileInputRef}
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <Button 
                    type="button" 
                    variant="outline" 
                    disabled={missingInvoiceDocument}
                    onClick={() => fileInputRef.current?.click()}
                    className="min-w-0 flex-1"
                  >
                    <Camera className="h-4 w-4 mr-2" />
                    Hacer foto
                  </Button>
                  <Button 
                    type="button" 
                    variant="outline" 
                    disabled={missingInvoiceDocument}
                    onClick={() => {
                      if (fileInputRef.current) {
                        fileInputRef.current.removeAttribute('capture');
                        fileInputRef.current.click();
                        fileInputRef.current.setAttribute('capture', 'environment');
                      }
                    }}
                    className="min-w-0 flex-1"
                  >
                    <Upload className="h-4 w-4 mr-2" />
                    Subir archivo
                  </Button>
                </div>
                {imagePreview && (
                  <div className="mt-2 min-w-0 space-y-2">
                    <div className="grid min-w-0 grid-cols-1 gap-2">
                      {imagePreview.startsWith("pdf:") ? (
                        <div className="flex min-w-0 items-center gap-2 p-4 border rounded-lg bg-muted">
                          <FileText className="h-8 w-8 shrink-0 text-red-500" />
                          <span className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]">{imagePreview.replace("pdf:", "")}</span>
                        </div>
                      ) : (
                        <img src={imagePreview} alt="Preview" className="max-h-48 max-w-full rounded-lg border object-contain" />
                      )}
                      <Button 
                        size="sm" 
                        variant="destructive" 
                        className="justify-self-end"
                        onClick={() => { setImageFile(null); setImagePreview(null); }}
                      >
                        Eliminar
                      </Button>
                    </div>
                    {isProcessingOCR ? (
                      <div className="flex min-w-0 items-center justify-center gap-2 rounded-md bg-primary/10 px-3 py-2 text-sm font-medium text-primary">
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                        Analizando factura con IA…
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Los datos reconocidos se muestran arriba. Revisa y confirma antes de guardar.
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="grid min-w-0 grid-cols-1 gap-2">
                  <Label>Proveedor *</Label>
                  <Select value={supplier} onValueChange={setSupplier}>
                    <SelectTrigger className="w-full min-w-0 max-w-full">
                      <SelectValue placeholder="Seleccionar proveedor" />
                    </SelectTrigger>
                    <SelectContent>
                      {suppliers?.map(sup => (
                        <SelectItem key={sup.id} value={sup.name}>{sup.name}</SelectItem>
                      ))}
                      <SelectItem value="_custom">Otro (escribir)</SelectItem>
                    </SelectContent>
                  </Select>
                  {supplier === "_custom" && (
                    <Input 
                      value={customSupplier} 
                      onChange={e => setCustomSupplier(e.target.value)} 
                      placeholder="Nombre del proveedor"
                      className="mt-2 w-full min-w-0 max-w-full"
                    />
                  )}
                  <a href="/proveedores" className="text-xs text-primary hover:underline">
                    Gestionar proveedores
                  </a>
                </div>
                <div className="grid min-w-0 grid-cols-1 gap-2">
                  <Label>Nº Factura</Label>
                  <Input className="w-full min-w-0 max-w-full" value={invoiceNumber} onChange={e => setInvoiceNumber(e.target.value)} placeholder="Número de factura" />
                </div>
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="grid min-w-0 grid-cols-1 gap-2">
                  <Label>Fecha</Label>
                  <Input className="w-full min-w-0 max-w-full" type="date" value={invoiceDate} onChange={e => setInvoiceDate(e.target.value)} />
                </div>
                <div className="grid min-w-0 grid-cols-1 gap-2">
                  <Label>Total (€) *</Label>
                  <Input 
                    className="w-full min-w-0 max-w-full"
                    type="number" 
                    step="0.01" 
                    value={totalAmount} 
                    onChange={e => setTotalAmount(e.target.value)} 
                    placeholder="0.00" 
                  />
                </div>
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-2">
                <Label>Forma de pago</Label>
                <Select value={paymentMethod} onValueChange={(v) => setPaymentMethod(v as PaymentMethodValue)}>
                  <SelectTrigger className="w-full min-w-0 max-w-full">
                    <SelectValue placeholder="Seleccionar forma de pago" />
                  </SelectTrigger>
                  <SelectContent>
                    {PAYMENT_METHODS.map(method => (
                      <SelectItem key={method.value} value={method.value}>{method.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-2">
                <Label>Notas</Label>
                <Textarea className="w-full min-w-0 max-w-full" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Notas adicionales" />
              </div>

              <div className="flex min-w-0 items-center space-x-2 pt-2">
                <Checkbox 
                  id="hasVAT" 
                  checked={hasVAT} 
                  onCheckedChange={(checked) => setHasVAT(checked as boolean)}
                />
                <Label 
                  htmlFor="hasVAT" 
                  className="min-w-0 text-sm font-normal cursor-pointer"
                >
                  Factura con IVA / A contabilizar
                </Label>
              </div>
              <MissingInvoiceDocumentOption id="missing-invoice" checked={missingInvoiceDocument} hasAttachment={!!imageFile || isProcessingOCR} onCheckedChange={setMissingInvoiceDocument} />
            </div>
            <DialogFooter className="min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
              {!currentBusinessId && (
                <p className="min-w-0 text-sm text-muted-foreground mr-auto">Selecciona un negocio para continuar</p>
              )}
              <Button className="w-full sm:w-auto" variant="outline" onClick={() => setIsDialogOpen(false)}>Cancelar</Button>
              <Button className="w-full sm:w-auto" onClick={handleCreateInvoice} disabled={createInvoice.isPending || !currentBusinessId}>
                {createInvoice.isPending ? "Guardando..." : "Registrar factura"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <Card className="hidden" aria-hidden="true">
        <CardHeader>
          <div><CardTitle>Facturas emitidas</CardTitle><CardDescription>Documentos emitidos por The Spot Central Hostel, Sweet & Salty u Organizus.</CardDescription></div>
          <Dialog open={isIssuedDialogOpen} onOpenChange={setIsIssuedDialogOpen}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
              <DialogHeader><DialogTitle>Registrar factura emitida</DialogTitle><DialogDescription>El archivo se guarda localmente con el prefijo EMITIDA.</DialogDescription></DialogHeader>
              <div className="grid gap-4 py-3">
                <div className="grid gap-2"><Label>Negocio emisor *</Label><Select value={issuedIssuerBusiness} onValueChange={(value) => setIssuedIssuerBusiness(value as IssuerBusiness)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{ISSUER_BUSINESSES.map((business) => <SelectItem key={business} value={business}>{business}</SelectItem>)}</SelectContent></Select></div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2"><div className="grid gap-2"><Label>Cliente / destinatario</Label><Input value={issuedRecipient} onChange={(event) => setIssuedRecipient(event.target.value)} /></div><div className="grid gap-2"><Label>Nº de factura</Label><Input value={issuedInvoiceNumber} onChange={(event) => setIssuedInvoiceNumber(event.target.value)} /></div></div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2"><div className="grid gap-2"><Label>Fecha *</Label><Input type="date" value={issuedInvoiceDate} onChange={(event) => setIssuedInvoiceDate(event.target.value)} /></div><div className="grid gap-2"><Label>Total (€)</Label><Input type="number" step="0.01" value={issuedTotalAmount} onChange={(event) => setIssuedTotalAmount(event.target.value)} /></div></div>
                <div className="grid gap-2"><Label>Archivo</Label><input ref={issuedFileInputRef} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="hidden" onChange={(event) => setIssuedFile(event.target.files?.[0] || null)} /><Button type="button" variant="outline" onClick={() => issuedFileInputRef.current?.click()}><Upload className="mr-2 h-4 w-4" />{issuedFile?.name || "Seleccionar PDF o imagen"}</Button></div>
                <div className="grid gap-2"><Label>Notas</Label><Textarea value={issuedNotes} onChange={(event) => setIssuedNotes(event.target.value)} /></div>
              </div>
              <DialogFooter className="flex-col gap-2 sm:flex-row"><Button className="w-full sm:w-auto" variant="outline" onClick={() => setIsIssuedDialogOpen(false)}>Cancelar</Button><Button className="w-full sm:w-auto" onClick={handleCreateIssuedInvoice} disabled={createIssuedInvoice.isPending}>{createIssuedInvoice.isPending ? "Guardando..." : "Registrar emitida"}</Button></DialogFooter>
            </DialogContent>
          </Dialog>
        </CardHeader>
        <CardContent>{issuedInvoices?.length ? <div className="divide-y rounded-md border">{issuedInvoices.map((invoice) => <div key={invoice.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium">{invoice.issuerBusiness} · {invoice.invoiceNumber || "Sin número"}</p><p className="text-sm text-muted-foreground">{invoice.invoiceDate}{invoice.recipient ? ` · ${invoice.recipient}` : ""}{invoice.totalAmount ? ` · €${invoice.totalAmount}` : ""}</p></div><div className="flex gap-2">{invoice.imageUrl && <Button size="sm" variant="outline" asChild><a href={invoice.imageUrl} target="_blank" rel="noreferrer"><FileDown className="mr-1 h-4 w-4" />Archivo</a></Button>}<Button size="sm" variant="outline" className="text-destructive" onClick={() => { if (confirm("¿Eliminar esta factura emitida?")) deleteIssuedInvoice.mutate({ id: invoice.id }); }}><Trash2 className="h-4 w-4" /></Button></div></div>)}</div> : <p className="py-3 text-sm text-muted-foreground">No hay facturas emitidas en el periodo seleccionado.</p>}</CardContent>
      </Card>

      <input
        ref={dropZoneFileInputRef}
        type="file"
        accept="application/pdf,image/jpeg,image/png,image/webp"
        onChange={handleFileChange}
        className="hidden"
        aria-hidden="true"
      />
      <div
        role="button"
        tabIndex={0}
        aria-label="Seleccionar una factura para analizar"
        onClick={() => dropZoneFileInputRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            dropZoneFileInputRef.current?.click();
          }
        }}
        onDragOver={handleInvoiceDragOver}
        onDragLeave={handleInvoiceDragLeave}
        onDrop={handleInvoiceDrop}
        className={`cursor-pointer rounded-xl border-2 border-dashed px-5 py-6 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${
          isDraggingInvoice
            ? "border-primary bg-primary/10"
            : "border-muted-foreground/30 bg-muted/20 hover:border-primary/60 hover:bg-primary/5"
        }`}
      >
        <div className="flex flex-col items-center justify-center gap-2 text-center sm:flex-row sm:text-left">
          <div className="rounded-full bg-primary/10 p-3 text-primary">
            <UploadCloud className="h-6 w-6" />
          </div>
          <div>
            <p className="font-semibold">Arrastra una factura aquí o haz clic para seleccionarla</p>
            <p className="text-sm text-muted-foreground">
              Acepta PDF, JPG, PNG y WEBP. La IA intentará completar proveedor, fecha, número e importe antes de que confirmes.
            </p>
          </div>
        </div>
      </div>

      {/* Filtros */}
      <div className="flex flex-col sm:flex-row gap-4">
        <div className="flex-1">
          <Select value={invoiceBusinessFilter} onValueChange={(value) => setInvoiceBusinessFilter(value as typeof invoiceBusinessFilter)}>
            <SelectTrigger><SelectValue placeholder="Negocio" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="context">Según selector general</SelectItem>
              <SelectItem value="all">Todos los negocios</SelectItem>
              <SelectItem value="hostel">The Spot Hostel</SelectItem>
              <SelectItem value="tienda">Sweet &amp; Salty</SelectItem>
              {organizusBusiness && <SelectItem value="organizus">Organizus</SelectItem>}
            </SelectContent>
          </Select>
        </div>
        {/* Selector de tipo de filtro */}
        <div className="flex-1">
          <Select value={filterType} onValueChange={setFilterType}>
            <SelectTrigger>
              <SelectValue placeholder="Seleccionar período" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="last30">Últimas 30 facturas</SelectItem>
              <SelectItem value="last3months">Últimos 3 meses</SelectItem>
              <SelectItem value="all">Todas las facturas</SelectItem>
              <SelectItem value="by_month">Por mes específico</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Selector de año (solo si es por mes) */}
        {filterType === "by_month" && (
          <div className="w-full sm:w-32">
            <Select value={selectedYear} onValueChange={setSelectedYear}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {yearOptions.slice().reverse().map(year => (
                  <SelectItem key={year} value={year.toString()}>
                    {year}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {/* Selector de mes (solo si es por mes) */}
        {filterType === "by_month" && (
          <div className="flex-1">
            <Select value={selectedMonth} onValueChange={setSelectedMonth}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="0">Enero</SelectItem>
                <SelectItem value="1">Febrero</SelectItem>
                <SelectItem value="2">Marzo</SelectItem>
                <SelectItem value="3">Abril</SelectItem>
                <SelectItem value="4">Mayo</SelectItem>
                <SelectItem value="5">Junio</SelectItem>
                <SelectItem value="6">Julio</SelectItem>
                <SelectItem value="7">Agosto</SelectItem>
                <SelectItem value="8">Septiembre</SelectItem>
                <SelectItem value="9">Octubre</SelectItem>
                <SelectItem value="10">Noviembre</SelectItem>
                <SelectItem value="11">Diciembre</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input 
          placeholder="Buscar por proveedor, nº de factura o importe..."
          value={searchTerm}
          onChange={e => setSearchTerm(e.target.value)}
          className="pl-10"
        />
      </div>

      {/* Summary */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-lg">Resumen</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">{filteredInvoices.length} facturas</span>
            <span className="text-xl font-bold">Total: €{totals.total.toFixed(2)}</span>
          </div>
        </CardContent>
      </Card>

      {/* Invoices List */}
      {Object.entries(invoicesByMonth).map(([month, monthInvoices]) => (
        <Card key={month}>
          <CardHeader>
            <CardTitle className="text-lg capitalize">{month}</CardTitle>
            <CardDescription>{monthInvoices.length} facturas</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {monthInvoices.map(invoice => (
                <div 
                  key={invoice.id} 
                  className="flex flex-col sm:flex-row sm:items-center justify-between p-3 rounded-lg border hover:bg-muted/50 transition-colors gap-3"
                >
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-md bg-primary/10">
                      <Receipt className="h-4 w-4 text-primary" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="font-medium">{invoice.supplier || "Sin proveedor"}</p>
                        {invoice.imageUrl && (
                          <a 
                            href={invoice.imageUrl} 
                            target="_blank" 
                            rel="noopener noreferrer"
                            className="text-primary hover:text-primary/80 transition-colors"
                            title="Ver archivo de factura"
                          >
                            <FileDown className="h-4 w-4" />
                          </a>
                        )}
                      </div>
                      <div className="flex gap-2 text-xs text-muted-foreground">
                        {invoice.invoiceNumber && <span>#{invoice.invoiceNumber}</span>}
                        {invoice.invoiceDate && <span>{new Date(invoice.invoiceDate + 'T00:00:00').toLocaleDateString('es-ES')}</span>}
                        {invoice.paymentMethod && <span className="text-primary">• {invoice.paymentMethod}</span>}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between sm:justify-start gap-2 sm:gap-3 w-full sm:w-auto">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        checked={invoice.hasVAT}
                        onCheckedChange={(checked) => {
                          updateInvoice.mutate({ id: invoice.id, hasVAT: !!checked });
                        }}
                      />
                      <span className="text-xs text-muted-foreground">
                        IVA
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Checkbox
                        checked={invoice.isScanned || !!invoice.imageUrl}
                        onCheckedChange={(checked) => {
                          updateInvoice.mutate({ id: invoice.id, isScanned: !!checked });
                        }}
                        disabled={!!invoice.imageUrl}
                      />
                      <span className="text-xs text-muted-foreground">
                        Escaneada
                      </span>
                    </div>
                    <div className="text-right ml-auto">
                      <p className="font-bold">€{parseFloat(invoice.totalAmount || "0").toFixed(2)}</p>
                    </div>
                    <div className="flex gap-1">
                      {!invoice.imageUrl && (
                        <Button 
                          variant="ghost" 
                          size="icon" 
                          onClick={() => {
                            const input = document.createElement('input');
                            input.type = 'file';
                            input.accept = 'image/*,application/pdf';
                            input.onchange = async (e) => {
                              const file = (e.target as HTMLInputElement).files?.[0];
                              if (!file) return;
                              
                              const reader = new FileReader();
                              reader.onload = async () => {
                                const base64 = reader.result as string;
                                const fileData = base64.split(',')[1];
                                const fileExtension = file.name.split('.').pop();
                                
                                try {
                                  // Generar nombre de archivo con formato
                                  const invoiceDate = invoice.invoiceDate || new Date().toISOString().split('T')[0];
                                  const date = new Date(invoiceDate + 'T00:00:00');
                                  const quarter = Math.ceil((date.getMonth() + 1) / 3);
                                  const year = date.getFullYear();
                                  // Formato DDMMAA (día-mes-año)
                                  const [yearStr, month, day] = invoiceDate.split('-');
                                  const dateStr = `${day}${month}${yearStr.slice(2)}`;
                                  const supplierName = invoice.supplier || 'Sin_Proveedor';
                                  const formattedFileName = `${supplierName} - ${quarter}T ${year} - ${dateStr}.${fileExtension}`;
                                  
                                  const uploadResult = await uploadFile.mutateAsync({
                                    fileData,
                                    fileName: formattedFileName,
                                    contentType: file.type,
                                    hasVAT: invoice.hasVAT,
                                  });
                                  
                                  await updateInvoice.mutateAsync({ 
                                    id: invoice.id, 
                                    imageUrl: uploadResult.url, 
                                    imageKey: uploadResult.key,
                                    resendEmail: true 
                                  });
                                  toast.success('Documento subido y email reenviado');
                                } catch (error) {
                                  console.error('Error al subir documento:', error);
                                  toast.error('Error al subir documento');
                                }
                              };
                              reader.readAsDataURL(file);
                            };
                            input.click();
                          }}
                          title="Subir documento"
                        >
                          <Upload className="h-4 w-4 text-blue-600" />
                        </Button>
                      )}
                      <Button variant="ghost" size="icon" onClick={() => openEditDialog(invoice)}>
                        <Edit2 className="h-4 w-4" />
                      </Button>
                      <Button 
                        variant="ghost" 
                        size="icon" 
                        onClick={() => {
                          if (confirm('¿Estás seguro de que quieres eliminar esta factura?')) {
                            deleteMutation.mutate({ id: invoice.id });
                          }
                        }}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ))}

      {filteredInvoices.length === 0 && (
        <Card>
          <CardContent className="py-8 text-center text-muted-foreground">
            <Receipt className="h-12 w-12 mx-auto mb-3 opacity-20" />
            <p>No hay facturas registradas</p>
            <Button variant="link" onClick={() => setIsDialogOpen(true)}>
              Añadir la primera
            </Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Facturas emitidas</CardTitle>
          <CardDescription>Documentos emitidos filtrados por período, negocio y búsqueda actual.</CardDescription>
        </CardHeader>
        <CardContent>{filteredIssuedInvoices.length ? <div className="divide-y rounded-md border">{filteredIssuedInvoices.map((invoice) => <div key={invoice.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium">{invoice.issuerBusiness} · {invoice.invoiceNumber || "Sin número"}</p><p className="text-sm text-muted-foreground">{invoice.invoiceDate}{invoice.recipient ? ` · ${invoice.recipient}` : ""}{invoice.totalAmount ? ` · €${invoice.totalAmount}` : ""}</p></div><div className="flex gap-2">{invoice.imageUrl && <Button size="sm" variant="outline" asChild><a href={invoice.imageUrl} target="_blank" rel="noreferrer"><FileDown className="mr-1 h-4 w-4" />Archivo</a></Button>}<Button size="sm" variant="outline" className="text-destructive" onClick={() => { if (confirm("¿Eliminar esta factura emitida?")) deleteIssuedInvoice.mutate({ id: invoice.id }); }}><Trash2 className="h-4 w-4" /></Button></div></div>)}</div> : <p className="py-3 text-sm text-muted-foreground">No hay facturas emitidas que coincidan con los filtros actuales.</p>}</CardContent>
      </Card>

      {/* Edit Dialog */}
      <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Editar factura</DialogTitle>
            <DialogDescription>Modifica los datos de la factura</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label>Proveedor *</Label>
                <Input value={editSupplier} onChange={e => setEditSupplier(e.target.value)} placeholder="Proveedor" />
              </div>
              <div className="grid gap-2">
                <Label>Nº Factura</Label>
                <Input value={editInvoiceNumber} onChange={e => setEditInvoiceNumber(e.target.value)} placeholder="Número" />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label>Fecha</Label>
                <Input type="date" value={editInvoiceDate} onChange={e => setEditInvoiceDate(e.target.value)} />
              </div>
              <div className="grid gap-2">
                <Label>Total (€)</Label>
                <Input type="number" step="0.01" value={editTotalAmount} onChange={e => setEditTotalAmount(e.target.value)} placeholder="0.00" />
              </div>
            </div>
            <div className="grid gap-2">
              <Label>Forma de pago</Label>
              <Select value={editPaymentMethod} onValueChange={(v) => setEditPaymentMethod(v as PaymentMethodValue)}>
                <SelectTrigger>
                  <SelectValue placeholder="Seleccionar" />
                </SelectTrigger>
                <SelectContent>
                  {PAYMENT_METHODS.map(method => (
                    <SelectItem key={method.value} value={method.value}>{method.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label>Notas</Label>
              <Textarea value={editNotes} onChange={e => setEditNotes(e.target.value)} placeholder="Notas" />
            </div>
            {selectedInvoice?.imageUrl && (
              <div className="grid gap-2">
                <Label>Archivo adjunto</Label>
                <div className="flex items-center gap-2">
                  <a 
                    href={selectedInvoice.imageUrl} 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="text-sm text-primary hover:underline flex items-center gap-1"
                  >
                    <FileDown className="h-4 w-4" />
                    Ver archivo actual
                  </a>
                  <Button 
                    variant="outline" 
                    size="sm"
                    onClick={() => {
                      const input = document.createElement('input');
                      input.type = 'file';
                      input.accept = 'image/*,application/pdf';
                      input.onchange = async (e) => {
                        const file = (e.target as HTMLInputElement).files?.[0];
                        if (!file) return;
                        
                        const reader = new FileReader();
                        reader.onload = async () => {
                          const base64 = reader.result as string;
                          const fileData = base64.split(',')[1];
                          const fileExtension = file.name.split('.').pop();
                          
                          try {
                            // Generar nombre de archivo con formato
                            const invoiceDate = selectedInvoice.invoiceDate || new Date().toISOString().split('T')[0];
                            const date = new Date(invoiceDate + 'T00:00:00');
                            const quarter = Math.ceil((date.getMonth() + 1) / 3);
                            const year = date.getFullYear();
                            // Formato DDMMAA (día-mes-año)
                            const [yearStr, month, day] = invoiceDate.split('-');
                            const dateStr = `${day}${month}${yearStr.slice(2)}`;
                            const supplierName = selectedInvoice.supplier || 'Sin_Proveedor';
                            const formattedFileName = `${supplierName} - ${quarter}T ${year} - ${dateStr}.${fileExtension}`;
                            
                            const uploadResult = await uploadFile.mutateAsync({
                              fileData,
                              fileName: formattedFileName,
                              contentType: file.type,
                              hasVAT: selectedInvoice.hasVAT,
                            });
                            
                            await updateInvoice.mutateAsync({
                              id: selectedInvoice.id, 
                              imageUrl: uploadResult.url, 
                              imageKey: uploadResult.key,
                              resendEmail: true 
                            });
                            
                            toast.success('Archivo reemplazado y email reenviado');
                          } catch (error) {
                            console.error('Error al reemplazar archivo:', error);
                            toast.error('Error al reemplazar el archivo');
                          }
                        };
                        reader.readAsDataURL(file);
                      };
                      input.click();
                    }}
                  >
                    <Upload className="h-4 w-4 mr-1" />
                    Reemplazar archivo
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Al confirmar un archivo nuevo, el adjunto anterior se elimina del servidor.
                </p>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsEditDialogOpen(false)}>Cancelar</Button>
            <Button onClick={handleUpdateInvoice} disabled={updateInvoice.isPending}>
              {updateInvoice.isPending ? "Guardando..." : "Guardar cambios"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
