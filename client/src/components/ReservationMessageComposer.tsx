import { useEffect, useId, useRef, useState } from "react";
import {
  ClipboardCopy,
  Loader2,
  Mail,
  MessageCircle,
  RefreshCw,
  Send,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type Purpose = "early" | "access" | "manual" | "direct";
type Language = "es" | "en";
type Channel = "email" | "whatsapp" | "copy";
type MessageDraft = {
  flowId: number;
  subject: string;
  text: string;
  checkinUrl: string | null;
  guestEmail: string;
  guestPhone: string;
  purpose: Purpose;
  language: Language;
  requiresPayment: boolean;
  amountCents: number;
  sandbox: boolean;
};
type Props = {
  externalReservationId: number;
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  amountPending: string | null;
  onChanged: () => void;
};
const purposeLabels: Record<Purpose, string> = {
  early: "Pre-check-in · Agilizar la llegada",
  access: "Check-in · Códigos al finalizar",
  manual: "Check-in · Sin códigos, entrega manual",
  direct: "Códigos directos · Sin formulario",
};
const purposeDescriptions: Record<Purpose, string> = {
  early:
    "Recoge los datos antes de la llegada. No revela habitación, planta ni códigos; es obligatorio presentar el documento físico original en recepción.",
  access:
    "Para llegadas con recepción cerrada: entrega los códigos únicamente después de completar todos los huéspedes y verificar el pago, si se exige.",
  manual:
    "El huésped completa el check-in online. Recepción facilita los códigos manualmente después; no es un pre-check-in.",
  direct:
    "Envía directamente las instrucciones y códigos de acceso, sin formulario ni paso de pago previo.",
};
const selectClass =
  "flex min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const euros = (cents: number) =>
  new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(
    cents / 100
  );
const initialAmount = (amount: string | null) => {
  const parsed = Number((amount || "").replace(",", "."));
  return Number.isFinite(parsed) && parsed > 0 ? parsed.toFixed(2) : "";
};
const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

/** Clipboard failures must never report a successful copy. */
export async function copyReservationMessage(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Permission denied or insecure context: use the local selection fallback.
  }
  const previousFocus = document.activeElement;
  const selection = document.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) =>
        selection.getRangeAt(index).cloneRange()
      )
    : [];
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  try {
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    if (!document.execCommand("copy"))
      throw new Error(
        "No se pudo copiar. Selecciona el texto del borrador y cópialo manualmente."
      );
  } finally {
    textarea.remove();
    if (previousFocus instanceof HTMLElement) previousFocus.focus();
    if (selection) {
      selection.removeAllRanges();
      ranges.forEach(range => selection.addRange(range));
    }
  }
}

function generationId(): string {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, value =>
    value.toString(16).padStart(2, "0")
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function ReservationMessageComposer(props: Props) {
  // A different reservation gets a completely fresh draft, confirmation and request id.
  return (
    <ComposerForReservation key={props.externalReservationId} {...props} />
  );
}

function ComposerForReservation({
  externalReservationId,
  guestName,
  guestEmail,
  guestPhone,
  amountPending,
  onChanged,
}: Props) {
  const id = useId();
  const [language, setLanguage] = useState<Language>("es");
  const [purpose, setPurpose] = useState<Purpose>("early");
  const [channel, setChannel] = useState<Channel>("email");
  const [requiresPayment, setRequiresPayment] = useState(false);
  const [amount, setAmount] = useState(() => initialAmount(amountPending));
  const [allowTestCloudbeds, setAllowTestCloudbeds] = useState(false);
  const [draft, setDraft] = useState<MessageDraft | null>(null);
  const [invalidated, setInvalidated] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [preparedWhatsAppUrl, setPreparedWhatsAppUrl] = useState<string | null>(
    null
  );
  const [retryingFlow, setRetryingFlow] = useState<number | null>(null);
  const requestId = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const status = trpc.checkin.messages.status.useQuery(
    { externalReservationId },
    { retry: false }
  );
  const prepare = trpc.checkin.messages.prepare.useMutation();
  const sendEmail = trpc.checkin.messages.sendEmail.useMutation();
  const prepareWhatsApp = trpc.checkin.messages.prepareWhatsApp.useMutation();
  const retrySync = trpc.checkin.messages.retrySync.useMutation();
  const busy =
    prepare.isPending || sendEmail.isPending || prepareWhatsApp.isPending;
  const hasForm = purpose !== "direct";
  const paymentEnabled = hasForm && requiresPayment;

  const invalidateDraft = () => {
    if (draft || requestId.current) setInvalidated(true);
    setDraft(null);
    setConfirmEmail(false);
    setPreparedWhatsAppUrl(null);
    setActionError(null);
    requestId.current = null;
  };
  const changed = () => {
    if (!mounted.current) return;
    void status.refetch();
    onChanged();
  };
  const fail = (error: unknown, fallback: string) => {
    if (!mounted.current) return;
    const message = errorMessage(error, fallback);
    setActionError(message);
    toast.error(message);
  };
  const generate = async () => {
    if (busy || draft || status.isError || !status.data) return;
    const normalizedAmount = amount.trim().replace(",", ".");
    if (
      paymentEnabled &&
      (!/^\d+(?:\.\d{1,2})?$/.test(normalizedAmount) ||
        Number(normalizedAmount) <= 0)
    ) {
      return fail(
        new Error(
          "Indica un importe en euros superior a 0, con un máximo de dos decimales."
        ),
        "Importe no válido"
      );
    }
    if (paymentEnabled && !status.data.sumupConfigured)
      return fail(
        new Error(
          "SumUp no está configurado. No se puede generar una invitación con pago previo."
        ),
        "SumUp no disponible"
      );
    setActionError(null);
    // Retain this UUID on an uncertain/failed response; changing channel never changes it.
    requestId.current ||= generationId();
    try {
      const result = await prepare.mutateAsync({
        externalReservationId,
        purpose,
        language,
        requiresPayment: paymentEnabled,
        amount: paymentEnabled ? normalizedAmount : "0",
        allowTestCloudbeds: paymentEnabled && allowTestCloudbeds,
        requestId: requestId.current,
      });
      if (!mounted.current) return;
      setDraft(result);
      setInvalidated(false);
      toast.success("Borrador generado. Revisa el texto antes de enviarlo.");
      changed();
    } catch (error) {
      fail(error, "No se pudo generar el mensaje");
    }
  };
  const deliverEmail = async () => {
    if (!draft || busy || !confirmEmail) return;
    setActionError(null);
    try {
      await sendEmail.mutateAsync({
        flowId: draft.flowId,
        subject: draft.subject,
        text: draft.text,
      });
      if (!mounted.current) return;
      setConfirmEmail(false);
      toast.success("Correo enviado");
      changed();
    } catch (error) {
      fail(error, "No se pudo enviar el correo");
    }
  };
  const openWhatsApp = async () => {
    if (!draft || busy || !draft.text.trim()) return;
    // Reserve a tab during the click to avoid popup blocking after the mutation.
    const tab = globalThis.window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    setActionError(null);
    try {
      const result = await prepareWhatsApp.mutateAsync({
        flowId: draft.flowId,
        text: draft.text,
      });
      if (!mounted.current) {
        tab?.close();
        return;
      }
      const phone = result.phone.replace(/\D/g, "");
      if (!phone)
        throw new Error(
          "La reserva no tiene un teléfono válido para WhatsApp."
        );
      const url = `https://wa.me/${phone}?text=${encodeURIComponent(result.message)}`;
      setPreparedWhatsAppUrl(url);
      if (tab && !tab.closed) tab.location.replace(url);
      toast.info(
        tab
          ? "WhatsApp preparado; confirma el envío en WhatsApp. No consta como enviado."
          : "Borrador preparado. Usa el enlace para abrir WhatsApp; no consta como enviado."
      );
      changed();
    } catch (error) {
      tab?.close();
      fail(error, "No se pudo preparar WhatsApp");
    }
  };
  const copy = async () => {
    if (!draft || !draft.text.trim()) return;
    setActionError(null);
    try {
      await copyReservationMessage(draft.text);
      if (mounted.current)
        toast.success("Mensaje copiado. Copiar no registra un envío.");
    } catch (error) {
      fail(
        error,
        "No se pudo copiar; puedes seleccionar el texto y copiarlo manualmente."
      );
    }
  };
  const reconcile = async (flowId: number) => {
    if (retryingFlow !== null) return;
    setRetryingFlow(flowId);
    setActionError(null);
    try {
      const result = await retrySync.mutateAsync({ flowId });
      if (!mounted.current) return;
      if (["pending", "review"].includes(result.cloudbedsStatus))
        toast.warning(
          result.syncNote || "La conciliación sigue pendiente de revisión."
        );
      else
        toast.success(
          "Estado de conciliación actualizado. No se ha repetido el cobro."
        );
      changed();
    } catch (error) {
      fail(error, "No se pudo reintentar la conciliación");
    } finally {
      if (mounted.current) setRetryingFlow(null);
    }
  };
  const emailAddress = draft?.guestEmail || guestEmail;
  const phone = draft?.guestPhone || guestPhone;
  const canDeliver = Boolean(draft?.text.trim()) && !busy && !status.isError;

  return (
    <section className="min-w-0 space-y-4 rounded-xl border p-3 sm:p-4">
      <div>
        <h3 className="font-semibold">Check-in y mensajería</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Un único borrador para {guestName || "el huésped"}. Cambiar de canal
          conserva el mismo enlace y tus cambios de texto.
        </p>
      </div>
      {status.isLoading && (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Loader2 className="h-4 w-4 animate-spin" />
          Consultando mensajes y configuración…
        </p>
      )}
      {status.isError && (
        <div
          role="alert"
          className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"
        >
          <p className="font-semibold">Mensajería no disponible</p>
          <p className="break-words">{status.error.message}</p>
          <p>
            No se puede comprobar el historial ni generar mensajes. Si el aviso
            indica tablas ausentes, administración debe aplicar el SQL de esta
            mejora; no significa que no haya mensajes.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={status.isFetching}
            onClick={() => void status.refetch()}
          >
            Volver a comprobar
          </Button>
        </div>
      )}
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <div className="rounded-lg border border-sky-200 bg-sky-50/50 p-3">
          <p
            id={`${id}-language`}
            className="mb-2 text-xs font-semibold uppercase tracking-wide text-sky-900"
          >
            Idioma del mensaje / Message language
          </p>
          <div
            role="group"
            aria-labelledby={`${id}-language`}
            className="grid grid-cols-2 gap-2"
          >
            {(["es", "en"] as const).map(value => (
              <Button
                key={value}
                type="button"
                aria-pressed={language === value}
                variant={language === value ? "default" : "outline"}
                className="min-h-11 px-2 text-xs sm:text-sm"
                onClick={() => {
                  if (value !== language) {
                    invalidateDraft();
                    setLanguage(value);
                  }
                }}
              >
                {value === "es" ? "ES · Español" : "EN · English"}
              </Button>
            ))}
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-purpose`}>Finalidad</Label>
          <select
            id={`${id}-purpose`}
            className={selectClass}
            value={purpose}
            onChange={event => {
              invalidateDraft();
              const nextPurpose = event.target.value as Purpose;
              setPurpose(nextPurpose);
              if (nextPurpose === "direct") {
                setRequiresPayment(false);
                setAllowTestCloudbeds(false);
              }
            }}
          >
            {Object.entries(purposeLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <p className="text-xs leading-5 text-muted-foreground">
            {purposeDescriptions[purpose]}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-channel`}>Canal</Label>
          <select
            id={`${id}-channel`}
            className={selectClass}
            value={channel}
            onChange={event => {
              setChannel(event.target.value as Channel);
              setConfirmEmail(false);
            }}
          >
            <option value="email">Email</option>
            <option value="whatsapp">WhatsApp · Preparar borrador</option>
            <option value="copy">Copiar mensaje</option>
          </select>
        </div>
        {hasForm && (
          <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
            <div className="flex items-start gap-2">
              <Checkbox
                id={`${id}-payment`}
                checked={requiresPayment}
                onCheckedChange={value => {
                  invalidateDraft();
                  setRequiresPayment(value === true);
                  if (value !== true) setAllowTestCloudbeds(false);
                }}
              />
              <Label htmlFor={`${id}-payment`} className="leading-5">
                Exigir pago previo antes del formulario
              </Label>
            </div>
            {requiresPayment && (
              <>
                <div className="space-y-2">
                  <Label htmlFor={`${id}-amount`}>Importe a pagar (€)</Label>
                  <Input
                    id={`${id}-amount`}
                    className="min-h-11"
                    inputMode="decimal"
                    value={amount}
                    placeholder="0,00"
                    onChange={event => {
                      invalidateDraft();
                      setAmount(event.target.value);
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    Precargado con el saldo pendiente de la reserva; puedes
                    editarlo. El servidor verificará el pago en SumUp.
                  </p>
                </div>
                {status.data && !status.data.sumupConfigured && (
                  <p role="alert" className="text-sm text-amber-800">
                    SumUp no está configurado. No se puede generar una
                    invitación con pago previo.
                  </p>
                )}
                <div className="flex items-start gap-2">
                  <Checkbox
                    id={`${id}-sandbox`}
                    checked={allowTestCloudbeds}
                    onCheckedChange={value => {
                      invalidateDraft();
                      setAllowTestCloudbeds(value === true);
                    }}
                  />
                  <Label htmlFor={`${id}-sandbox`} className="leading-5">
                    Reserva ficticia: permitir registrar pago de prueba en
                    Cloudbeds
                  </Label>
                </div>
                <p className="text-xs leading-5 text-muted-foreground">
                  Desactivado por defecto. Márcalo solo para una reserva
                  ficticia autorizada: un pago simulado puede crear un
                  movimiento en Cloudbeds. Sin esta autorización, los pagos de
                  prueba no se trasladan a Cloudbeds.
                </p>
              </>
            )}
          </div>
        )}
      </fieldset>
      {invalidated && !draft && (
        <p
          role="status"
          className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950"
        >
          La configuración cambió. El borrador anterior ya no puede enviarse:
          pulsa Generar para crear uno con las nuevas opciones.
        </p>
      )}
      {!draft && (
        <Button
          type="button"
          className="min-h-11 w-full sm:w-auto"
          disabled={
            busy ||
            !status.data ||
            status.isError ||
            (paymentEnabled && !status.data.sumupConfigured)
          }
          onClick={() => void generate()}
        >
          {prepare.isPending && (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          )}
          {prepare.isPending ? "Generando…" : "Generar borrador"}
        </Button>
      )}
      {draft && (
        <div className="min-w-0 space-y-4 rounded-lg border bg-muted/20 p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-medium">Borrador editable</h4>
            <Badge variant="outline">
              Flujo #{draft.flowId} · {draft.language.toUpperCase()}
            </Badge>
            {draft.requiresPayment && (
              <Badge variant="outline">
                Pago previo: {euros(draft.amountCents)}
              </Badge>
            )}
            {draft.sandbox && draft.requiresPayment && (
              <Badge variant="outline">Pago de prueba</Badge>
            )}
          </div>
          {channel === "email" && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-subject`}>Asunto</Label>
              <Input
                id={`${id}-subject`}
                disabled={busy}
                value={draft.subject}
                onChange={event =>
                  setDraft(current =>
                    current ? { ...current, subject: event.target.value } : null
                  )
                }
              />
              <p className="break-all text-xs text-muted-foreground">
                Destinatario: {emailAddress || "Sin correo en la reserva"}
              </p>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor={`${id}-text`}>Mensaje</Label>
            <Textarea
              id={`${id}-text`}
              className="min-h-52"
              disabled={busy}
              value={draft.text}
              onChange={event => {
                setPreparedWhatsAppUrl(null);
                setDraft(current =>
                  current ? { ...current, text: event.target.value } : null
                );
              }}
            />
          </div>
          {channel === "whatsapp" && (
            <p className="break-words text-xs text-muted-foreground">
              Teléfono: {phone || "Sin teléfono en la reserva"}. Abrir WhatsApp
              no confirma ni registra un envío.
            </p>
          )}
          {preparedWhatsAppUrl && channel === "whatsapp" && (
            <a
              className="block text-sm font-medium text-sky-700 underline"
              href={preparedWhatsAppUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Abrir el borrador preparado en WhatsApp
            </a>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={invalidateDraft}
            >
              Descartar borrador
            </Button>
            {channel === "email" ? (
              <Button
                type="button"
                disabled={!canDeliver || !emailAddress || !draft.subject.trim()}
                onClick={() => setConfirmEmail(true)}
              >
                <Mail className="mr-2 h-4 w-4" />
                Revisar envío por email
              </Button>
            ) : channel === "whatsapp" ? (
              <Button
                type="button"
                disabled={!canDeliver || !phone}
                onClick={() => void openWhatsApp()}
              >
                {prepareWhatsApp.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <MessageCircle className="mr-2 h-4 w-4" />
                )}
                Preparar WhatsApp
              </Button>
            ) : (
              <Button
                type="button"
                disabled={!canDeliver}
                onClick={() => void copy()}
              >
                <ClipboardCopy className="mr-2 h-4 w-4" />
                Copiar mensaje
              </Button>
            )}
          </div>
        </div>
      )}
      {actionError && (
        <p
          role="alert"
          className="break-words rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900"
        >
          {actionError}
        </p>
      )}
      <section
        className="min-w-0 space-y-3 border-t pt-4"
        aria-label="Historial de mensajes"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-semibold">Historial de mensajes y pagos</h4>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={status.isFetching}
            onClick={() => void status.refetch()}
          >
            <RefreshCw
              className={`mr-2 h-4 w-4 ${status.isFetching ? "animate-spin" : ""}`}
            />
            Actualizar
          </Button>
        </div>
        {!status.isError &&
          status.data &&
          (status.data.flows.length ? (
            <div className="space-y-3">
              {status.data.flows.map(flow => (
                <article
                  key={flow.id}
                  className="min-w-0 space-y-2 rounded-lg border p-3 text-sm"
                >
                  <p className="font-medium">
                    {purposeLabels[flow.purpose]}{" "}
                    <span className="text-xs text-muted-foreground">
                      · {flow.language.toUpperCase()} · #{flow.id}
                    </span>
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Badge variant="outline">Generado</Badge>
                    {flow.sentAt ? (
                      <Badge className="bg-sky-100 text-sky-900 hover:bg-sky-100">
                        Enviado por email ·{" "}
                        {new Date(flow.sentAt).toLocaleString("es-ES")}
                      </Badge>
                    ) : (
                      <Badge variant="secondary">Sin envío confirmado</Badge>
                    )}
                    <Badge variant={flow.completed ? "default" : "outline"}>
                      {flow.completed
                        ? "Registro completado"
                        : flow.purpose === "direct"
                          ? "Sin formulario"
                          : "Registro pendiente"}
                    </Badge>
                    <Badge variant="outline">
                      {flow.requiresPayment
                        ? `${flow.paymentStatus === "paid" ? "Pago confirmado" : flow.paymentStatus === "pending" ? "Pago pendiente" : "Pago no iniciado"} · ${euros(flow.amountCents)}`
                        : "Sin pago previo"}
                    </Badge>
                  </div>
                  <p className="break-words text-xs text-muted-foreground">
                    Conciliación Cloudbeds:{" "}
                    <strong>
                      {(
                        {
                          pending: "Pendiente",
                          review: "Requiere revisión",
                          synced: "Registrado",
                          recorded: "Registrado",
                          skipped: "No se registra",
                          none: "No aplica",
                        } as Record<string, string>
                      )[flow.cloudbedsStatus] || flow.cloudbedsStatus}
                    </strong>
                    {flow.syncNote ? ` · ${flow.syncNote}` : ""}
                  </p>
                  {["pending", "review"].includes(flow.cloudbedsStatus) && (
                    <div className="space-y-2">
                      <p className="text-xs text-muted-foreground">
                        Reintentar comprueba y concilia el movimiento en
                        Cloudbeds. No repite el cobro ni solicita otro pago al
                        huésped.
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-auto min-h-9 whitespace-normal text-left"
                        disabled={retryingFlow !== null}
                        onClick={() => void reconcile(flow.id)}
                      >
                        {retryingFlow === flow.id && (
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        )}
                        Reintentar conciliación
                      </Button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Todavía no hay flujos nuevos generados para esta reserva. Las
              invitaciones anteriores se muestran por separado.
            </p>
          ))}
        <p className="text-xs leading-5 text-muted-foreground">
          Generado, enviado y completado son estados distintos. Copiar o
          preparar WhatsApp no se considera envío confirmado. Un error de
          conciliación no anula un pago confirmado.
        </p>
      </section>
      <AlertDialog
        open={confirmEmail && Boolean(draft)}
        onOpenChange={open => {
          if (!sendEmail.isPending) setConfirmEmail(open);
        }}
      >
        <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>Confirmar envío por email</AlertDialogTitle>
            <AlertDialogDescription>
              Se enviará el borrador editado a {guestName || "este huésped"} (
              {emailAddress}). Se utilizará el flujo #{draft?.flowId} ya
              generado, sin crear otro enlace.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="break-words text-sm">
            <strong>Asunto:</strong> {draft?.subject}
          </p>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sendEmail.isPending}>
              Cancelar
            </AlertDialogCancel>
            <Button
              type="button"
              disabled={sendEmail.isPending || !canDeliver}
              onClick={() => void deliverEmail()}
            >
              {sendEmail.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Send className="mr-2 h-4 w-4" />
              )}
              Confirmar y enviar
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
