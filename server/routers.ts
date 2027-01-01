import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { costcoRouter } from "./costcoRouter";
import { revenueManagementRouter } from "./revenueManagementRouter";
import { reservationMessageFlowRouter } from "./reservationMessageFlowRouter";
import { onlineMessagePolicy } from "./reservationMessageFlows";
import {
  publicProcedure,
  protectedProcedure,
  router,
  tabletProcedure,
} from "./_core/trpc";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { randomBytes } from "node:crypto";
import * as db from "./db";
import { canBeScheduled } from "../shared/shiftEligibility";
import { defaultGuestsForRoomType } from "../shared/roomCapacity";
import {
  canAccessOnlineGuide,
  dayAfter,
  effectiveGuideExpiry,
} from "@shared/onlineGuideAccess";
import { normalizeDateOnly } from "@shared/checkinDateInput";
import {
  hasInvitationEmail,
  onlineGuestToken,
} from "../shared/onlineCheckinGuests";
import {
  checkoutNotificationContent,
  shouldCreateCheckoutNotification,
} from "../shared/roomCheckoutNotifications";
import {
  normalizedDocumentSupport,
  requiresDocumentSupport,
} from "../shared/documentSupport";
import {
  aggregateLoyverseReceiptsByOperationalDay,
  loyverseReceiptDate,
} from "../shared/loyverseDailyCash";
import {
  currentLoyverseOperationalDate,
  madridDateParts,
} from "../shared/provisionalExternalCash";
import { hostelForecastReferenceDate } from "../shared/hostelForecastMonth";
import { isValidStoreBusinessDate } from "../shared/storeDailyStats";
import { fetchStoreDailyStats } from "./storeDailyStats";
import { fetchBocatasPreviousWeekSales } from "./bocatasWeeklySales";
import { fetchCloudbedsMonthlyForecast } from "./cloudbedsMonthlyForecast";
import { getStoreSalesHistory, syncStoreSalesHistory, exportStoreSalesHistoryCsv } from "./storeSalesHistory";
import { isAllowedDocumentType } from "../shared/countries";
import { isBirthDateAtLeastOneYearAgo } from "../shared/guestAge";
import { findAccessCodeForRoom } from "../shared/accessCodes";
import { invoiceAttachmentFileName } from "../shared/invoiceUpload";
import { saveMissingInvoiceAttachment } from "./missingInvoiceAttachment";
import { resolveGuestRoomAssignment } from "../shared/guestRoomAssignment";
import { reservationReleasesAssignedRoom } from "../shared/reservationStatus";
import { compareCashByDate } from "../shared/externalCashComparison";
import {
  fetchLoyverseReceipts,
  getLoyverseOperationalWindow,
} from "./loyverseReceipts";
import { fetchLoyverseInventory } from "./loyverseInventory";
import {
  deleteInvoiceWithLocalAttachment,
  deleteLocalInvoiceAttachment,
} from "./localInvoiceAttachments";
import {
  aggregateCloudbedsPaymentsByOperationalDay,
  fetchCloudbedsReservationPayments,
  fetchCloudbedsTransactions,
  getCloudbedsDashboardPayments,
  getCloudbedsBookingPrepayment,
} from "./cloudbedsTransactions";
import {
  fetchCloudbedsUpcomingReservations,
  getMadridCalendarDatesFrom,
  getNextMadridCalendarDates,
  type CloudbedsReservationFieldDiagnostics,
} from "./cloudbedsUpcomingReservations";
import {
  fetchCloudbedsPaymentMethods,
  fetchCloudbedsReservationSnapshot,
  recordCloudbedsReservationPayment,
  updateCloudbedsReservationStatus,
} from "./cloudbedsReservationActions";
import {
  createCloudbedsFiscalDocument,
  downloadCloudbedsFiscalDocument,
  fetchCloudbedsFiscalDocuments,
  fetchCloudbedsFiscalTransactions,
} from "./cloudbedsFiscalDocuments";
import { fetchCloudbedsAvailability, updateCloudbedsRate } from "./cloudbedsAvailability";
import {
  createCloudbedsManualReservation,
  cloudbedsReservationPaymentCategory,
  fetchCloudbedsBookableRoomTypes,
  fetchCloudbedsReservationSources,
} from "./cloudbedsManualReservations";
import type { ExternalUpcomingReservation } from "../drizzle/schema";
import {
  buildConfiguredReservationWelcome,
  buildConfiguredOnlineCheckinEmail,
  buildConfiguredReservationWhatsApp,
  configuredReservationTemplate,
  buildEditedReservationEmail,
  buildOnlineCheckinInvitation,
  buildReservationWelcomeEmail,
  buildReservationWhatsAppMessage,
  type ReservationMessageLanguage,
} from "./reservationMessaging";

// Admin-only procedure
const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Solo administradores pueden realizar esta acción",
    });
  }
  return next({ ctx });
});

// Housekeeping procedure (admin, user, or housekeeping role)
const housekeepingProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (
    ctx.user.role !== "housekeeping" &&
    ctx.user.role !== "admin" &&
    ctx.user.role !== "user"
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tienes permisos para acceder a esta sección",
    });
  }
  return next({ ctx });
});

const publicCheckinDate = z
  .string()
  .trim()
  .transform(value => normalizeDateOnly(value) || value)
  .refine(value => /^\d{4}-\d{2}-\d{2}$/.test(value), {
    message: "Indica una fecha válida",
  });

function getMadridStayDates() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(
    parts
      .filter(part => part.type !== "literal")
      .map(part => [part.type, part.value])
  );
  const date = new Date(
    Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day))
  );
  const format = (value: Date) => value.toISOString().slice(0, 10);
  return {
    checkInDate: format(date),
    checkOutDate: format(new Date(date.getTime() + 86_400_000)),
  };
}

function assertRequiredDocumentSupport(
  documentType: string | null | undefined,
  nationality: string | null | undefined,
  support: string | null | undefined
) {
  if (!isAllowedDocumentType(nationality, documentType)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "El tipo de documento no está permitido para la nacionalidad indicada",
    });
  }
  if (
    requiresDocumentSupport(documentType, nationality) &&
    !normalizedDocumentSupport(documentType, nationality, support)
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "El número de soporte es obligatorio para DNI/NIF y NIE europeo",
    });
  }
}

function assertAllowedGuestBirthDate(birthDate: string | null | undefined) {
  if (birthDate && !isBirthDateAtLeastOneYearAgo(birthDate)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "La fecha de nacimiento debe ser válida y tener al menos un año de antigüedad.",
    });
  }
}

function externalReservationOrigin(
  source: string | null
):
  | "Walk In"
  | "Booking.com"
  | "Airbnb"
  | "Expedia"
  | "Website"
  | "Phone"
  | "Email"
  | "Other" {
  const normalized = source?.toLowerCase() || "";
  if (normalized.includes("booking")) return "Booking.com";
  if (normalized.includes("airbnb")) return "Airbnb";
  if (normalized.includes("expedia")) return "Expedia";
  if (normalized.includes("phone") || normalized.includes("teléfono"))
    return "Phone";
  if (normalized.includes("email") || normalized.includes("mail"))
    return "Email";
  if (normalized.includes("walk")) return "Walk In";
  if (normalized.includes("website") || normalized.includes("web"))
    return "Website";
  return "Other";
}

function externalReservationGuestName(name: string | null) {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts.shift() || null,
    lastName: parts.join(" ") || null,
  };
}

function requestOrigin(req: any) {
  const configured = process.env.PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/$/, "");
  const forwardedHost = req.header?.("x-forwarded-host");
  const host = (
    typeof forwardedHost === "string"
      ? forwardedHost.split(",")[0]
      : req.header?.("host")
  )?.trim();
  const forwardedProtocol = req.header?.("x-forwarded-proto");
  const protocol = (
    typeof forwardedProtocol === "string"
      ? forwardedProtocol.split(",")[0]
      : req.protocol || "https"
  ).trim();
  if (!host)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "No se pudo determinar la dirección pública de la aplicación para crear el enlace de Check-in",
    });
  return `${protocol}://${host}`;
}

async function createOnlineCheckinFromExternalReservation(
  reservation: ExternalUpcomingReservation,
  createdBy: number,
  origin: string,
  mode: "access" | "early" = "access"
) {
  const sendsCodes = mode === "access";
  if (sendsCodes && !reservation.roomNumber)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Asigna una habitación con código de acceso antes de enviar el Check-in Online",
    });
  const accessCodeList = await db.getAllAccessCodes();
  const room = reservation.roomNumber
    ? findAccessCodeForRoom(accessCodeList, reservation.roomNumber)
    : null;
  if (sendsCodes && (!room || room.roomNumber === "ENTRADA"))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `La habitación ${reservation.roomNumber} no tiene códigos de acceso configurados`,
    });
  const entrance = accessCodeList.find(code => code.roomNumber === "ENTRADA");
  const hostelSettings = await db.getHostelSettings();
  const token = randomBytes(32).toString("hex");
  const guest = externalReservationGuestName(reservation.guestName);
  const checkOutDate =
    reservation.checkOutDate ||
    new Date(
      new Date(`${reservation.checkInDate}T00:00:00Z`).getTime() + 86_400_000
    )
      .toISOString()
      .slice(0, 10);
  const linkId = await db.createOnlineCheckinLink({
    token,
    checkinMode: mode,
    email: reservation.guestEmail?.trim().toLowerCase() || "",
    prefilledFirstName: guest.firstName,
    prefilledLastName: guest.lastName,
    prefilledPhone: reservation.guestPhone || null,
    language: "es",
    reservationNumber:
      reservation.reservationCode || reservation.sourceReservationId,
    reservationOrigin: externalReservationOrigin(reservation.bookingSource),
    checkInDate: reservation.checkInDate,
    checkOutDate,
    roomNumber: reservation.roomNumber || "Por asignar",
    roomType: reservation.roomType || room?.roomType || null,
    roomCode: sendsCodes ? room?.roomCode || null : null,
    entranceCode: sendsCodes
      ? room?.entranceCode ||
        entrance?.roomCode ||
        hostelSettings?.defaultEntranceCode ||
        null
      : null,
    numberOfRooms: 1,
    numberOfGuests: reservation.guestCount || 1,
    paymentType: "PLATF",
    amountPaid: "0",
    amountPending: reservation.amountPending || "0",
    createdBy,
    expiresAt: dayAfter(reservation.checkInDate),
  });
  return { id: linkId, token, url: `${origin}/checkin-online/${token}` };
}

async function getExternalReservationWelcomeContext(
  reservation: ExternalUpcomingReservation
) {
  if (!reservation.roomNumber) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Asigna una habitación con códigos de acceso antes de preparar la bienvenida completa",
    });
  }
  const accessCodeList = await db.getAllAccessCodes();
  const room = findAccessCodeForRoom(accessCodeList, reservation.roomNumber);
  if (!room || room.roomNumber === "ENTRADA" || !room.roomCode?.trim()) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `La habitación ${reservation.roomNumber} no tiene códigos de acceso configurados`,
    });
  }
  const entrance = accessCodeList.find(code => code.roomNumber === "ENTRADA");
  const settings = await db.getHostelSettings();
  const entranceCode =
    room.entranceCode?.trim() ||
    entrance?.roomCode?.trim() ||
    settings?.defaultEntranceCode?.trim() ||
    null;
  if (!entranceCode) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Configura el código de entrada del hostel antes de preparar la bienvenida completa",
    });
  }
  return {
    settings,
    context: {
      guestName: reservation.guestName,
      checkInDate: reservation.checkInDate,
      checkOutDate: reservation.checkOutDate,
      roomNumber: reservation.roomNumber,
      roomType: reservation.roomType || room.roomType,
      reservationCode: reservation.reservationCode,
      floor: room.floor,
      floorLevel: room.floorLevel,
      roomCode: room.roomCode,
      entranceCode,
    },
  };
}
export const appRouter = router({
  system: systemRouter,
  costco: costcoRouter,
  revenueManagement: revenueManagementRouter,
  storeSalesHistory: router({
    get: adminProcedure.input(z.object({
      fromDate: z.string().refine(isValidStoreBusinessDate, "Fecha no válida"),
      toDate: z.string().refine(isValidStoreBusinessDate, "Fecha no válida"),
      groupBy: z.enum(["day", "week", "month", "year"]),
      sortBy: z.enum(["amount", "quantity"]),
    })).query(({ input }) => getStoreSalesHistory(input)),
    sync: adminProcedure.input(z.object({
      fromDate: z.string().refine(isValidStoreBusinessDate, "Fecha no válida"),
      toDate: z.string().refine(isValidStoreBusinessDate, "Fecha no válida"),
    })).mutation(({ input }) => syncStoreSalesHistory(input)),
    exportCsv: adminProcedure.input(z.object({
      fromDate: z.string().refine(isValidStoreBusinessDate, "Fecha no válida"),
      toDate: z.string().refine(isValidStoreBusinessDate, "Fecha no válida"),
    })).query(({ input }) => exportStoreSalesHistoryCsv(input)),
  }),
  // Global utility procedures
  utils: router({
    // Get available years from database (for all modules)
    getAvailableYears: protectedProcedure.query(async () => {
      return db.getAvailableYears();
    }),
  }),

  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
    // Login with username and password
    login: publicProcedure
      .input(
        z.object({
          username: z.string(),
          password: z.string(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const user = await db.verifyUserPassword(
          input.username,
          input.password
        );
        if (!user) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "Usuario o contraseña incorrectos",
          });
        }
        if (!user.isActive) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Usuario desactivado",
          });
        }
        // Update last signed in
        await db.updateUser(user.id, { lastSignedIn: new Date() });
        // Create session token using SDK
        const { sdk } = await import("./_core/sdk");
        const { ONE_YEAR_MS } = await import("@shared/const");
        const token = await sdk.createSessionToken(user.openId, {
          name: user.name || "",
          expiresInMs: ONE_YEAR_MS,
        });
        const cookieOptions = getSessionCookieOptions(ctx.req);
        ctx.res.cookie(COOKIE_NAME, token, {
          ...cookieOptions,
          maxAge: ONE_YEAR_MS,
        });
        return {
          success: true,
          user: { id: user.id, name: user.name, role: user.role },
        };
      }),
  }),

  // ==================== USERS ====================
  users: router({
    list: protectedProcedure.query(async () => {
      return db.getAllUsers();
    }),
    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        return db.getUserById(input.id);
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().optional(),
          email: z.string().optional(),
          role: z.enum(["user", "admin", "housekeeping", "tablet"]).optional(),
          pin: z.string().max(6).optional(),
          isActive: z.boolean().optional(),
          scheduleTemplate: z.string().optional(), // JSON string with weekly schedule template
          color: z.string().optional(), // Color for calendar display
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateUser(id, data);
        return { success: true };
      }),
    reorder: adminProcedure
      .input(z.object({ userIds: z.array(z.number().int()).min(1) }))
      .mutation(async ({ input }) => {
        await db.updateUserDisplayOrders(input.userIds);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ userId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        // Prevent deleting yourself
        if (ctx.user.id === input.userId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "No puedes eliminarte a ti mismo",
          });
        }
        await db.deleteUser(input.userId);
        return { success: true };
      }),
  }),

  // ==================== BUSINESSES ====================
  businesses: router({
    list: protectedProcedure.query(async () => {
      return db.getAllBusinesses();
    }),
    getByCode: protectedProcedure
      .input(z.object({ code: z.string() }))
      .query(async ({ input }) => {
        return db.getBusinessByCode(input.code);
      }),
    ensureOrganizus: protectedProcedure.mutation(async () => {
      return db.ensureOrganizusBusiness();
    }),
    initialize: adminProcedure.mutation(async () => {
      await db.initializeBusinesses();
      return { success: true };
    }),
  }),

  // ==================== SHIFTS ====================
  shifts: router({
    list: protectedProcedure
      .input(
        z.object({
          startDate: z.string(),
          endDate: z.string(),
        })
      )
      .query(async ({ input }) => {
        return db.getShiftsByDateRange(input.startDate, input.endDate);
      }),
    listByUser: protectedProcedure
      .input(
        z.object({
          userId: z.number(),
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getShiftsByUser(input.userId, input.startDate, input.endDate);
      }),
    create: adminProcedure
      .input(
        z.object({
          userId: z.number(),
          scheduledDate: z.string(),
          scheduledStart: z.string(),
          scheduledEnd: z.string(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const targetUser = await db.getUserById(input.userId);
        if (targetUser && !canBeScheduled(targetUser.role)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Los usuarios Tablet no pueden tener turnos asignados",
          });
        }
        const id = await db.createShift(input);

        // Send notification and email
        const user = targetUser;
        if (user) {
          // Create in-app notification
          await db.createNotification({
            userId: input.userId,
            type: "shift_assigned",
            title: "Nuevo turno asignado",
            message: `Se te ha asignado un turno el ${input.scheduledDate} de ${input.scheduledStart} a ${input.scheduledEnd}`,
            relatedShiftId: id,
          });

          // Send email if user has email
          if (user.email) {
            const { sendShiftNotificationEmail } = await import("./email");
            await sendShiftNotificationEmail(
              user.email,
              user.name || "Empleado",
              "assigned",
              input.scheduledDate,
              input.scheduledStart,
              input.scheduledEnd
            );
          }
        }

        return { success: true, id };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          scheduledDate: z.string().optional(),
          scheduledStart: z.string().optional(),
          scheduledEnd: z.string().optional(),
          notes: z.string().optional(),
          status: z
            .enum(["scheduled", "in_progress", "completed", "cancelled"])
            .optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;

        // Get shift before update to get userId and send notification
        const shift = await db.getShiftById(id);
        await db.updateShift(id, data);

        // Send notification if shift date/time changed
        if (
          shift &&
          (data.scheduledDate || data.scheduledStart || data.scheduledEnd)
        ) {
          const user = await db.getUserById(shift.userId);
          if (user) {
            const newDate = data.scheduledDate || shift.scheduledDate;
            const newStart = data.scheduledStart || shift.scheduledStart;
            const newEnd = data.scheduledEnd || shift.scheduledEnd;

            await db.createNotification({
              userId: shift.userId,
              type: "shift_modified",
              title: "Turno modificado",
              message: `Tu turno del ${newDate} ha sido modificado: ${newStart} - ${newEnd}`,
              relatedShiftId: id,
            });

            if (user.email) {
              const { sendShiftNotificationEmail } = await import("./email");
              await sendShiftNotificationEmail(
                user.email,
                user.name || "Empleado",
                "modified",
                newDate,
                newStart,
                newEnd
              );
            }
          }
        }

        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        // Get shift before delete to send notification
        const shift = await db.getShiftById(input.id);

        if (shift) {
          const user = await db.getUserById(shift.userId);
          if (user) {
            await db.createNotification({
              userId: shift.userId,
              type: "shift_deleted",
              title: "Turno eliminado",
              message: `Tu turno del ${shift.scheduledDate} (${shift.scheduledStart} - ${shift.scheduledEnd}) ha sido eliminado`,
            });

            if (user.email) {
              const { sendShiftNotificationEmail } = await import("./email");
              await sendShiftNotificationEmail(
                user.email,
                user.name || "Empleado",
                "deleted",
                shift.scheduledDate,
                shift.scheduledStart,
                shift.scheduledEnd
              );
            }
          }
        }

        await db.deleteShift(input.id);
        return { success: true };
      }),
    clockIn: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.clockIn(input.id);
        return { success: true };
      }),
    clockOut: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.clockOut(input.id);
        return { success: true };
      }),
    // Generate shifts for a month based on employee schedule templates
    generateFromTemplates: adminProcedure
      .input(
        z.object({
          year: z.number(),
          month: z.number(), // 1-12
        })
      )
      .mutation(async ({ input }) => {
        const { year, month } = input;
        const users = await db.getAllUsers();
        let created = 0;
        let skipped = 0;

        // Get existing shifts for the month to avoid duplicates
        const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
        const lastDay = new Date(year, month, 0).getDate();
        const endDate = `${year}-${String(month).padStart(2, "0")}-${lastDay}`;
        const existingShifts = await db.getShiftsByDateRange(
          startDate,
          endDate
        );
        const existingSet = new Set(
          existingShifts.map(s => `${s.userId}-${s.scheduledDate}`)
        );

        // Day of week mapping (0 = Sunday, 1 = Monday, etc.)
        const dayKeys = [
          "sunday",
          "monday",
          "tuesday",
          "wednesday",
          "thursday",
          "friday",
          "saturday",
        ];

        for (const user of users) {
          if (!canBeScheduled(user.role)) continue;
          if (!user.scheduleTemplate) continue;

          try {
            const template = JSON.parse(user.scheduleTemplate);

            // Iterate through each day of the month
            for (let day = 1; day <= lastDay; day++) {
              const date = new Date(year, month - 1, day);
              const dayOfWeek = date.getDay();
              const dayKey = dayKeys[dayOfWeek];
              const schedule = template[dayKey];

              if (schedule && schedule.start && schedule.end) {
                const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

                // Check if shift already exists
                if (existingSet.has(`${user.id}-${dateStr}`)) {
                  skipped++;
                  continue;
                }

                await db.createShift({
                  userId: user.id,
                  scheduledDate: dateStr,
                  scheduledStart: schedule.start,
                  scheduledEnd: schedule.end,
                });
                created++;
              }
            }
          } catch (e) {
            console.error(
              `Error parsing schedule template for user ${user.id}:`,
              e
            );
          }
        }

        return { success: true, created, skipped };
      }),
  }),

  // ==================== CASH REGISTERS ====================
  cashRegisters: router({
    list: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getCashRegistersByBusiness(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
    getOpen: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
        })
      )
      .query(async ({ input, ctx }) => {
        return db.getOpenCashRegister(input.businessId, ctx.user.id);
      }),
    open: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          openingAmount: z.string(),
          shiftId: z.number().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const today = new Date().toISOString().split("T")[0];
        const id = await db.createCashRegister({
          businessId: input.businessId,
          userId: ctx.user.id,
          date: today,
          openingAmount: input.openingAmount,
          shiftId: input.shiftId,
        });
        return { success: true, id };
      }),
    close: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          closingAmount: z.string(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        await db.closeCashRegister(input.id, input.closingAmount, input.notes);
        return { success: true };
      }),
    updateWithdrawals: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          cashWithdrawn: z.string().optional(),
          cardWithdrawn: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateCashRegister(id, data);
        return { success: true };
      }),
  }),

  // ==================== TRANSACTIONS ====================
  transactions: router({
    list: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getTransactionsByBusiness(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
    create: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          cashRegisterId: z.number().optional(),
          type: z.enum(["income", "expense"]),
          category: z.string().optional(),
          concept: z.string(),
          amount: z.string(),
          paymentMethod: z
            .enum([
              "cash",
              "card",
              "transfer",
              "cuenta_bancaria",
              "ana",
              "juanlu",
              "caja_hostel",
              "caja_tienda",
              "caja_fuerte",
              "caja_fuerte_cambio",
              "other",
            ])
            .default("cash"),
          date: z.string(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const id = await db.createTransaction({
          ...input,
          userId: ctx.user.id,
        });
        return { success: true, id };
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          type: z.enum(["income", "expense"]).optional(),
          category: z.string().optional(),
          concept: z.string().optional(),
          amount: z.string().optional(),
          paymentMethod: z
            .enum([
              "cash",
              "card",
              "transfer",
              "cuenta_bancaria",
              "ana",
              "juanlu",
              "caja_hostel",
              "caja_tienda",
              "caja_fuerte",
              "caja_fuerte_cambio",
              "other",
            ])
            .optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateTransaction(id, data);
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteTransaction(input.id);
        return { success: true };
      }),
  }),

  // ==================== INVOICES ====================
  invoices: router({
    list: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getInvoicesByBusiness(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
    create: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          supplier: z.string().trim().min(1, "El proveedor es obligatorio"),
          invoiceNumber: z.string().optional(),
          invoiceDate: z.string().optional(),
          baseAmount: z.string().optional(),
          vatRate: z.string().optional(),
          vatAmount: z.string().optional(),
          totalAmount: z.string().optional(),
          paymentMethod: z
            .enum([
              "cuenta_bancaria",
              "tarjeta",
              "ana",
              "juanlu",
              "caja_hostel",
              "caja_tienda",
              "caja_fuerte",
              "caja_fuerte_cambio",
              "otros",
            ])
            .optional(),
          imageUrl: z.string().optional(),
          imageKey: z.string().optional(),
          hasVAT: z.boolean().default(true),
          notes: z.string().optional(),
          missingInvoiceDocument: z.boolean().default(false),
        }).superRefine((input, context) => {
          if (!input.missingInvoiceDocument) return;
          if (!input.invoiceDate || !isValidStoreBusinessDate(input.invoiceDate)) {
            context.addIssue({ code: "custom", path: ["invoiceDate"], message: "Indica una fecha válida para el gasto sin factura." });
          }
          const amount = input.totalAmount?.trim() || "";
          const numericAmount = Number(amount.replace(",", "."));
          if (!/^\d+(?:[.,]\d{1,2})?$/.test(amount) || numericAmount <= 0 || numericAmount >= 100_000_000) {
            context.addIssue({ code: "custom", path: ["totalAmount"], message: "Indica un importe positivo válido para el gasto sin factura." });
          }
          if (input.imageUrl || input.imageKey) {
            context.addIssue({ code: "custom", path: ["missingInvoiceDocument"], message: "No se puede generar el PDF de gasto sin factura y adjuntar otro archivo a la vez." });
          }
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { missingInvoiceDocument, ...invoiceData } = input;
        let generatedAttachment: ReturnType<typeof saveMissingInvoiceAttachment> | undefined;
        let id: number | undefined;
        try {
          if (missingInvoiceDocument) {
            invoiceData.totalAmount = Number(invoiceData.totalAmount!.trim().replace(",", ".")).toFixed(2);
            generatedAttachment = saveMissingInvoiceAttachment({ ...invoiceData, invoiceDate: invoiceData.invoiceDate!, totalAmount: invoiceData.totalAmount });
            invoiceData.imageUrl = generatedAttachment.url;
            invoiceData.imageKey = generatedAttachment.key;
          }
          id = await db.createInvoice({
            ...invoiceData,
            userId: ctx.user.id,
            updatedBy: ctx.user.id,
          });
          if (missingInvoiceDocument && (!id || !Number.isSafeInteger(id))) {
            throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo guardar el gasto sin factura. Inténtalo de nuevo." });
          }
        } catch (error) {
          if (generatedAttachment) deleteLocalInvoiceAttachment(generatedAttachment.url);
          throw error;
        }

        // Send email notification with invoice
        try {
          console.log(
            "[Invoices] Sending email notification for invoice:",
            input.invoiceNumber,
            "with file:",
            invoiceData.imageUrl
          );
          const { sendInvoiceNotificationEmail } = await import("./email");
          const emailResult = await sendInvoiceNotificationEmail(
            input.invoiceNumber || "Sin número",
            input.supplier || "Sin proveedor",
            parseFloat(invoiceData.totalAmount || "0"),
            input.invoiceDate || new Date().toISOString().split("T")[0],
            input.paymentMethod || "otros",
            input.notes || null,
            invoiceData.imageUrl || null
          );
          console.log("[Invoices] Email notification result:", emailResult);
        } catch (error) {
          console.error("[Invoices] Failed to send email notification:", error);
        }

        return { success: true, id, documentUrl: generatedAttachment?.url };
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          supplier: z
            .string()
            .trim()
            .min(1, "El proveedor es obligatorio")
            .optional(),
          invoiceNumber: z.string().optional(),
          invoiceDate: z.string().optional(),
          baseAmount: z.string().optional(),
          vatRate: z.string().optional(),
          vatAmount: z.string().optional(),
          totalAmount: z.string().optional(),
          paymentMethod: z
            .enum([
              "cuenta_bancaria",
              "tarjeta",
              "ana",
              "juanlu",
              "caja_hostel",
              "caja_tienda",
              "caja_fuerte",
              "caja_fuerte_cambio",
              "otros",
            ])
            .optional(),
          imageUrl: z.string().optional(),
          imageKey: z.string().optional(),
          ocrData: z.string().optional(),
          ocrStatus: z
            .enum(["pending", "processing", "completed", "failed"])
            .optional(),
          isVerified: z.boolean().optional(),
          isScanned: z.boolean().optional(),
          hasVAT: z.boolean().optional(),
          notes: z.string().optional(),
          resendEmail: z.boolean().optional(), // Flag para reenviar email
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { id, resendEmail, ...data } = input;
        const existingInvoice = data.imageUrl
          ? await db.getInvoiceById(id)
          : null;
        await db.updateInvoice(id, data);

        if (
          data.imageUrl &&
          existingInvoice?.imageUrl &&
          existingInvoice.imageUrl !== data.imageUrl
        ) {
          try {
            deleteLocalInvoiceAttachment(existingInvoice.imageUrl);
          } catch (error) {
            await db.updateInvoice(id, {
              imageUrl: existingInvoice.imageUrl,
              imageKey: existingInvoice.imageKey || undefined,
            });
            deleteLocalInvoiceAttachment(data.imageUrl);
            throw new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message:
                "No se pudo eliminar el archivo anterior. La factura conserva su adjunto original.",
              cause: error,
            });
          }
        }

        // Si se solicita reenviar email y hay imagen
        if (resendEmail && data.imageUrl) {
          try {
            const invoice = await db.getInvoiceById(id);
            if (invoice) {
              const { sendInvoiceNotificationEmail } = await import("./email");
              await sendInvoiceNotificationEmail(
                invoice.invoiceNumber || "Sin número",
                invoice.supplier || "Sin proveedor",
                parseFloat(invoice.totalAmount || "0"),
                invoice.invoiceDate || new Date().toISOString().split("T")[0],
                invoice.paymentMethod || "otros",
                invoice.notes || null,
                data.imageUrl
              );
            }
          } catch (error) {
            console.error("[Invoices] Failed to resend email:", error);
          }
        }

        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const invoice = await db.getInvoiceById(input.id);
        await deleteInvoiceWithLocalAttachment(invoice?.imageUrl, () =>
          db.deleteInvoice(input.id)
        );
        return { success: true };
      }),
    uploadFile: protectedProcedure
      .input(
        z.object({
          fileData: z.string(), // base64 encoded file
          fileName: z.string(),
          contentType: z.string(),
          hasVAT: z.boolean().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const fs = await import("fs");
        const path = await import("path");

        // Decode base64 to buffer
        const base64Data = input.fileData.split(",")[1] || input.fileData;
        const buffer = Buffer.from(base64Data, "base64");

        // Create uploads directory if it doesn't exist
        const uploadsDir = path.join(process.cwd(), "uploads", "invoices");
        if (!fs.existsSync(uploadsDir)) {
          fs.mkdirSync(uploadsDir, { recursive: true });
        }

        // Use provided fileName and add numbering if file exists
        const storedFileName = invoiceAttachmentFileName(input.fileName, input.hasVAT);
        const extension = storedFileName.split(".").pop() || "pdf";
        const baseNameWithoutExt = storedFileName.substring(
          0,
          storedFileName.lastIndexOf(".")
        );

        let fileName = storedFileName;
        let counter = 2;

        // Check if file exists and increment counter
        while (fs.existsSync(path.join(uploadsDir, fileName))) {
          fileName = `${baseNameWithoutExt} (${counter}).${extension}`;
          counter++;
        }

        // Save file to disk
        const filePath = path.join(uploadsDir, fileName);
        fs.writeFileSync(filePath, buffer);

        // Generate URL (relative to server root)
        const url = `/uploads/invoices/${fileName}`;
        const key = `invoices/${fileName}`;

        console.log(`[Upload] File saved locally: ${filePath}`);
        console.log(`[Upload] File URL: ${url}`);
        return { url, key };
      }),
  }),

  issuedInvoices: router({
    list: protectedProcedure
      .input(
        z.object({
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getIssuedInvoices(input.startDate, input.endDate);
      }),
    create: protectedProcedure
      .input(
        z.object({
          issuerBusiness: z.enum([
            "The Spot Central Hostel",
            "Sweet & Salty",
            "Organizus",
          ]),
          recipient: z.string().optional(),
          invoiceNumber: z.string().optional(),
          invoiceDate: z.string(),
          totalAmount: z.string().optional(),
          imageUrl: z.string().optional(),
          imageKey: z.string().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const id = await db.createIssuedInvoice({
          ...input,
          userId: ctx.user.id,
        });
        return { success: true, id };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteIssuedInvoice(input.id);
        return { success: true };
      }),
  }),

  cloudbedsAvailability: router({
    reservationAgendaLayout: protectedProcedure.query(async () => {
      return db.getReservationAgendaRoomLayout();
    }),
    importWeek: protectedProcedure
      .input(
        z.object({
          startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          days: z.union([z.literal(7), z.literal(14), z.literal(15), z.literal(30), z.literal(60)]).default(7),
        })
      )
      .mutation(async ({ input }) => {
        const apiKey = process.env.CLOUDBEDS_API_KEY;
        const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
        if (!apiKey || !propertyId) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para consultar disponibilidad.",
          });
        }
        const start = new Date(`${input.startDate}T00:00:00`);
        const displayEnd = new Date(start);
        displayEnd.setDate(start.getDate() + input.days - 1);
        const toDateString = (date: Date) => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
        const displayEndDate = toDateString(displayEnd);
        try {
          const availability = await fetchCloudbedsAvailability(apiKey, propertyId, input.startDate, displayEndDate);
          return {
            ...availability,
            endDate: displayEndDate,
            roomTypes: availability.roomTypes.map(room => ({
              ...room,
              days: room.days.filter(day => day.date <= displayEndDate),
            })).filter(room => room.days.length),
            fetchedAt: new Date().toISOString(),
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : "No se pudo consultar la disponibilidad de Cloudbeds.";
          throw new TRPCError({ code: "BAD_GATEWAY", message });
        }
      }),
    updateRate: adminProcedure
      .input(z.object({
        rateId: z.string().min(1),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        rate: z.number().min(0).max(10000),
      }))
      .mutation(async ({ input }) => {
        const apiKey = process.env.CLOUDBEDS_API_KEY;
        if (!apiKey) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Configura CLOUDBEDS_API_KEY para actualizar precios.",
          });
        }
        try {
          return await updateCloudbedsRate(apiKey, input.rateId, input.date, input.rate);
        } catch (error) {
          const message = error instanceof Error ? error.message : "No se pudo actualizar el precio en Cloudbeds.";
          throw new TRPCError({ code: "BAD_GATEWAY", message });
        }
      }),
    updateRates: adminProcedure
      .input(z.object({
        changes: z.array(z.object({
          rateId: z.string().min(1),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          rate: z.number().min(0).max(10000),
        })).min(1).max(100),
      }))
      .mutation(async ({ input }) => {
        const apiKey = process.env.CLOUDBEDS_API_KEY;
        if (!apiKey) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Configura CLOUDBEDS_API_KEY para actualizar precios.",
          });
        }
        const updated: Array<{ rateId: string; date: string; jobReferenceId: string | null }> = [];
        const failed: Array<{ rateId: string; date: string; message: string }> = [];
        for (const change of input.changes) {
          try {
            const result = await updateCloudbedsRate(apiKey, change.rateId, change.date, change.rate);
            updated.push({ rateId: change.rateId, date: change.date, jobReferenceId: result.jobReferenceId });
          } catch (error) {
            failed.push({ rateId: change.rateId, date: change.date, message: error instanceof Error ? error.message : "Cloudbeds no aceptó este precio." });
          }
        }
        return { updated, failed };
      }),
    getBookableRoomTypes: adminProcedure
      .input(z.object({
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        rooms: z.number().int().min(1).max(5).default(1),
        adults: z.number().int().min(1).max(20).default(1),
        children: z.number().int().min(0).max(20).default(0),
      }))
      .mutation(async ({ input }) => {
        if (input.endDate <= input.startDate) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "La salida debe ser posterior a la entrada." });
        }
        const apiKey = process.env.CLOUDBEDS_API_KEY;
        const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
        if (!apiKey || !propertyId) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para consultar disponibilidad." });
        }
        try {
          return await fetchCloudbedsBookableRoomTypes({ apiKey, propertyId, ...input });
        } catch (error) {
          throw new TRPCError({
            code: "BAD_GATEWAY",
            message: error instanceof Error ? error.message : "No se pudo comprobar la disponibilidad de Cloudbeds.",
          });
        }
      }),
    getReservationSources: adminProcedure.query(async () => {
      const apiKey = process.env.CLOUDBEDS_API_KEY;
      const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
      if (!apiKey || !propertyId) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configura Cloudbeds para consultar las fuentes de reserva." });
      }
      try {
        return await fetchCloudbedsReservationSources(apiKey, propertyId);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: error instanceof Error ? error.message : "No se pudieron consultar las fuentes de Cloudbeds.",
        });
      }
    }),
    createManualReservation: adminProcedure
      .input(z.object({
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        roomTypeId: z.string().trim().min(1).max(160),
        roomId: z.string().trim().min(1).max(160).optional(),
        rooms: z.number().int().min(1).max(5).default(1),
        adults: z.number().int().min(1).max(20),
        children: z.number().int().min(0).max(20).default(0),
        guestFirstName: z.string().trim().min(1).max(100),
        guestLastName: z.string().trim().min(1).max(160),
        guestEmail: z.string().trim().email().max(320),
        guestPhone: z.string().trim().max(100).optional(),
        guestCountry: z.string().trim().regex(/^[A-Za-z]{2}$/),
        guestZip: z.string().trim().min(1).max(32),
        sourceId: z.string().trim().max(120).optional(),
        estimatedArrivalTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
        // `postReservation` solo acepta cuatro categorías técnicas. La pantalla
        // recibe el método real configurado (Bizum, Prepago Booking, SumUp, etc.)
        // y lo convierte internamente antes de llamar a Cloudbeds.
        initialPaymentType: z.string().trim().min(1).max(100),
        initialPaymentAmount: z.number().positive().max(100000).optional(),
        initialPaymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        sendEmailConfirmation: z.boolean().default(false),
      }))
      .mutation(async ({ input }) => {
        if (input.endDate <= input.startDate) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "La salida debe ser posterior a la entrada." });
        }
        const apiKey = process.env.CLOUDBEDS_API_KEY;
        const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
        if (!apiKey || !propertyId) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para crear reservas." });
        }
        try {
          // La comprobación se repite en el servidor en el instante de confirmar,
          // evitando crear una reserva con datos de disponibilidad desactualizados.
          const bookable = await fetchCloudbedsBookableRoomTypes({ apiKey, propertyId, ...input });
          const selectedRoomType = bookable.find(roomType => roomType.roomTypeId === input.roomTypeId);
          if (!selectedRoomType) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Cloudbeds ya no reconoce este tipo de habitación para toda la estancia. Vuelve a comprobar las fechas.",
            });
          }
          if (selectedRoomType.roomsAvailable < input.rooms) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Cloudbeds indica solo ${selectedRoomType.roomsAvailable} habitación${selectedRoomType.roomsAvailable === 1 ? "" : "es"} disponible${selectedRoomType.roomsAvailable === 1 ? "" : "s"} para este tipo. No se puede crear la reserva.`,
            });
          }
          if (input.roomId) {
            if (input.rooms !== 1) {
              throw new TRPCError({ code: "BAD_REQUEST", message: "Una reserva con habitación física asignada debe crear una única habitación." });
            }
            if (!selectedRoomType.individualRooms.some(room => room.roomId === input.roomId)) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "La habitación seleccionada ya no está libre para toda la estancia. Vuelve a pulsar el hueco y comprueba la disponibilidad.",
              });
            }
          }
          if (selectedRoomType.maxGuests !== null && input.adults + input.children > selectedRoomType.maxGuests * input.rooms) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `La ocupación indicada supera el máximo de ${selectedRoomType.maxGuests} huésped(es) por habitación para este tipo.`,
            });
          }
          const result = await createCloudbedsManualReservation({
            apiKey,
            propertyId,
            ...input,
            paymentMethod: cloudbedsReservationPaymentCategory(input.initialPaymentType),
          });
          let initialPaymentWarning: string | null = null;
          if (input.initialPaymentType && input.initialPaymentAmount) {
            if (!result.reservationId) {
              initialPaymentWarning = "La reserva se creó, pero Cloudbeds no devolvió su identificador para registrar el cobro inicial. Añádelo desde el detalle de la reserva.";
            } else {
              try {
                await recordCloudbedsReservationPayment({
                  apiKey,
                  propertyId,
                  reservationId: result.reservationId,
                  type: input.initialPaymentType,
                  amount: input.initialPaymentAmount,
                  isDeposit: true,
                  description: input.initialPaymentDate ? `Fecha de liquidación prevista: ${input.initialPaymentDate}` : undefined,
                });
              } catch (error) {
                initialPaymentWarning = `La reserva se creó, pero no se pudo registrar el cobro inicial: ${error instanceof Error ? error.message : "revisa el detalle de la reserva"}`;
              }
            }
          }
          return { ...result, roomTypeName: selectedRoomType.roomTypeName, initialPaymentWarning };
        } catch (error) {
          if (error instanceof TRPCError) throw error;
          throw new TRPCError({
            code: "BAD_GATEWAY",
            message: error instanceof Error ? error.message : "Cloudbeds no pudo crear la reserva.",
          });
        }
      }),
  }),

  // ==================== INVENTORY ====================
  inventory: router({
    list: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
        })
      )
      .query(async ({ input }) => {
        return db.getInventoryByBusiness(input.businessId);
      }),
    lowStock: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
        })
      )
      .query(async ({ input }) => {
        return db.getLowStockItems(input.businessId);
      }),
    create: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          name: z.string(),
          category: z.string().optional(),
          supplier: z.string().optional(),
          currentStock: z.string().default("0"),
          minimumStock: z.string().default("0"),
          unit: z.string().default("unidad"),
          costPrice: z.string().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.createInventoryItem(input);
        return { success: true, id };
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().optional(),
          category: z.string().optional(),
          supplier: z.string().optional(),
          currentStock: z.string().optional(),
          minimumStock: z.string().optional(),
          unit: z.string().optional(),
          costPrice: z.string().optional(),
          notes: z.string().optional(),
          isActive: z.boolean().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateInventoryItem(id, data);
        return { success: true };
      }),
    delete: protectedProcedure
      .input(
        z.object({
          id: z.number(),
        })
      )
      .mutation(async ({ input }) => {
        await db.deleteInventoryItem(input.id);
        return { success: true };
      }),
    adjustStock: protectedProcedure
      .input(
        z.object({
          itemId: z.number(),
          quantity: z.number(),
          type: z.enum(["in", "out", "adjustment"]),
          reason: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        await db.adjustStock(
          input.itemId,
          ctx.user.id,
          input.quantity,
          input.type,
          input.reason
        );
        return { success: true };
      }),
  }),

  // ==================== ORDERS ====================
  orders: router({
    list: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          status: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getOrdersByBusiness(input.businessId, input.status);
      }),
    getItems: protectedProcedure
      .input(
        z.object({
          orderId: z.number(),
        })
      )
      .query(async ({ input }) => {
        return db.getOrderItems(input.orderId);
      }),
    create: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          supplier: z.string().optional(),
          orderDate: z.string(),
          expectedDelivery: z.string().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const id = await db.createOrder({ ...input, userId: ctx.user.id });
        return { success: true, id };
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          supplier: z.string().optional(),
          expectedDelivery: z.string().optional(),
          actualDelivery: z.string().optional(),
          status: z
            .enum(["pending", "ordered", "delivered", "cancelled"])
            .optional(),
          totalAmount: z.string().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateOrder(id, data);
        return { success: true };
      }),
    addItem: protectedProcedure
      .input(
        z.object({
          orderId: z.number(),
          inventoryItemId: z.number().optional(),
          itemName: z.string(),
          quantity: z.string(),
          unitPrice: z.string().optional(),
          totalPrice: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        await db.addOrderItem(input);
        return { success: true };
      }),
  }),

  // ==================== INCIDENTS ====================
  incidents: router({
    list: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          status: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getIncidentsByBusiness(input.businessId, input.status);
      }),
    create: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          title: z.string(),
          description: z.string().optional(),
          priority: z
            .enum(["low", "medium", "high", "urgent"])
            .default("medium"),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const id = await db.createIncident({ ...input, userId: ctx.user.id });
        return { success: true, id };
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          title: z.string().optional(),
          description: z.string().optional(),
          priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
          status: z
            .enum(["open", "in_progress", "resolved", "closed"])
            .optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { id, ...data } = input;
        if (data.status === "resolved" || data.status === "closed") {
          await db.updateIncident(id, {
            ...data,
            resolvedAt: new Date(),
            resolvedBy: ctx.user.id,
          });
        } else {
          await db.updateIncident(id, data);
        }
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteIncident(input.id);
        return { success: true };
      }),
  }),

  // ==================== TASKS ====================
  tasks: router({
    list: protectedProcedure
      .input(
        z.object({
          businessId: z.number().optional(),
          assignedTo: z.number().optional(),
          status: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getTasks(input.businessId, input.assignedTo, input.status);
      }),
    create: protectedProcedure
      .input(
        z.object({
          businessId: z.number().optional(),
          assignedTo: z.number().optional(),
          title: z.string(),
          description: z.string().optional(),
          priority: z
            .enum(["low", "medium", "high", "urgent"])
            .default("medium"),
          dueDate: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const id = await db.createTask({ ...input, createdBy: ctx.user.id });
        return { success: true, id };
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          title: z.string().optional(),
          description: z.string().optional(),
          assignedTo: z.number().optional(),
          priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
          status: z
            .enum(["pending", "in_progress", "completed", "cancelled"])
            .optional(),
          dueDate: z.string().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        if (data.status === "completed") {
          await db.updateTask(id, { ...data, completedAt: new Date() });
        } else {
          await db.updateTask(id, data);
        }
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteTask(input.id);
        return { success: true };
      }),
  }),

  // ==================== OCR ====================
  ocr: router({
    processInvoice: protectedProcedure
      .input(
        z.object({
          imageUrl: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        // Get OpenAI API key from database
        const apiKeySetting = await db.getSetting("openai_api_key");
        if (!apiKeySetting?.settingValue) {
          throw new Error(
            "OpenAI API key not configured. Please add it in Settings."
          );
        }

        const apiKey = apiKeySetting.settingValue;

        // Call OpenAI API directly
        const response = await fetch(
          "https://api.openai.com/v1/chat/completions",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: "gpt-4o",
              messages: [
                {
                  role: "system",
                  content: `Eres un asistente especializado en extraer datos de facturas y tickets. 
Extrae la siguiente información de la imagen:
- supplier: nombre del proveedor/empresa
- invoiceNumber: número de factura (si existe)
- invoiceDate: fecha de la factura (formato YYYY-MM-DD)
- baseAmount: importe base sin IVA
- vatRate: porcentaje de IVA
- vatAmount: importe del IVA
- totalAmount: importe total

Responde SOLO con un JSON válido con estos campos. Si no puedes extraer algún campo, usa null.`,
                },
                {
                  role: "user",
                  content: [
                    { type: "text", text: "Extrae los datos de esta factura:" },
                    { type: "image_url", image_url: { url: input.imageUrl } },
                  ],
                },
              ],
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: "invoice_data",
                  strict: true,
                  schema: {
                    type: "object",
                    properties: {
                      supplier: {
                        type: ["string", "null"],
                        description: "Nombre del proveedor",
                      },
                      invoiceNumber: {
                        type: ["string", "null"],
                        description: "Número de factura",
                      },
                      invoiceDate: {
                        type: ["string", "null"],
                        description: "Fecha en formato YYYY-MM-DD",
                      },
                      baseAmount: {
                        type: ["string", "null"],
                        description: "Importe base sin IVA",
                      },
                      vatRate: {
                        type: ["string", "null"],
                        description: "Porcentaje de IVA",
                      },
                      vatAmount: {
                        type: ["string", "null"],
                        description: "Importe del IVA",
                      },
                      totalAmount: {
                        type: ["string", "null"],
                        description: "Importe total",
                      },
                    },
                    required: [
                      "supplier",
                      "invoiceNumber",
                      "invoiceDate",
                      "baseAmount",
                      "vatRate",
                      "vatAmount",
                      "totalAmount",
                    ],
                    additionalProperties: false,
                  },
                },
              },
            }),
          }
        );

        if (!response.ok) {
          const error = await response.text();
          throw new Error(`OpenAI API error: ${error}`);
        }

        const data = await response.json();

        try {
          const content = data.choices[0]?.message?.content;
          if (content && typeof content === "string") {
            return JSON.parse(content);
          }
          return null;
        } catch (e) {
          console.error("Error parsing OCR response:", e);
          return null;
        }
      }),

    processInvoiceFile: protectedProcedure
      .input(
        z.object({
          fileData: z.string(),
          fileName: z.string(),
          contentType: z.enum([
            "application/pdf",
            "image/jpeg",
            "image/png",
            "image/webp",
          ]),
        })
      )
      .mutation(async ({ input }) => {
        const apiKeySetting = await db.getSetting("openai_api_key");
        if (!apiKeySetting?.settingValue) {
          throw new Error(
            "API Key de OpenAI no configurada. Añádela en Configuración antes de analizar facturas."
          );
        }

        const apiKey = apiKeySetting.settingValue;
        const base64Data = input.fileData.split(",")[1] || input.fileData;
        const fileBuffer = Buffer.from(base64Data, "base64");
        const safeFileName =
          input.fileName.replace(/[^a-zA-Z0-9._-]/g, "_") || "factura";

        const fileForm = new FormData();
        fileForm.append("purpose", "user_data");
        fileForm.append(
          "file",
          new Blob([fileBuffer], { type: input.contentType }),
          safeFileName
        );

        const uploadResponse = await fetch("https://api.openai.com/v1/files", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}` },
          body: fileForm,
        });

        if (!uploadResponse.ok) {
          const error = await uploadResponse.text();
          throw new Error(`No se pudo enviar el documento a OpenAI: ${error}`);
        }

        const uploadedFile: any = await uploadResponse.json();

        try {
          const analysisResponse = await fetch(
            "https://api.openai.com/v1/responses",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
              },
              body: JSON.stringify({
                model: "gpt-4o",
                input: [
                  {
                    role: "user",
                    content: [
                      {
                        type: "input_text",
                        text: "Extrae los datos de esta factura. Devuelve proveedor, número de factura, fecha YYYY-MM-DD, base imponible, porcentaje de IVA, importe de IVA y total. El campo totalAmount debe ser el IMPORTE TOTAL FINAL A PAGAR, normalmente etiquetado como TOTAL, TOTAL FACTURA, IMPORTE TOTAL o TOTAL A PAGAR, e incluir IVA cuando exista. Nunca uses la base imponible, el importe pendiente ni una cuota parcial como total. Devuelve los importes como texto decimal con punto y sin símbolo de moneda (ejemplo: 1234.56). Si un valor no aparece o no es legible, usa null; nunca uses 0 o 0.00 como relleno.",
                      },
                      { type: "input_file", file_id: uploadedFile.id },
                    ],
                  },
                ],
                text: {
                  format: {
                    type: "json_schema",
                    name: "invoice_data",
                    strict: true,
                    schema: {
                      type: "object",
                      properties: {
                        supplier: { type: ["string", "null"] },
                        invoiceNumber: { type: ["string", "null"] },
                        invoiceDate: { type: ["string", "null"] },
                        baseAmount: { type: ["string", "null"] },
                        vatRate: { type: ["string", "null"] },
                        vatAmount: { type: ["string", "null"] },
                        totalAmount: { type: ["string", "null"] },
                      },
                      required: [
                        "supplier",
                        "invoiceNumber",
                        "invoiceDate",
                        "baseAmount",
                        "vatRate",
                        "vatAmount",
                        "totalAmount",
                      ],
                      additionalProperties: false,
                    },
                  },
                },
              }),
            }
          );

          if (!analysisResponse.ok) {
            const error = await analysisResponse.text();
            throw new Error(`No se pudo analizar la factura: ${error}`);
          }

          const analysis: any = await analysisResponse.json();
          const outputText =
            analysis.output_text ||
            analysis.output
              ?.flatMap((item: any) => item.content || [])
              ?.find((item: any) => item.type === "output_text")?.text;

          if (!outputText || typeof outputText !== "string") return null;

          const extracted = JSON.parse(outputText) as Record<
            string,
            string | null
          >;
          const parseMoney = (value: string | null | undefined) => {
            if (!value) return null;
            const compact = value.replace(/[^0-9,.-]/g, "");
            const normalized =
              compact.includes(",") && compact.includes(".")
                ? compact.lastIndexOf(",") > compact.lastIndexOf(".")
                  ? compact.replace(/\./g, "").replace(",", ".")
                  : compact.replace(/,/g, "")
                : compact.replace(",", ".");
            const amount = Number.parseFloat(normalized);
            return Number.isFinite(amount) ? amount : null;
          };

          const total = parseMoney(extracted.totalAmount);
          const base = parseMoney(extracted.baseAmount);
          const vat = parseMoney(extracted.vatAmount);

          if (
            (total === null || (total === 0 && (base || vat))) &&
            base !== null &&
            vat !== null
          ) {
            extracted.totalAmount = (base + vat).toFixed(2);
          } else if (total !== null) {
            extracted.totalAmount = total.toFixed(2);
          }

          return extracted;
        } finally {
          fetch(`https://api.openai.com/v1/files/${uploadedFile.id}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${apiKey}` },
          }).catch(() => undefined);
        }
      }),
  }),

  // ==================== SUPPLIERS ====================
  suppliers: router({
    list: protectedProcedure.query(async () => {
      return db.getAllSuppliers();
    }),
    create: adminProcedure
      .input(
        z.object({
          name: z.string(),
          legalName: z.string().optional(),
          contactName: z.string().optional(),
          phone: z.string().optional(),
          email: z.string().optional(),
          address: z.string().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.createSupplier(input);
        return { success: true, id };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().optional(),
          legalName: z.string().optional(),
          contactName: z.string().optional(),
          phone: z.string().optional(),
          email: z.string().optional(),
          address: z.string().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateSupplier(id, data);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteSupplier(input.id);
        return { success: true };
      }),
  }),

  // ==================== SHIFT TEMPLATES ====================
  shiftTemplates: router({
    list: protectedProcedure.query(async () => {
      return db.getAllShiftTemplates();
    }),
    create: adminProcedure
      .input(
        z.object({
          name: z.string(),
          dayOfWeek: z.number().min(0).max(6),
          userId: z.number(),
          scheduledStart: z.string(),
          scheduledEnd: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.createShiftTemplate(input);
        return { success: true, id };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().optional(),
          dayOfWeek: z.number().min(0).max(6).optional(),
          userId: z.number().optional(),
          scheduledStart: z.string().optional(),
          scheduledEnd: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateShiftTemplate(id, data);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteShiftTemplate(input.id);
        return { success: true };
      }),
    generate: adminProcedure
      .input(
        z.object({
          startDate: z.string(),
          endDate: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        await db.generateShiftsFromTemplates(input.startDate, input.endDate);
        return { success: true };
      }),
  }),

  // ==================== EMPLOYEE MANAGEMENT ====================
  employees: router({
    create: adminProcedure
      .input(
        z.object({
          name: z.string(),
          email: z.string().optional(),
          username: z.string(),
          password: z.string().min(4),
          role: z
            .enum(["user", "admin", "housekeeping", "tablet"])
            .default("user"),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.createEmployeeWithCredentials(
          input.name,
          input.email,
          input.username,
          input.password,
          input.role
        );
        return { success: true, id };
      }),
    updatePassword: adminProcedure
      .input(
        z.object({
          userId: z.number(),
          newPassword: z.string().min(4),
        })
      )
      .mutation(async ({ input }) => {
        await db.updateUserPassword(input.userId, input.newPassword);
        return { success: true };
      }),
  }),

  // ==================== CASH REGISTER AUTO ====================
  cashAuto: router({
    getOrCreate: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          date: z.string(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        return db.getOrCreateDailyCashRegister(
          input.businessId,
          ctx.user.id,
          input.date
        );
      }),
  }),

  // ==================== DASHBOARD ====================
  dashboard: router({
    monthlyCashComparison: adminProcedure.query(async () => {
      return db.getDashboardMonthlyCashComparison();
    }),
    hostelMonthlyForecast: adminProcedure
      .input(
        z
          .object({
            year: z.number().int(),
            month: z.number().int().min(1).max(12),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const apiKey = process.env.CLOUDBEDS_API_KEY;
        const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
        if (!apiKey || !propertyId) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para consultar la estimación mensual.",
          });
        }
        if (!input) return fetchCloudbedsMonthlyForecast(apiKey, propertyId);
        try {
          const referenceDate = hostelForecastReferenceDate(input.year, input.month);
          return fetchCloudbedsMonthlyForecast(apiKey, propertyId, referenceDate);
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: error instanceof Error ? error.message : "El mes de previsión no es válido.",
          });
        }
      }),
    stats: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string(),
          endDate: z.string(),
        })
      )
      .query(async ({ input }) => {
        return db.getDashboardStats(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
    supplierExpenses: adminProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string(),
          endDate: z.string(),
        })
      )
      .query(async ({ input }) => {
        return db.getSupplierExpenses(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
    trend: adminProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string(),
          endDate: z.string(),
        })
      )
      .query(async ({ input }) => {
        return db.getDashboardTrend(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
    hoursWorked: protectedProcedure
      .input(
        z.object({
          userId: z.number(),
          startDate: z.string(),
          endDate: z.string(),
        })
      )
      .query(async ({ input }) => {
        return db.getHoursWorkedByUser(
          input.userId,
          input.startDate,
          input.endDate
        );
      }),
    dailyWithdrawals: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string(),
          endDate: z.string(),
        })
      )
      .query(async ({ input }) => {
        return db.getDailyWithdrawals(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
    storeDailyStats: adminProcedure
      .input(z.object({
        date: z.string().refine(isValidStoreBusinessDate, {
          message: "Indica una fecha real en formato AAAA-MM-DD",
        }),
      }))
      .query(async ({ input }) => {
        const now = new Date();
        if (input.date > currentLoyverseOperationalDate(now)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "La fecha no puede ser posterior a la jornada operativa actual",
          });
        }
        return fetchStoreDailyStats(input.date, now);
      }),
    provisionalExternalCash: adminProcedure.query(async () => {
      const now = new Date();
      const loyverseDate = currentLoyverseOperationalDate(now);
      const cloudbedsDate = madridDateParts(now).date;
      const cloudbedsApiKey = process.env.CLOUDBEDS_API_KEY;
      const cloudbedsPropertyId = process.env.CLOUDBEDS_PROPERTY_ID;

      const tienda = await fetchStoreDailyStats(loyverseDate, now);

      const hostel = await (async () => {
        if (!cloudbedsApiKey || !cloudbedsPropertyId)
          return {
            status: "not_configured" as const,
            serviceDate: cloudbedsDate,
            total: "0.00",
            paymentCount: 0,
            payments: [],
          };
        try {
          const payments = await fetchCloudbedsTransactions(
            cloudbedsApiKey,
            cloudbedsPropertyId,
            cloudbedsDate,
            cloudbedsDate
          );
          const row = aggregateCloudbedsPaymentsByOperationalDay(
            payments,
            0,
            cloudbedsPropertyId
          ).find(item => item.businessDate === cloudbedsDate);
          const paymentDetails = getCloudbedsDashboardPayments(
            payments,
            cloudbedsDate
          );
          return {
            status: "ready" as const,
            serviceDate: cloudbedsDate,
            total: row?.totalSales ?? "0.00",
            paymentCount: paymentDetails.length,
            payments: paymentDetails,
          };
        } catch {
          return {
            status: "unavailable" as const,
            serviceDate: cloudbedsDate,
            total: "0.00",
            paymentCount: 0,
            payments: [],
          };
        }
      })();

      return { generatedAt: now.toISOString(), tienda, hostel };
    }),
  }),

  // ==================== CASH CLOSINGS (Cierres de Caja Detallados) ====================
  cashClosings: router({
    list: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getCashClosingsByBusiness(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
    getByDate: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          date: z.string(),
        })
      )
      .query(async ({ input }) => {
        return db.getCashClosingByDate(input.businessId, input.date);
      }),
    getOrCreate: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          date: z.string(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        return db.getOrCreateCashClosing(
          input.businessId,
          ctx.user.id,
          input.date
        );
      }),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          coins010: z.number().optional(),
          coins020: z.number().optional(),
          coins050: z.number().optional(),
          coins100: z.number().optional(),
          coins200: z.number().optional(),
          bills5: z.number().optional(),
          bills10: z.number().optional(),
          bills20: z.number().optional(),
          bills50: z.number().optional(),
          totalCash: z.string().optional(),
          totalCards: z.string().optional(),
          zReading: z.string().optional(),
          prepaidBooking: z.string().optional(),
          withdrawnCash: z.string().optional(),
          withdrawnCards: z.string().optional(),
          expectedTotal: z.string().optional(),
          actualTotal: z.string().optional(),
          difference: z.string().optional(),
          changeForNextDay: z.string().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateCashClosing(id, data);
        return { success: true };
      }),
    close: protectedProcedure
      .input(
        z.object({
          id: z.number(),
        })
      )
      .mutation(async ({ input }) => {
        await db.closeCashClosing(input.id);
        return { success: true };
      }),
    reopen: protectedProcedure
      .input(
        z.object({
          id: z.number(),
        })
      )
      .mutation(async ({ input }) => {
        await db.reopenCashClosing(input.id);
        return { success: true };
      }),
    exportCSV: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string(),
          endDate: z.string(),
        })
      )
      .query(async ({ input }) => {
        return db.exportCashClosingsToCSV(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
    importLoyverseZ: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        })
      )
      .mutation(async ({ input }) => {
        const accessToken = process.env.LOYVERSE_ACCESS_TOKEN;
        if (!accessToken) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Falta configurar el token de acceso de Loyverse",
          });
        }
        const business = (await db.getAllBusinesses()).find(
          item => item.id === input.businessId
        );
        if (business?.code !== "tienda") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "La importación de Z de Loyverse solo está disponible para la caja de Tienda",
          });
        }
        const { start, end } = getLoyverseOperationalWindow(input.date);
        const receipts = await fetchLoyverseReceipts(accessToken, start, end);
        const total = receipts.reduce(
          (sum, receipt) => sum + Number(receipt.total_money || 0),
          0
        );
        return {
          zReading: total.toFixed(2),
          receiptCount: receipts.length,
          windowStart: start,
          windowEnd: end,
        };
      }),
    importCloudbedsZ: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        })
      )
      .mutation(async ({ input }) => {
        const apiKey = process.env.CLOUDBEDS_API_KEY;
        const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
        if (!apiKey || !propertyId)
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para importar la Z de Cloudbeds",
          });
        const business = (await db.getAllBusinesses()).find(
          item => item.id === input.businessId
        );
        if (business?.code !== "hostel")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "La importación de Z de Cloudbeds solo está disponible para la caja de Hostel",
          });
        const transactions = await fetchCloudbedsTransactions(
          apiKey,
          propertyId,
          input.date,
          input.date
        );
        const record = aggregateCloudbedsPaymentsByOperationalDay(
          transactions,
          0,
          propertyId
        ).find(item => item.businessDate === input.date);
        const paymentCount = record
          ? (JSON.parse(record.rawData || "[]") as unknown[]).length
          : 0;
        return {
          zReading: record?.totalSales ?? "0.00",
          paymentCount,
          serviceDate: input.date,
        };
      }),
    importCloudbedsBookingPrepayment: protectedProcedure
      .input(
        z.object({
          businessId: z.number(),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        })
      )
      .mutation(async ({ input }) => {
        const apiKey = process.env.CLOUDBEDS_API_KEY;
        const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
        if (!apiKey || !propertyId)
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para importar el prepago Booking",
          });
        const business = (await db.getAllBusinesses()).find(
          item => item.id === input.businessId
        );
        if (business?.code !== "hostel")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "La importación de prepago Booking de Cloudbeds solo está disponible para la caja de Hostel",
          });
        const transactions = await fetchCloudbedsTransactions(
          apiKey,
          propertyId,
          input.date,
          input.date
        );
        const result = getCloudbedsBookingPrepayment(transactions, input.date);
        return {
          prepaidBooking: result.total,
          paymentCount: result.paymentCount,
          serviceDate: input.date,
        };
      }),
  }),

  // ==================== CASH MOVEMENTS ====================
  cashMovements: router({
    list: protectedProcedure
      .input(
        z.object({
          cashClosingId: z.number(),
        })
      )
      .query(async ({ input }) => {
        return db.getCashMovementsByClosing(input.cashClosingId);
      }),
    create: protectedProcedure
      .input(
        z.object({
          cashClosingId: z.number(),
          type: z.enum(["in", "out"]),
          description: z.string(),
          amount: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.createCashMovement(input);
        return { success: true, id };
      }),
    delete: protectedProcedure
      .input(
        z.object({
          id: z.number(),
        })
      )
      .mutation(async ({ input }) => {
        await db.deleteCashMovement(input.id);
        return { success: true };
      }),
  }),

  // ==================== NOTIFICATIONS ====================
  notifications: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      return db.getNotificationsByUser(ctx.user.id);
    }),
    unreadCount: protectedProcedure.query(async ({ ctx }) => {
      return db.getUnreadNotificationsCount(ctx.user.id);
    }),
    markAsRead: protectedProcedure
      .input(
        z.object({
          id: z.number(),
        })
      )
      .mutation(async ({ input }) => {
        await db.markNotificationAsRead(input.id);
        return { success: true };
      }),
    markAllAsRead: protectedProcedure.mutation(async ({ ctx }) => {
      await db.markAllNotificationsAsRead(ctx.user.id);
      return { success: true };
    }),
  }),

  // ==================== SETTINGS (Configuración) ====================
  settings: router({
    getSMTP: adminProcedure.query(async () => {
      const { getSMTPConfig } = await import("./email");
      const config = await getSMTPConfig();
      // Don't return password for security
      if (config) {
        return { ...config, password: config.password ? "********" : "" };
      }
      return null;
    }),
    saveSMTP: adminProcedure
      .input(
        z.object({
          host: z.string(),
          port: z.number(),
          secure: z.boolean(),
          user: z.string(),
          password: z.string(),
          fromEmail: z.string(),
          fromName: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        const { saveSMTPConfig, getSMTPConfig } = await import("./email");
        // If password is masked, keep the old one
        if (input.password === "********") {
          const oldConfig = await getSMTPConfig();
          if (oldConfig) {
            input.password = oldConfig.password;
          }
        }
        await saveSMTPConfig(input);
        return { success: true };
      }),
    testSMTP: adminProcedure
      .input(
        z.object({
          host: z.string(),
          port: z.number(),
          secure: z.boolean(),
          user: z.string(),
          password: z.string(),
          fromEmail: z.string(),
          fromName: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        const { testSMTPConnection, getSMTPConfig } = await import("./email");
        // If password is masked, use the old one
        if (input.password === "********") {
          const oldConfig = await getSMTPConfig();
          if (oldConfig) {
            input.password = oldConfig.password;
          }
        }
        return testSMTPConnection(input);
      }),

    // App Settings (OpenAI, etc.)
    get: protectedProcedure
      .input(z.object({ key: z.string() }))
      .query(async ({ input }) => {
        return db.getSetting(input.key);
      }),
    getAll: adminProcedure.query(async () => {
      return db.getAllSettings();
    }),
    upsert: adminProcedure
      .input(
        z.object({
          key: z.string(),
          value: z.string(),
          description: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        await db.upsertSetting(input.key, input.value, input.description);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ key: z.string() }))
      .mutation(async ({ input }) => {
        await db.deleteSetting(input.key);
        return { success: true };
      }),
  }),

  // ==================== ROOM STATUS ====================
  roomStatus: router({
    getByDate: housekeepingProcedure
      .input(
        z.object({
          date: z.string(),
        })
      )
      .query(async ({ input }) => {
        return db.getRoomStatusByDate(input.date);
      }),
    update: housekeepingProcedure
      .input(
        z.object({
          roomNumber: z.string(),
          date: z.string(),
          status: z.enum(["checkout", "continues", "empty", "ready"]),
          beds: z.number().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const statuses = await db.getRoomStatusByDate(input.date);
        const previousStatus = statuses.find(
          room => room.roomNumber === input.roomNumber
        )?.status;
        const room = await db.updateRoomStatus({
          ...input,
          updatedBy: ctx.user.id,
        });
        let notifiedUsers = 0;
        if (shouldCreateCheckoutNotification(previousStatus, input.status)) {
          const housekeepingUsers = (await db.getAllUsers()).filter(
            user => user.role === "housekeeping"
          );
          const notification = checkoutNotificationContent(
            input.roomNumber,
            input.date
          );
          await Promise.all(
            housekeepingUsers.map(async user => {
              await db.createNotification({ userId: user.id, ...notification });
            })
          );
          notifiedUsers = housekeepingUsers.length;
        }
        return { room, notifiedUsers };
      }),
  }),

  // ==================== OTROS GASTOS ====================
  otrosGastos: router({
    list: adminProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.listOtrosGastos(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
    create: adminProcedure
      .input(
        z.object({
          businessId: z.number(),
          type: z.enum(["gasto", "ingreso"]),
          concepto: z.string(),
          categoria: z.enum([
            "sueldos",
            "seguridad_social",
            "impuestos",
            "seguros",
            "otros",
          ]),
          categoriaOtros: z.string().optional(),
          importe: z.string(),
          paymentMethod: z
            .enum([
              "cuenta_bancaria",
              "tarjeta",
              "ana",
              "juanlu",
              "caja_hostel",
              "caja_tienda",
              "caja_fuerte",
              "caja_fuerte_cambio",
              "otros",
            ])
            .optional(),
          fecha: z.string(),
          notas: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const id = await db.createOtroGasto({
          ...input,
          createdBy: ctx.user.id,
        });
        return { success: true, id };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          businessId: z.number().optional(),
          type: z.enum(["gasto", "ingreso"]).optional(),
          concepto: z.string().optional(),
          categoria: z
            .enum([
              "sueldos",
              "seguridad_social",
              "impuestos",
              "seguros",
              "otros",
            ])
            .optional(),
          categoriaOtros: z.string().optional(),
          importe: z.string().optional(),
          paymentMethod: z
            .enum([
              "cuenta_bancaria",
              "tarjeta",
              "ana",
              "juanlu",
              "caja_hostel",
              "caja_tienda",
              "caja_fuerte",
              "caja_fuerte_cambio",
              "otros",
            ])
            .optional(),
          fecha: z.string().optional(),
          notas: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateOtroGasto(id, data);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteOtroGasto(input.id);
        return { success: true };
      }),
    getTotal: adminProcedure
      .input(
        z.object({
          businessId: z.number(),
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getTotalOtrosGastos(
          input.businessId,
          input.startDate,
          input.endDate
        );
      }),
  }),

  // ==================== SAFE BOXES (Cajas Fuertes) ====================
  safeBoxes: router({
    list: adminProcedure
      .input(
        z.object({
          businessId: z.number(),
          limit: z.number().optional(),
        })
      )
      .query(async ({ input }) => {
        return db.getSafeBoxMovements(input.businessId, input.limit);
      }),
    create: adminProcedure
      .input(
        z.object({
          businessId: z.number(),
          date: z.string(),
          type: z.enum([
            "entrada_efectivo_caja",
            "salida_efectivo_cambio",
            "entrada_salida_bbva",
            "descuadres",
            "sueldos",
            "pago_proveedor",
            "ajuste",
            "caja_semana",
            "es_efectivo_cf_hostel",
            "es_efectivo_cf_tienda",
          ]),
          concept: z.string().optional(),
          amount: z.string(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        await db.createSafeBoxMovement({ ...input, createdBy: ctx.user.id });
        return { success: true };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          date: z.string().optional(),
          type: z
            .enum([
              "entrada_efectivo_caja",
              "salida_efectivo_cambio",
              "entrada_salida_bbva",
              "descuadres",
              "sueldos",
              "pago_proveedor",
              "ajuste",
              "caja_semana",
              "es_efectivo_cf_hostel",
              "es_efectivo_cf_tienda",
            ])
            .optional(),
          concept: z.string().optional(),
          amount: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateSafeBoxMovement(id, data);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteSafeBoxMovement(input.id);
        return { success: true };
      }),
    updateCheckStatus: adminProcedure
      .input(
        z.object({
          id: z.number(),
          checkStatus: z.enum(["unchecked", "correct", "incorrect"]),
        })
      )
      .mutation(async ({ input }) => {
        await db.updateSafeBoxCheckStatus(input.id, input.checkStatus);
        return { success: true };
      }),
  }),

  // ==================== ACCESS CODES (Códigos de Acceso) ====================
  accessCodes: router({
    list: protectedProcedure.query(async () => {
      return db.getAllAccessCodes();
    }),
    create: adminProcedure
      .input(
        z.object({
          roomNumber: z.string(),
          roomCode: z.string(),
          roomType: z.string(),
          floor: z.string(),
          floorLevel: z.string(),
          entranceCode: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.createAccessCode(input);
        return { success: true, id };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          roomNumber: z.string().optional(),
          roomCode: z.string().optional(),
          roomType: z.string().optional(),
          floor: z.string().optional(),
          floorLevel: z.string().optional(),
          entranceCode: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateAccessCode(id, data);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteAccessCode(input.id);
        return { success: true };
      }),
    updateEntrance: adminProcedure
      .input(
        z.object({
          entranceCode: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        await db.updateEntranceCode(input.entranceCode);
        return { success: true };
      }),
  }),

  // ==================== WEEKLY SUMMARY (Resumen Semanal) ====================
  weeklySummary: router({
    // Cash Envelopes
    getCashEnvelopes: protectedProcedure
      .input(
        z.object({
          weekStart: z.string(), // YYYY-MM-DD
        })
      )
      .query(async ({ input }) => {
        return db.getWeeklyCashEnvelopes(input.weekStart);
      }),
    upsertCashEnvelope: adminProcedure
      .input(
        z.object({
          weekStart: z.string(),
          dayOfWeek: z.number().min(1).max(7),
          expectedCash: z.string(),
          actualCash: z.string(),
          difference: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.upsertWeeklyCashEnvelope(input);
        return { success: true, id };
      }),

    // Availability Sources
    listSources: protectedProcedure.query(async () => {
      return db.getAllAvailabilitySources();
    }),
    createSource: adminProcedure
      .input(
        z.object({
          name: z.string(),
          type: z.enum(["bank", "cash_register", "safe"]),
          displayOrder: z.number().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.createAvailabilitySource(input);
        return { success: true, id };
      }),
    updateSource: adminProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().optional(),
          type: z.enum(["bank", "cash_register", "safe"]).optional(),
          displayOrder: z.number().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateAvailabilitySource(id, data);
        return { success: true };
      }),
    deleteSource: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteAvailabilitySource(input.id);
        return { success: true };
      }),

    // Availability Records
    getAvailabilityRecords: protectedProcedure
      .input(
        z.object({
          weekStart: z.string(), // YYYY-MM-DD
        })
      )
      .query(async ({ input }) => {
        return db.getWeeklyAvailabilityRecords(input.weekStart);
      }),
    upsertAvailabilityRecord: adminProcedure
      .input(
        z.object({
          weekStart: z.string(),
          sourceId: z.number(),
          amount: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.upsertWeeklyAvailabilityRecord(input);
        return { success: true, id };
      }),
    getAllAvailabilityRecords: protectedProcedure.query(async () => {
      return db.getAllWeeklyAvailabilityRecords();
    }),
  }),

  // ==================== HISTORICAL CASH DATA ====================
  historicalCash: router({
    // Get all historical data (2014-2025)
    getHistoricalData: adminProcedure.query(async () => {
      return db.getAllHistoricalCashData();
    }),
    // Get historical data by year
    getByYear: adminProcedure
      .input(z.object({ year: z.number() }))
      .query(async ({ input }) => {
        return db.getHistoricalCashDataByYear(input.year);
      }),
    // Get aggregated data for graphics view
    getAggregatedData: adminProcedure.query(async () => {
      return db.getAggregatedHistoricalData();
    }),
    // Import historical data (for initial setup)
    importData: adminProcedure
      .input(
        z.object({
          year: z.number(),
          month: z.number(),
          businessType: z.enum(["hostel", "tienda"]),
          totalZ: z.string(),
          totalCash: z.string(),
          totalCards: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        await db.insertHistoricalCashData(input);
        return { success: true };
      }),
    // Get current year data from cash_closings (2026+)
    getCurrentYearData: adminProcedure
      .input(z.object({ year: z.number() }))
      .query(async ({ input }) => {
        return db.getCurrentYearCashData(input.year);
      }),
    getCurrentYearDailyData: adminProcedure
      .input(z.object({ year: z.number() }))
      .query(async ({ input }) => {
        return db.getCurrentYearDailyCashSales(input.year);
      }),
  }),

  // ==================== INVENTORY PRODUCTS ====================
  inventoryProducts: router({
    list: adminProcedure.query(async () => {
      return db.getAllInventoryProducts();
    }),
    create: adminProcedure
      .input(
        z.object({
          handle: z.string().optional(),
          ref: z.string().optional(),
          name: z.string(),
          category: z.string().optional(),
          cost: z.string(),
          price: z.string(),
          inStock: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.createInventoryProduct(input);
        return { success: true, id };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          handle: z.string().optional(),
          ref: z.string().optional(),
          name: z.string().optional(),
          category: z.string().optional(),
          cost: z.string().optional(),
          price: z.string().optional(),
          inStock: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateInventoryProduct(id, data);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteInventoryProduct(input.id);
        return { success: true };
      }),
    importCSV: adminProcedure
      .input(
        z.object({
          products: z.array(
            z.object({
              handle: z.string().optional(),
              ref: z.string().optional(),
              name: z.string(),
              category: z.string().optional(),
              cost: z.string(),
              price: z.string(),
              inStock: z.string(),
            })
          ),
        })
      )
      .mutation(async ({ input }) => {
        await db.replaceAllInventoryProducts(input.products);
        return { success: true };
      }),
    syncLoyverse: adminProcedure.mutation(async () => {
      const accessToken = process.env.LOYVERSE_ACCESS_TOKEN?.trim();
      if (!accessToken) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Falta configurar el token de acceso de Loyverse",
        });
      }
      const products = await fetchLoyverseInventory(accessToken);
      const result = await db.syncLoyverseInventoryProducts(products);
      return { ...result, syncedAt: new Date().toISOString() };
    }),
    loyverseBindings: adminProcedure.query(async () => {
      return db.getLoyverseOrderProductBindings();
    }),
    setLoyverseBinding: adminProcedure
      .input(
        z.object({
          templateKey: z.string().min(1).max(160),
          loyverseProductHandle: z.string().max(160).nullable(),
        })
      )
      .mutation(async ({ input }) => {
        await db.setLoyverseOrderProductBinding(
          input.templateKey,
          input.loyverseProductHandle
        );
        return { success: true };
      }),
  }),

  // ==================== ORDERS (Pedidos) ====================
  ordersPedidos: router({
    list: adminProcedure.query(async () => {
      return db.getAllOrdersWithItems();
    }),
    getById: adminProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        return db.getOrderWithItemsById(input.id);
      }),
    create: adminProcedure
      .input(
        z.object({
          supplierName: z.string(),
          estimatedDate: z.string().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const id = await db.createOrderWithSupplier({
          ...input,
          userId: ctx.user.id,
        });
        return { success: true, id };
      }),
    update: adminProcedure
      .input(
        z.object({
          id: z.number(),
          supplierName: z.string().optional(),
          estimatedDate: z.string().optional(),
          isOrdered: z.boolean().optional(),
          isReceived: z.boolean().optional(),
          notes: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateOrderStatus(id, data);
        return { success: true };
      }),
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteOrderWithItems(input.id);
        return { success: true };
      }),
    addItem: adminProcedure
      .input(
        z.object({
          orderId: z.number(),
          productName: z.string(),
          quantity: z.string(),
          unit: z.string().optional(),
          unitsPerPackage: z.string().max(32).optional(),
          loyverseProductHandle: z.string().max(160).optional(),
          loyverseStockAtSelection: z.string().max(32).optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.createOrderItemForProduct(input);
        return { success: true, id };
      }),
    updateItem: adminProcedure
      .input(
        z.object({
          id: z.number(),
          productName: z.string().optional(),
          quantity: z.string().optional(),
          unit: z.string().optional(),
          unitsPerPackage: z.string().max(32).optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateOrderItemDetails(id, data);
        return { success: true };
      }),
    deleteItem: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteOrderItemById(input.id);
        return { success: true };
      }),
  }),

  // ==================== CHEF SANDWICH ORDERS ====================
  chefOrders: router({
    previousWeekSales: adminProcedure.query(async () => {
      return fetchBocatasPreviousWeekSales();
    }),
    list: adminProcedure.query(async () => {
      return db.getAllChefOrders();
    }),
    getLatest: adminProcedure.query(async () => {
      return db.getLatestChefOrder();
    }),
    create: adminProcedure
      .input(
        z.object({
          orderDate: z.string(),
          burguerBoxes: z.number().optional(),
          burguerUnits: z.number().optional(),
          mojoBoxes: z.number().optional(),
          mojoUnits: z.number().optional(),
          serranitoBoxes: z.number().optional(),
          serranitoUnits: z.number().optional(),
          lomoWBoxes: z.number().optional(),
          lomoWUnits: z.number().optional(),
          frankfurtBoxes: z.number().optional(),
          frankfurtUnits: z.number().optional(),
          tortillaBoxes: z.number().optional(),
          tortillaUnits: z.number().optional(),
          empanadoBoxes: z.number().optional(),
          empanadoUnits: z.number().optional(),
          bbqBoxes: z.number().optional(),
          bbqUnits: z.number().optional(),
          polloBaconBoxes: z.number().optional(),
          polloBaconUnits: z.number().optional(),
          carbonaraBoxes: z.number().optional(),
          carbonaraUnits: z.number().optional(),
          yorkBoxes: z.number().optional(),
          yorkUnits: z.number().optional(),
          serranoBoxes: z.number().optional(),
          serranoUnits: z.number().optional(),
          piripiBoxes: z.number().optional(),
          piripiUnits: z.number().optional(),
          tostaBarbacoa: z.number().optional(),
          tostaCarbonara: z.number().optional(),
          tostaPolloBoxes: z.number().optional(),
          tostaPolloUnits: z.number().optional(),
          tostaRuloCabra: z.number().optional(),
          tosta3Quesos: z.number().optional(),
          tostaYork: z.number().optional(),
          bocapizzaYork: z.number().optional(),
          bocapizzaBacon: z.number().optional(),
          bocapizzaBBQ: z.number().optional(),
          bocapizza4Q: z.number().optional(),
          bocapizzaAtun: z.number().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const id = await db.createChefOrder(input);
        return { success: true, id };
      }),
  }),

  // ==================== CHECK-IN ====================
  checkin: router({
    messages: reservationMessageFlowRouter,
    tablet: router({
      getLegalSettings: tabletProcedure.query(async () => {
        const settings = await db.getHostelSettings();
        return {
          hostelName: settings?.hostelName || "The Spot Central Hostel",
          termsUrlEs: settings?.termsUrlEs || "",
          termsUrlEn: settings?.termsUrlEn || "",
          privacyUrlEs: settings?.privacyUrlEs || "",
          privacyUrlEn: settings?.privacyUrlEn || "",
        };
      }),
      registerGroup: tabletProcedure
        .input(
          z.object({
            language: z.enum(["es", "en"]),
            guests: z
              .array(
                z.object({
                  firstName: z.string().trim().min(1),
                  lastName: z.string().trim().min(1),
                  documentType: z.enum([
                    "NIF",
                    "NIE",
                    "CAR",
                    "ID",
                    "PAS",
                    "OTRO",
                  ]),
                  documentNumber: z.string().trim().min(1),
                  documentSupport: z.string().trim().optional(),
                  nationality: z.string().trim().min(1),
                  gender: z.enum(["Hombre", "Mujer", "Otro"]),
                  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
                  documentExpiry: z.string().optional(),
                  street: z.string().trim().min(1),
                  addressExtra: z.string().trim().optional(),
                  postalCode: z.string().trim().min(1),
                  city: z.string().trim().min(1),
                  province: z.string().trim().optional(),
                  country: z.string().trim().min(1),
                  phone: z.string().trim().min(1),
                  email: z.string().email(),
                  signature: z.string().min(100),
                  acceptedTerms: z.literal(true),
                  acceptedPrivacy: z.literal(true),
                })
              )
              .min(1)
              .max(12),
          })
        )
        .mutation(async ({ input, ctx }) => {
          input.guests.forEach(guest =>
            assertRequiredDocumentSupport(
              guest.documentType,
              guest.nationality,
              guest.documentSupport
            )
          );
          input.guests.forEach(guest => assertAllowedGuestBirthDate(guest.birthDate));
          const groupId = `tablet-${randomBytes(12).toString("hex")}`;
          const stayDates = getMadridStayDates();
          const guestIds: number[] = [];
          for (let index = 0; index < input.guests.length; index += 1) {
            const guest = input.guests[index];
            const guestId = await db.createGuest({
              ...guest,
              documentSupport:
                normalizedDocumentSupport(
                  guest.documentType,
                  guest.nationality,
                  guest.documentSupport
                ) || null,
              documentExpiry: guest.documentExpiry || null,
              addressExtra: guest.addressExtra || null,
              province: guest.province || null,
              reservationNumber: null,
              reservationOrigin: "Walk In",
              checkInDate: stayDates.checkInDate,
              checkOutDate: stayDates.checkOutDate,
              roomNumber: null,
              roomType: null,
              paymentType: "EFECT",
              amountPaid: "0",
              amountPending: "0",
              numberOfGuests: input.guests.length,
              signature: guest.signature,
              acceptedTerms: guest.acceptedTerms,
              acceptedPrivacy: guest.acceptedPrivacy,
              isMainGuest: index === 0,
              groupId,
              status: "completed",
              checkinType: "presencial",
              language: input.language,
              sendCodes: false,
              createdBy: ctx.user.id,
            });
            guestIds.push(guestId);
            const { generateGuestPDF } = await import("./generateGuestPDF");
            await generateGuestPDF(guestId);
          }
          return { success: true, guestIds, groupId };
        }),
      scanDocument: tabletProcedure
        .input(
          z.object({
            imageData: z.string().min(100).max(12_000_000),
            contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
          })
        )
        .mutation(async ({ input }) => {
          const apiKeySetting = await db.getSetting("openai_api_key");
          if (!apiKeySetting?.settingValue) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: "La clave de OpenAI no está configurada",
            });
          }
          const response = await fetch(
            "https://api.openai.com/v1/chat/completions",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKeySetting.settingValue}`,
              },
              body: JSON.stringify({
                model: "gpt-4o",
                response_format: { type: "json_object" },
                messages: [
                  {
                    role: "system",
                    content:
                      "Extract only legible guest-registration data from a Spanish DNI, NIE, driving licence, passport, or national ID. Return valid JSON with fields firstName,lastName,documentType (NIF,NIE,CAR,PAS,OTRO),documentNumber,documentSupport,nationality (ISO 3),gender (Hombre,Mujer,Otro),birthDate (YYYY-MM-DD),documentExpiry (YYYY-MM-DD or empty),street,postalCode,city,province,country (ISO 3),phone,email. Use CAR only for a Spanish driving licence. Never invent values: use an empty string when unavailable.",
                  },
                  {
                    role: "user",
                    content: [
                      {
                        type: "text",
                        text: "Read this identity document. The image is used only for this request and must not be retained.",
                      },
                      {
                        type: "image_url",
                        image_url: { url: input.imageData, detail: "high" },
                      },
                    ],
                  },
                ],
              }),
            }
          );
          if (!response.ok)
            throw new TRPCError({
              code: "BAD_GATEWAY",
              message: "No se pudo analizar el documento",
            });
          const completion = (await response.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const content = completion.choices?.[0]?.message?.content || "{}";
          let extracted: Record<string, string> = {};
          try {
            extracted = JSON.parse(content);
          } catch {
            throw new TRPCError({
              code: "BAD_GATEWAY",
              message: "No se pudo interpretar el documento",
            });
          }
          return { fields: extracted };
        }),
    }),
    // Guests
    guests: router({
      list: protectedProcedure.query(async () => {
        return db.getAllGuests();
      }),
      search: protectedProcedure
        .input(
          z.object({
            search: z.string().optional(),
            startDate: z.string().optional(),
            endDate: z.string().optional(),
            status: z.string().optional(),
          })
        )
        .query(async ({ input }) => {
          return db.searchGuests(input);
        }),
      getById: protectedProcedure
        .input(z.object({ id: z.number() }))
        .query(async ({ input }) => {
          return db.getGuestById(input.id);
        }),
      create: publicProcedure
        .input(
          z.object({
            firstName: z.string(),
            lastName: z.string(),
            documentNumber: z.string(),
            documentSupport: z.string().optional(),
            documentType: z.string().optional(),
            gender: z.enum(["Hombre", "Mujer", "Otro"]).optional(),
            nationality: z.string().optional(),
            birthDate: z.string().optional(),
            documentExpiry: z.string().optional(),
            relationship: z.enum(["HJ", "NI", "SB", "PM", "AB", "HR", "TU", "OT"]).optional(),
            street: z.string().optional(),
            addressExtra: z.string().optional(),
            postalCode: z.string().optional(),
            city: z.string().optional(),
            province: z.string().optional(),
            country: z.string().optional(),
            phone: z.string().optional(),
            phoneExtra: z.string().optional(),
            email: z.string().optional(),
            reservationNumber: z.string().optional(),
            checkInDate: z.string().optional(),
            checkOutDate: z.string().optional(),
            roomNumber: z.string().optional(),
            roomType: z.string().optional(),
            roomCode: z.string().optional(),
            entranceCode: z.string().optional(),
            numberOfRooms: z.number().optional(),
            hasInternet: z.boolean().optional(),
            accommodationType: z
              .enum([
                "S.A. (Solo Aloj.)",
                "A.D. (Aloj. y Desayuno)",
                "M.P. (Media Pensión)",
                "P.C. (Pensión Completa)",
              ])
              .optional(),
            reservationOrigin: z
              .enum([
                "Walk In",
                "Booking.com",
                "Airbnb",
                "Expedia",
                "Website",
                "Phone",
                "Email",
                "Other",
              ])
              .optional(),
            paymentType: z
              .enum([
                "EFECT",
                "TARJT",
                "TRANS",
                "PLATF",
                "MOVIL",
                "TREG",
                "DESTI",
                "OTRO",
              ])
              .optional(),
            paymentDate: z.string().optional(),
            amountPaid: z.string().optional(),
            amountPending: z.string().optional(),
            paymentHolder: z.string().optional(),
            paymentMethod: z.string().optional(),
            numberOfGuests: z.number().optional(),
            signature: z.string().optional(),
            acceptedTerms: z.boolean().optional(),
            acceptedPrivacy: z.boolean().optional(),
            isMainGuest: z.boolean().optional(),
            groupId: z.string().optional(),
            status: z
              .enum(["pending", "completed", "online", "cancelled"])
              .optional(),
            checkinType: z
              .enum(["presencial", "anticipado", "online"])
              .optional(),
            language: z.enum(["es", "en"]).optional(),
          })
        )
        .mutation(async ({ input, ctx }) => {
          assertRequiredDocumentSupport(
            input.documentType,
            input.nationality,
            input.documentSupport
          );
          assertAllowedGuestBirthDate(input.birthDate);
          // Para check-ins públicos (anticipado), createdBy será null
          const id = await db.createGuest({
            ...input,
            documentSupport: normalizedDocumentSupport(
              input.documentType,
              input.nationality,
              input.documentSupport
            ),
            createdBy: ctx.user?.id || null,
          });

          let recordPdfUrl: string | null = null;
          // Generar PDF automáticamente si el check-in está completado
          if (input.status === "completed") {
            const { generateGuestPDF, getGuestRecordPublicUrl } = await import("./generateGuestPDF");
            const recordPdfPath = await generateGuestPDF(id);
            recordPdfUrl = recordPdfPath ? getGuestRecordPublicUrl(recordPdfPath) : null;
          }

          // Si es check-in anticipado y tiene email, enviar confirmación
          if (input.checkinType === "anticipado" && input.email) {
            const {
              sendCheckinAnticipadoConfirmation,
              sendCheckinAnticipadoNotificationToReception,
            } = await import("./email");

            // Enviar confirmación al huésped
            await sendCheckinAnticipadoConfirmation({
              firstName: input.firstName,
              lastName: input.lastName,
              email: input.email,
              documentNumber: input.documentNumber,
              checkInDate: input.checkInDate,
              language: input.language || "es",
            });

            // Enviar notificación a recepción
            await sendCheckinAnticipadoNotificationToReception({
              firstName: input.firstName,
              lastName: input.lastName,
              email: input.email,
              phone: input.phone,
              documentNumber: input.documentNumber,
              nationality: input.nationality,
              checkInDate: input.checkInDate,
              checkOutDate: input.checkOutDate,
              reservationNumber: input.reservationNumber,
              documentType: input.documentType,
              documentSupport: input.documentSupport,
              gender: input.gender,
              birthDate: input.birthDate,
              street: input.street,
              addressExtra: input.addressExtra,
              postalCode: input.postalCode,
              city: input.city,
              province: input.province,
              country: input.country,
              roomNumber: input.roomNumber,
              roomType: input.roomType,
              reservationOrigin: input.reservationOrigin,
              numberOfGuests: input.numberOfGuests,
            });
          }

          return { success: true, id, recordPdfUrl };
        }),
      update: protectedProcedure
        .input(
          z.object({
            id: z.number(),
            firstName: z.string().optional(),
            lastName: z.string().optional(),
            documentNumber: z.string().optional(),
            documentSupport: z.string().optional(),
            documentType: z.string().optional(),
            gender: z.enum(["Hombre", "Mujer", "Otro"]).optional(),
            nationality: z.string().optional(),
            birthDate: z.string().optional(),
            documentExpiry: z.string().optional(),
            relationship: z.enum(["HJ", "NI", "SB", "PM", "AB", "HR", "TU", "OT"]).optional(),
            street: z.string().optional(),
            addressExtra: z.string().optional(),
            postalCode: z.string().optional(),
            city: z.string().optional(),
            province: z.string().optional(),
            country: z.string().optional(),
            phone: z.string().optional(),
            phoneExtra: z.string().optional(),
            email: z.string().optional(),
            reservationNumber: z.string().optional(),
            checkInDate: z.string().optional(),
            checkOutDate: z.string().optional(),
            roomNumber: z.string().optional(),
            roomType: z.string().optional(),
            roomCode: z.string().optional(),
            entranceCode: z.string().optional(),
            numberOfRooms: z.number().optional(),
            hasInternet: z.boolean().optional(),
            accommodationType: z
              .enum([
                "S.A. (Solo Aloj.)",
                "A.D. (Aloj. y Desayuno)",
                "M.P. (Media Pensión)",
                "P.C. (Pensión Completa)",
              ])
              .optional(),
            reservationOrigin: z
              .enum([
                "Walk In",
                "Booking.com",
                "Airbnb",
                "Expedia",
                "Website",
                "Phone",
                "Email",
                "Other",
              ])
              .optional(),
            paymentType: z
              .enum([
                "EFECT",
                "TARJT",
                "TRANS",
                "PLATF",
                "MOVIL",
                "TREG",
                "DESTI",
                "OTRO",
              ])
              .optional(),
            paymentDate: z.string().optional(),
            amountPaid: z.string().optional(),
            amountPending: z.string().optional(),
            paymentHolder: z.string().optional(),
            paymentMethod: z.string().optional(),
            numberOfGuests: z.number().optional(),
            signature: z.string().optional(),
            acceptedTerms: z.boolean().optional(),
            acceptedPrivacy: z.boolean().optional(),
            status: z
              .enum(["pending", "completed", "online", "cancelled"])
              .optional(),
          })
        )
        .mutation(async ({ input }) => {
          const { id, ...data } = input;
          assertAllowedGuestBirthDate(data.birthDate);
          await db.updateGuest(id, data);

          let recordPdfUrl: string | null = null;
          // Generar PDF automáticamente si se cambia el status a completed
          if (data.status === "completed") {
            const { generateGuestPDF, getGuestRecordPublicUrl } = await import("./generateGuestPDF");
            const recordPdfPath = await generateGuestPDF(id);
            recordPdfUrl = recordPdfPath ? getGuestRecordPublicUrl(recordPdfPath) : null;
          }

          return { success: true, recordPdfUrl };
        }),
      delete: adminProcedure
        .input(z.object({ id: z.number() }))
        .mutation(async ({ input }) => {
          await db.deleteGuest(input.id);
          return { success: true };
        }),
      deleteMany: adminProcedure
        .input(
          z.object({
            ids: z.array(z.number().int().positive()).min(1).max(100),
          })
        )
        .mutation(async ({ input }) => {
          const deletedCount = await db.deleteGuests(input.ids);
          return { success: true, deletedCount };
        }),
    }),

    // Enlaces públicos de un solo uso para check-in completamente online.
    online: router({
      list: protectedProcedure.query(async () => {
        return db.getOnlineCheckinLinks();
      }),
      createLink: protectedProcedure
        .input(
          z.object({
            email: z
              .string()
              .trim()
              .email()
              .or(z.literal(""))
              .optional()
              .default(""),
            prefilledFirstName: z.string().trim().max(120).optional(),
            prefilledLastName: z.string().trim().max(160).optional(),
            prefilledPhone: z.string().trim().max(80).optional(),
            language: z.enum(["es", "en"]).default("es"),
            reservationNumber: z.string().optional(),
            reservationOrigin: z
              .enum([
                "Walk In",
                "Booking.com",
                "Airbnb",
                "Expedia",
                "Website",
                "Phone",
                "Email",
                "Other",
              ])
              .default("Website"),
            checkInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            checkOutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            roomNumber: z.string().min(1),
            numberOfRooms: z.number().int().min(1).default(1),
            numberOfGuests: z.number().int().min(1).default(1),
            paymentType: z
              .enum([
                "EFECT",
                "TARJT",
                "TRANS",
                "PLATF",
                "MOVIL",
                "TREG",
                "DESTI",
                "OTRO",
              ])
              .default("TRANS"),
            amountPaid: z.string().default("0"),
            amountPending: z.string().default("0"),
          })
        )
        .mutation(async ({ input, ctx }) => {
          if (input.checkOutDate <= input.checkInDate) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "La fecha de salida debe ser posterior a la fecha de llegada",
            });
          }

          const accessCodeList = await db.getAllAccessCodes();
          const room = accessCodeList.find(
            code => code.roomNumber === input.roomNumber
          );
          if (!room || room.roomNumber === "ENTRADA") {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "Selecciona una habitación con códigos de acceso configurados",
            });
          }

          const entrance = accessCodeList.find(
            code => code.roomNumber === "ENTRADA"
          );
          const hostelSettings = await db.getHostelSettings();
          const token = randomBytes(32).toString("hex");
          const linkId = await db.createOnlineCheckinLink({
            token,
            email: input.email.trim().toLowerCase(),
            prefilledFirstName: input.prefilledFirstName?.trim() || null,
            prefilledLastName: input.prefilledLastName?.trim() || null,
            prefilledPhone: input.prefilledPhone?.trim() || null,
            language: input.language,
            reservationNumber: input.reservationNumber?.trim() || null,
            reservationOrigin: input.reservationOrigin,
            checkInDate: input.checkInDate,
            checkOutDate: input.checkOutDate,
            roomNumber: room.roomNumber,
            roomType: room.roomType,
            roomCode: room.roomCode,
            entranceCode:
              room.entranceCode ||
              entrance?.roomCode ||
              hostelSettings?.defaultEntranceCode ||
              null,
            numberOfRooms: input.numberOfRooms,
            numberOfGuests:
              input.numberOfGuests || defaultGuestsForRoomType(room.roomType),
            paymentType: input.paymentType,
            amountPaid: input.amountPaid || "0",
            amountPending: input.amountPending || "0",
            createdBy: ctx.user.id,
            // La guía se mantiene accesible durante el día posterior a la llegada.
            expiresAt: dayAfter(input.checkInDate),
          });

          return { id: linkId, token };
        }),
      cancel: protectedProcedure
        .input(z.object({ id: z.number() }))
        .mutation(async ({ input }) => {
          await db.updateOnlineCheckinLink(input.id, { status: "cancelled" });
          return { success: true };
        }),
      getPublic: publicProcedure
        .input(z.object({ token: z.string().length(64) }))
        .query(async ({ input }) => {
          const link = await db.getOnlineCheckinLinkByToken(input.token);
          if (!link)
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "El enlace de check-in no existe",
            });

          const today = new Date().toISOString().slice(0, 10);
          const guideExpiry = effectiveGuideExpiry(link);
          if (link.expiresAt !== guideExpiry) {
            await db.updateOnlineCheckinLink(link.id, {
              expiresAt: guideExpiry,
            });
            link.expiresAt = guideExpiry;
          }
          if (!canAccessOnlineGuide(link, today)) {
            if (link.status === "pending")
              await db.updateOnlineCheckinLink(link.id, { status: "expired" });
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Este enlace ya no está disponible",
            });
          }

          const settings = await db.getHostelSettings();
          const accessCodeList = await db.getAllAccessCodes();
          const assignment = resolveGuestRoomAssignment(
            link,
            accessCodeList
          );
          const room = assignment.configuredRoom;
          const completedGuest =
            link.status === "completed" && link.guestId
              ? await db.getGuestById(link.guestId)
              : null;
          const policy = await onlineMessagePolicy(link);
          return {
            ...policy,
            completed: link.status === "completed" && policy.formUnlocked,
            checkinMode: link.checkinMode,
            guestName: completedGuest?.firstName || "",
            email: link.email,
            prefilledFirstName: link.prefilledFirstName,
            prefilledLastName: link.prefilledLastName,
            prefilledPhone: link.prefilledPhone,
            language: link.language,
            reservationNumber: link.reservationNumber,
            checkInDate: link.checkInDate,
            checkOutDate: link.checkOutDate,
            roomType: policy.hideRoom ? "" : assignment.roomType || link.roomType,
            roomNumber: policy.hideRoom ? "" : assignment.roomNumber || link.roomNumber,
            roomCode:
              link.status === "completed" && policy.sendCodes
                ? link.roomCode
                : "",
            entranceCode:
              link.status === "completed" && policy.sendCodes
                ? link.entranceCode
                : "",
            floor: policy.hideRoom ? "" : room?.floor || "",
            floorLevel: policy.hideRoom ? "" : room?.floorLevel || "",
            numberOfGuests: link.numberOfGuests,
            hostelName: settings?.hostelName || "The Spot Central Hostel",
            termsUrlEs: settings?.termsUrlEs || "",
            termsUrlEn: settings?.termsUrlEn || "",
            privacyUrlEs: settings?.privacyUrlEs || "",
            privacyUrlEn: settings?.privacyUrlEn || "",
            welcomeMessageEs: settings?.welcomeMessageEs || "",
            welcomeMessageEn: settings?.welcomeMessageEn || "",
            hostelAddress: settings?.hostelAddress || "",
            hostelPhone: settings?.hostelPhone || "",
            hostelEmail: settings?.hostelEmail || "",
            wifiPassword: settings?.wifiPassword || "",
            arrivalMapUrl: settings?.arrivalMapUrl || "",
            arrivalIntroEs: settings?.arrivalIntroEs || "",
            arrivalIntroEn: settings?.arrivalIntroEn || "",
            keyInstructionsEs: settings?.keyInstructionsEs || "",
            keyInstructionsEn: settings?.keyInstructionsEn || "",
            commonAreasEs: settings?.commonAreasEs || "",
            commonAreasEn: settings?.commonAreasEn || "",
            houseRulesEs: settings?.houseRulesEs || "",
            houseRulesEn: settings?.houseRulesEn || "",
          };
        }),
      completePublic: publicProcedure
        .input(
          z.object({
            token: z.string().length(64),
            language: z.enum(["es", "en"]),
            firstName: z.string().min(1),
            lastName: z.string().min(1),
            documentNumber: z.string().min(1),
            documentSupport: z.string().optional(),
            documentType: z.enum(["NIF", "NIE", "CAR", "ID", "PAS", "OTRO"]),
            gender: z.enum(["Hombre", "Mujer", "Otro"]),
            nationality: z.string().min(1),
            birthDate: publicCheckinDate,
            documentExpiry: publicCheckinDate.or(z.literal("")).optional(),
            street: z.string().min(1),
            addressExtra: z.string().optional(),
            postalCode: z.string().min(1),
            city: z.string().min(1),
            province: z.string().optional(),
            country: z.string().min(1),
            phone: z.string().min(1),
            email: z.string().email(),
            signature: z.string().min(10),
            acceptedTerms: z.literal(true),
            acceptedPrivacy: z.literal(true),
            guests: z
              .array(
                z.object({
                  firstName: z.string().min(1),
                  lastName: z.string().min(1),
                  documentNumber: z.string().min(1),
                  documentSupport: z.string().optional(),
                  documentType: z.enum([
                    "NIF",
                    "NIE",
                    "CAR",
                    "ID",
                    "PAS",
                    "OTRO",
                  ]),
                  gender: z.enum(["Hombre", "Mujer", "Otro"]),
                  nationality: z.string().min(1),
                  birthDate: publicCheckinDate,
                  documentExpiry: publicCheckinDate.or(z.literal("")).optional(),
                  street: z.string().min(1),
                  addressExtra: z.string().optional(),
                  postalCode: z.string().min(1),
                  city: z.string().min(1),
                  province: z.string().optional(),
                  country: z.string().min(1),
                  phone: z.string().min(1),
                  email: z.string().email().optional(),
                  signature: z.string().min(10),
                  acceptedTerms: z.literal(true),
                  acceptedPrivacy: z.literal(true),
                })
              )
              .optional(),
          })
        )
        .mutation(async ({ input }) => {
          const submittedGuests = input.guests?.length ? input.guests : [input];
          submittedGuests.forEach(guest =>
            assertRequiredDocumentSupport(
              guest.documentType,
              guest.nationality,
              guest.documentSupport
            )
          );
          submittedGuests.forEach(guest => assertAllowedGuestBirthDate(guest.birthDate));
          const link = await db.getOnlineCheckinLinkByToken(input.token);
          if (!link)
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "El enlace de check-in no existe",
            });

          const today = new Date().toISOString().slice(0, 10);
          if (link.status === "pending" && link.expiresAt < today) {
            await db.updateOnlineCheckinLink(link.id, { status: "expired" });
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "El enlace de check-in ha caducado",
            });
          }
          if (link.status !== "pending") {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Este enlace ya se utilizó o fue cancelado",
            });
          }
          if (submittedGuests.length !== link.numberOfGuests) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Este enlace requiere los datos de ${link.numberOfGuests} huésped(es)`,
            });
          }
          const policy = await onlineMessagePolicy(link);
          if (!policy.formUnlocked) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Primero debes completar el pago pendiente y confirmar su resultado con SumUp" });
          const sendsCodes = policy.sendCodes;
          let entranceCode = sendsCodes ? link.entranceCode : null;
          if (sendsCodes && !entranceCode) {
            const accessCodeList = await db.getAllAccessCodes();
            const entrance = accessCodeList.find(
              code => code.roomNumber === "ENTRADA"
            );
            const hostelSettings = await db.getHostelSettings();
            entranceCode =
              entrance?.roomCode || hostelSettings?.defaultEntranceCode || null;
          }

          // El huésped de un Check-in anticipado no recibe la habitación,
          // pero recepción sí debe conservarla en su ficha para completar el registro.
          const accessCodeList = await db.getAllAccessCodes();
          const assignment = resolveGuestRoomAssignment(link, accessCodeList);
          const assignedRoom = assignment.configuredRoom;
          const storedRoomNumber = assignment.roomNumber;
          const storedRoomType = assignment.roomType;

          const groupId = randomBytes(16).toString("hex");
          const guestIds: number[] = [];
          for (let index = 0; index < submittedGuests.length; index += 1) {
            const guest = submittedGuests[index];
            const guestId = await db.createGuest({
              firstName: guest.firstName.trim(),
              lastName: guest.lastName.trim(),
              documentNumber: guest.documentNumber.trim(),
              documentSupport:
                normalizedDocumentSupport(
                  guest.documentType,
                  guest.nationality,
                  guest.documentSupport
                ) || null,
              documentType: guest.documentType,
              gender: guest.gender,
              nationality: guest.nationality,
              birthDate: guest.birthDate,
              documentExpiry: guest.documentExpiry || null,
              street: guest.street.trim(),
              addressExtra: guest.addressExtra?.trim() || null,
              postalCode: guest.postalCode.trim(),
              city: guest.city.trim(),
              province: guest.province?.trim() || null,
              country: guest.country,
              phone: guest.phone.trim(),
              email: (guest.email || input.email).trim().toLowerCase(),
              reservationNumber: link.reservationNumber,
              checkInDate: link.checkInDate,
              checkOutDate: link.checkOutDate,
              roomNumber: storedRoomNumber,
              roomType: storedRoomType,
              roomCode: sendsCodes ? link.roomCode : null,
              entranceCode,
              numberOfRooms: link.numberOfRooms,
              reservationOrigin: link.reservationOrigin,
              paymentType: link.paymentType,
              amountPaid: link.amountPaid,
              amountPending: link.amountPending,
              numberOfGuests: link.numberOfGuests,
              signature: guest.signature,
              acceptedTerms: true,
              acceptedPrivacy: true,
              isMainGuest: index === 0,
              groupId,
              status: "completed",
              checkinType: "online",
              language: input.language,
              token: onlineGuestToken(link.token, index),
              sendCodes: sendsCodes,
              createdBy: null,
            });
            guestIds.push(guestId);
          }
          const guestId = guestIds[0];

          await db.updateOnlineCheckinLink(link.id, {
            status: "completed",
            guestId,
            completedAt: new Date(),
            roomNumber: storedRoomNumber || link.roomNumber,
            roomType: storedRoomType,
            entranceCode: sendsCodes ? entranceCode : null,
            expiresAt: dayAfter(link.checkInDate),
            language: input.language,
          });

          try {
            const { generateGuestPDF } = await import("./generateGuestPDF");
            await Promise.all(guestIds.map(id => generateGuestPDF(id)));
          } catch (error) {
            // El registro ya está confirmado: un fallo secundario al generar PDFs
            // nunca debe impedir que el huésped llegue a la pantalla final.
            console.error("[Check-in Online] No se pudieron generar los PDF de huéspedes:", error);
          }

          const settings = await db.getHostelSettings();
          const roomDetails =
            assignedRoom ||
            accessCodeList.find(code => code.roomNumber === link.roomNumber) ||
            accessCodeList.find(code => code.roomCode === link.roomCode);
          const resolvedRoomNumber =
            storedRoomNumber || roomDetails?.roomNumber || link.roomNumber;
          const resolvedRoomType = roomDetails?.roomType || storedRoomType;
          if (sendsCodes) try {
            const { sendOnlineCheckinConfirmation } = await import("./email");
            await sendOnlineCheckinConfirmation({
              firstName: input.firstName,
              email: input.email,
              language: input.language,
              checkInDate: link.checkInDate,
              roomNumber: resolvedRoomNumber || link.roomNumber || "",
              roomCode: link.roomCode,
              entranceCode,
              welcomeMessage:
                input.language === "en"
                  ? settings?.welcomeMessageEn
                  : settings?.welcomeMessageEs,
              roomType: resolvedRoomType || link.roomType || "",
              floor:
                input.language === "en"
                  ? roomDetails?.floorLevel
                  : roomDetails?.floor,
              hostelAddress: settings?.hostelAddress,
              hostelPhone: settings?.hostelPhone,
              hostelEmail: settings?.hostelEmail,
              wifiPassword: settings?.wifiPassword,
              arrivalMapUrl: settings?.arrivalMapUrl,
              arrivalIntro:
                input.language === "en"
                  ? settings?.arrivalIntroEn
                  : settings?.arrivalIntroEs,
              keyInstructions:
                input.language === "en"
                  ? settings?.keyInstructionsEn
                  : settings?.keyInstructionsEs,
              commonAreas:
                input.language === "en"
                  ? settings?.commonAreasEn
                  : settings?.commonAreasEs,
              houseRules:
                input.language === "en"
                  ? settings?.houseRulesEn
                  : settings?.houseRulesEs,
            });
          } catch (error) {
            // El huésped puede ver/copy los códigos en la confirmación aunque SMTP
            // esté temporalmente no disponible.
            console.error("[Check-in Online] No se pudo enviar el correo de confirmación:", error);
          }

          return {
            success: true,
            checkinMode: link.checkinMode,
            purpose: policy.purpose,
            sendCodes: sendsCodes,
            roomNumber: policy.hideRoom ? "" : resolvedRoomNumber || "",
            roomCode: sendsCodes ? link.roomCode : null,
            entranceCode: sendsCodes ? entranceCode : null,
            checkInDate: link.checkInDate,
            roomType: policy.hideRoom ? "" : resolvedRoomType || "",
            floor: policy.hideRoom ? "" : roomDetails?.floor || "",
            floorLevel: policy.hideRoom ? "" : roomDetails?.floorLevel || "",
            hostelName: settings?.hostelName || "The Spot Central Hostel",
            hostelAddress: settings?.hostelAddress || "",
            hostelPhone: settings?.hostelPhone || "",
            hostelEmail: settings?.hostelEmail || "",
            wifiPassword: settings?.wifiPassword || "",
            arrivalMapUrl: settings?.arrivalMapUrl || "",
            arrivalIntroEs: settings?.arrivalIntroEs || "",
            arrivalIntroEn: settings?.arrivalIntroEn || "",
            keyInstructionsEs: settings?.keyInstructionsEs || "",
            keyInstructionsEn: settings?.keyInstructionsEn || "",
            commonAreasEs: settings?.commonAreasEs || "",
            commonAreasEn: settings?.commonAreasEn || "",
            houseRulesEs: settings?.houseRulesEs || "",
            houseRulesEn: settings?.houseRulesEn || "",
          };
        }),
    }),

    // Settings
    settings: router({
      get: protectedProcedure.query(async () => {
        return db.getHostelSettings();
      }),
      update: adminProcedure
        .input(
          z.object({
            hostelName: z.string().optional(),
            hostelAddress: z.string().optional(),
            hostelPhone: z.string().optional(),
            hostelEmail: z.string().optional(),
            hostelWebsite: z.string().optional(),
            hostelRta: z.string().optional(),
            policeCode: z.string().optional(),
            municipioCode: z.string().max(5).optional(),
            wifiPassword: z.string().optional(),
            checkoutTime: z.string().optional(),
            defaultEntranceCode: z.string().optional(),
            termsConditionsEs: z.string().optional(),
            termsConditionsEn: z.string().optional(),
            termsUrlEs: z.string().url().or(z.literal("")).optional(),
            termsUrlEn: z.string().url().or(z.literal("")).optional(),
            privacyPolicyEs: z.string().optional(),
            privacyPolicyEn: z.string().optional(),
            privacyUrlEs: z.string().url().or(z.literal("")).optional(),
            privacyUrlEn: z.string().url().or(z.literal("")).optional(),
            welcomeMessageEs: z.string().optional(),
            welcomeMessageEn: z.string().optional(),
            reservationWelcomeEmailEs: z.string().max(10000).optional(),
            reservationWelcomeEmailEn: z.string().max(10000).optional(),
            reservationCheckinEmailEs: z.string().max(10000).optional(),
            reservationCheckinEmailEn: z.string().max(10000).optional(),
            reservationEarlyCheckinEmailEs: z.string().max(10000).optional(),
            reservationEarlyCheckinEmailEn: z.string().max(10000).optional(),
            reservationWelcomeWhatsappEs: z.string().max(10000).optional(),
            reservationWelcomeWhatsappEn: z.string().max(10000).optional(),
            reservationCheckinWhatsappEs: z.string().max(10000).optional(),
            reservationCheckinWhatsappEn: z.string().max(10000).optional(),
            reservationEarlyCheckinWhatsappEs: z.string().max(10000).optional(),
            reservationEarlyCheckinWhatsappEn: z.string().max(10000).optional(),
            arrivalMapUrl: z.string().url().or(z.literal("")).optional(),
            arrivalIntroEs: z.string().optional(),
            arrivalIntroEn: z.string().optional(),
            keyInstructionsEs: z.string().optional(),
            keyInstructionsEn: z.string().optional(),
            commonAreasEs: z.string().optional(),
            commonAreasEn: z.string().optional(),
            houseRulesEs: z.string().optional(),
            houseRulesEn: z.string().optional(),
            roomTypes: z.string().optional(),
            smtpHost: z.string().optional(),
            smtpPort: z.number().optional(),
            smtpUser: z.string().optional(),
            smtpPassword: z.string().optional(),
            smtpFromEmail: z.string().optional(),
            smtpFromName: z.string().optional(),
          })
        )
        .mutation(async ({ input }) => {
          await db.upsertHostelSettings(input);
          return { success: true };
        }),
    }),

    externalImports: router({
      overview: adminProcedure.query(async () => {
        await db.failStaleExternalImportRuns();
        const [runs, dailyCash] = await Promise.all([
          db.getExternalImportRuns(),
          db.getExternalDailyCashRecords(),
        ]);
        return {
          runs,
          dailyCash,
          connections: {
            loyverse: Boolean(process.env.LOYVERSE_ACCESS_TOKEN),
            cloudbeds: Boolean(
              process.env.CLOUDBEDS_API_KEY && process.env.CLOUDBEDS_PROPERTY_ID
            ),
          },
        };
      }),
      comparison: adminProcedure
        .input(
          z.object({
            dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            provider: z.enum(["loyverse", "cloudbeds"]).default("loyverse"),
          })
        )
        .query(async ({ input }) => {
          if (input.dateFrom > input.dateTo) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "La fecha inicial no puede ser posterior a la final",
            });
          }
          const businesses = await db.getAllBusinesses();
          const targetBusinessCode =
            input.provider === "loyverse" ? "tienda" : "hostel";
          const targetBusiness = businesses.find(
            business => business.code === targetBusinessCode
          );
          if (!targetBusiness)
            throw new TRPCError({
              code: "NOT_FOUND",
              message: `No se ha encontrado la caja interna de ${targetBusinessCode}`,
            });
          const [externalRecords, closingGroups] = await Promise.all([
            db.getExternalDailyCashRecordsByDateRange(
              input.dateFrom,
              input.dateTo
            ),
            db.getCashClosingsByBusiness(
              targetBusiness.id,
              input.dateFrom,
              input.dateTo
            ),
          ]);
          const internalClosings = closingGroups.filter(
            closing => closing.status === "closed"
          );
          return {
            rows: compareCashByDate(
              externalRecords
                .filter(record => record.provider === input.provider)
                .map(record => ({
                  date: record.businessDate,
                  amount: record.totalSales,
                })),
              internalClosings.map(closing => ({
                date: closing.date,
                amount: closing.zReading,
              }))
            ),
            scope: targetBusiness.name,
            providerLabel:
              input.provider === "loyverse"
                ? "Loyverse / Tienda"
                : "Cloudbeds / Hostel",
          };
        }),
      importLoyverseDailyCash: adminProcedure
        .input(
          z.object({
            dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          })
        )
        .mutation(async ({ input, ctx }) => {
          const accessToken = process.env.LOYVERSE_ACCESS_TOKEN;
          if (!accessToken) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: "Falta configurar el token de acceso de Loyverse",
            });
          }
          if (input.dateFrom > input.dateTo) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "La fecha inicial no puede ser posterior a la final",
            });
          }
          const minimumDate = new Date();
          minimumDate.setUTCDate(minimumDate.getUTCDate() - 30);
          const minimumDateString = minimumDate.toISOString().slice(0, 10);
          if (input.dateFrom < minimumDateString) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Tu plan de Loyverse permite importar recibos desde ${minimumDateString}. Selecciona un período de hasta 31 días.`,
            });
          }

          const runId = await db.createExternalImportRun({
            provider: "loyverse",
            importType: "daily_cash",
            status: "running",
            dateFrom: input.dateFrom,
            dateTo: input.dateTo,
            createdBy: ctx.user.id,
            startedAt: new Date(),
            metadata: JSON.stringify({
              source: "Loyverse receipts API",
              operationalDayStart: "07:00 Europe/Madrid",
              isolated: true,
            }),
          });

          try {
            const { start } = getLoyverseOperationalWindow(input.dateFrom);
            const endWindow = getLoyverseOperationalWindow(input.dateTo);
            const allReceipts = await fetchLoyverseReceipts(
              accessToken,
              start,
              endWindow.end
            );

            const records = aggregateLoyverseReceiptsByOperationalDay(
              allReceipts.filter(receipt => {
                const date = loyverseReceiptDate(receipt);
                return Boolean(
                  date && date >= input.dateFrom && date <= input.dateTo
                );
              }),
              runId
            );

            await db.replaceLoyverseDailyCashRecords(
              input.dateFrom,
              input.dateTo,
              records
            );
            const totalAmount = records.reduce(
              (total, record) => total + Number(record.totalSales),
              0
            );
            await db.updateExternalImportRun(runId, {
              status: "completed",
              recordsImported: records.length,
              totalAmount: totalAmount.toFixed(2),
              finishedAt: new Date(),
            });
            return { success: true, runId, recordsImported: records.length };
          } catch (error) {
            const message =
              error instanceof Error
                ? error.message
                : "Error no identificado al importar Loyverse";
            await db.updateExternalImportRun(runId, {
              status: "failed",
              errorMessage: message,
              finishedAt: new Date(),
            });
            throw new TRPCError({ code: "BAD_GATEWAY", message });
          }
        }),
      importCloudbedsDailyCash: adminProcedure
        .input(
          z.object({
            dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          })
        )
        .mutation(async ({ input, ctx }) => {
          const apiKey = process.env.CLOUDBEDS_API_KEY;
          const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
          if (!apiKey || !propertyId)
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message:
                "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para importar Cloudbeds",
            });
          if (input.dateFrom > input.dateTo)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "La fecha inicial no puede ser posterior a la final",
            });
          const runId = await db.createExternalImportRun({
            provider: "cloudbeds",
            importType: "daily_cash",
            status: "running",
            dateFrom: input.dateFrom,
            dateTo: input.dateTo,
            createdBy: ctx.user.id,
            startedAt: new Date(),
            metadata: JSON.stringify({
              source: "Cloudbeds Accounting API",
              criterion: "service_date",
              propertyId,
              isolated: true,
            }),
          });
          try {
            const transactions = await fetchCloudbedsTransactions(
              apiKey,
              propertyId,
              input.dateFrom,
              input.dateTo
            );
            const records = aggregateCloudbedsPaymentsByOperationalDay(
              transactions,
              runId,
              propertyId
            ).filter(
              record =>
                record.businessDate >= input.dateFrom &&
                record.businessDate <= input.dateTo
            );
            await db.replaceExternalDailyCashRecords(
              "cloudbeds",
              input.dateFrom,
              input.dateTo,
              records
            );
            const totalAmount = records.reduce(
              (sum, record) => sum + Number(record.totalSales),
              0
            );
            await db.updateExternalImportRun(runId, {
              status: "completed",
              recordsImported: records.length,
              totalAmount: totalAmount.toFixed(2),
              finishedAt: new Date(),
            });
            return { success: true, runId, recordsImported: records.length };
          } catch (error) {
            const message =
              error instanceof Error
                ? error.message
                : "Error no identificado al importar Cloudbeds";
            await db.updateExternalImportRun(runId, {
              status: "failed",
              errorMessage: message,
              finishedAt: new Date(),
            });
            throw new TRPCError({ code: "BAD_GATEWAY", message });
          }
        }),
      importCloudbedsUpcomingReservations: protectedProcedure
        .input(
          z.object({
            days: z.number().int().min(1).max(15).default(5),
            startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
            finalize: z.boolean().default(true),
          })
        )
        .mutation(async ({ ctx, input }) => {
          const apiKey = process.env.CLOUDBEDS_API_KEY;
          const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
          if (!apiKey || !propertyId)
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message:
                "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para importar reservas",
            });
          const dates = input.startDate
            ? getMadridCalendarDatesFrom(input.startDate, input.days)
            : getNextMadridCalendarDates(new Date(), input.days, -1);
          const runId = await db.createExternalImportRun({
            provider: "cloudbeds",
            importType: "future",
            status: "running",
            dateFrom: dates[0],
            dateTo: dates.at(-1) || dates[0],
            createdBy: ctx.user.id,
            startedAt: new Date(),
            metadata: JSON.stringify({
              source: "Cloudbeds PMS API",
              scope: "reservation assignments and reservation details",
              isolated: true,
            }),
          });
          try {
            let diagnostics: CloudbedsReservationFieldDiagnostics | undefined;
            const reservations = await fetchCloudbedsUpcomingReservations(
              apiKey,
              propertyId,
              dates,
              value => {
                diagnostics = value;
              }
            );
            await db.upsertExternalUpcomingReservations(
              reservations.map(reservation => ({
                ...reservation,
                importRunId: runId,
                provider: "cloudbeds",
              }))
            );
            let recordsRemoved = 0;
            let roomAssignmentsRemoved = 0;
            if (input.finalize) {
              roomAssignmentsRemoved =
                await db.reconcileCloudbedsUpcomingRoomAssignments(
                  dates[0],
                  dates.at(-1) || dates[0],
                  reservations
                );
              recordsRemoved = await db.removeMissingCloudbedsUpcomingReservations(
                dates[0],
                dates.at(-1) || dates[0],
                reservations.map(reservation => reservation.sourceReservationId)
              );
            }
            await db.updateExternalImportRun(runId, {
              status: "completed",
              recordsImported: reservations.length,
              metadata: JSON.stringify({
                source: "Cloudbeds PMS API",
                scope: "reservation assignments and reservation details",
                isolated: true,
                diagnostics,
              }),
              finishedAt: new Date(),
            });
            return {
              success: true,
              runId,
              dates,
              recordsImported: reservations.length,
              recordsRemoved: recordsRemoved + roomAssignmentsRemoved,
              diagnostics,
            };
          } catch (error) {
            const message =
              error instanceof Error
                ? error.message
                : "Error no identificado al importar las reservas de Cloudbeds";
            await db.updateExternalImportRun(runId, {
              status: "failed",
              errorMessage: message,
              finishedAt: new Date(),
            });
            throw new TRPCError({ code: "BAD_GATEWAY", message });
          }
        }),
      reconcileCloudbedsUpcomingReservations: protectedProcedure
        .input(
          z.object({
            dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            importRunIds: z.array(z.number().int().positive()).min(1).max(15),
          })
        )
        .mutation(async ({ input }) => {
          const result = await db.reconcileCloudbedsUpcomingImportRuns(
            input.dateFrom,
            input.dateTo,
            input.importRunIds
          );
          return {
            success: true,
            recordsRemoved: result.recordsRemoved + result.roomAssignmentsRemoved,
          };
        }),
      listCloudbedsUpcomingReservations: protectedProcedure
        .input(
          z.object({
            dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          })
        )
        .query(async ({ input }) => {
          const [reservations, communications, checkinLinks] = await Promise.all([
            db.getExternalUpcomingReservations(input.dateFrom, input.dateTo),
            db.getExternalReservationCommunications(),
            db.getOnlineCheckinLinks(),
          ]);
          return reservations.map(reservation => {
            const reservationKeys = new Set(
              [reservation.reservationCode, reservation.sourceReservationId].filter(
                (value): value is string => Boolean(value?.trim())
              )
            );
            const matchingLinks = checkinLinks.filter(link =>
              Boolean(link.reservationNumber && reservationKeys.has(link.reservationNumber))
            );
            const accessCompleted = matchingLinks.some(
              link => link.checkinMode !== "early" && link.status === "completed"
            );
            const earlyCompleted = matchingLinks.some(
              link => link.checkinMode === "early" && link.status === "completed"
            );
            const accessInvitationSent = !accessCompleted && communications.some(
              communication =>
                communication.externalReservationId === reservation.id &&
                communication.channel === "email" &&
                communication.messageType === "online_checkin" &&
                communication.status === "sent"
            );
            const earlyInvitationSent = !earlyCompleted && communications.some(
              communication =>
                communication.externalReservationId === reservation.id &&
                communication.channel === "email" &&
                communication.messageType === "early_checkin" &&
                communication.status === "sent"
            );
            return {
              ...reservation,
              checkinInvitationSent: accessInvitationSent || earlyInvitationSent,
              checkinCompleted: accessCompleted || earlyCompleted,
              accessInvitationSent,
              accessCompleted,
              earlyInvitationSent,
              earlyCompleted,
            };
          });
        }),
      findCloudbedsUpcomingReservation: protectedProcedure
        .input(z.object({ sourceReservationId: z.string().trim().min(1).max(100) }))
        .mutation(async ({ input }) => {
          const reservation = await db.getExternalUpcomingReservationBySourceId(
            input.sourceReservationId
          );
          if (!reservation) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "La reserva asociada al cobro no está disponible en la agenda local.",
            });
          }
          return { id: reservation.id };
        }),
      getCloudbedsUpcomingReservationDetail: protectedProcedure
        .input(z.object({ id: z.number() }))
        .query(async ({ input }) => {
          const reservation = await db.getExternalUpcomingReservationById(input.id);
          if (!reservation) throw new TRPCError({ code: "NOT_FOUND", message: "No se encontró la reserva importada" });
          const communications = await db.getExternalReservationCommunicationsByReservationId(reservation.id);
          const apiKey = process.env.CLOUDBEDS_API_KEY;
          const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
          if (!apiKey || !propertyId) {
            return { reservation, snapshot: null, payments: null, paymentWarning: "No hay credenciales de Cloudbeds configuradas para consultar los movimientos.", communications };
          }
          try {
            const [payments, snapshot] = await Promise.all([
              fetchCloudbedsReservationPayments(apiKey, propertyId, reservation.sourceReservationId),
              fetchCloudbedsReservationSnapshot(apiKey, propertyId, reservation.sourceReservationId),
            ]);
            const updatedReservation = {
              ...reservation,
              reservationStatus: snapshot.reservationStatus ?? reservation.reservationStatus,
              amountPending: snapshot.amountPending ?? reservation.amountPending,
              hotelCollect: snapshot.hotelCollect,
            };
            await db.updateExternalUpcomingReservationCloudbeds(reservation.id, {
              reservationStatus: updatedReservation.reservationStatus,
              ...(snapshot.amountPending !== null ? { amountPending: snapshot.amountPending } : {}),
            });
            return { reservation: updatedReservation, snapshot, payments, paymentWarning: null, communications };
          } catch (error) {
            return {
              reservation,
              snapshot: null,
              payments: null,
              paymentWarning: error instanceof Error ? error.message : "No se han podido consultar los movimientos de esta reserva.",
              communications,
            };
          }
        }),
      listCloudbedsReservationFiscalDocuments: protectedProcedure
        .input(z.object({ id: z.number() }))
        .query(async ({ input }) => {
          const reservation = await db.getExternalUpcomingReservationById(input.id);
          if (!reservation) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "No se encontró la reserva importada",
            });
          }
          const token =
            process.env.CLOUDBEDS_FISCAL_ACCESS_TOKEN ||
            process.env.CLOUDBEDS_API_KEY;
          const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
          if (!token || !propertyId) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message:
                "Configura CLOUDBEDS_FISCAL_ACCESS_TOKEN y CLOUDBEDS_PROPERTY_ID para consultar los documentos oficiales de Cloudbeds.",
            });
          }
          try {
            return await fetchCloudbedsFiscalDocuments({
              token,
              propertyId,
              reservationId: reservation.sourceReservationId,
            });
          } catch (error) {
            const message =
              error instanceof Error
                ? error.message
                : "No se pudieron consultar los documentos oficiales de Cloudbeds.";
            throw new TRPCError({ code: "BAD_GATEWAY", message });
          }
        }),
      downloadCloudbedsReservationFiscalDocument: protectedProcedure
        .input(
          z.object({
            id: z.number(),
            documentId: z.string().trim().min(1).max(200),
            fileId: z.string().trim().min(1).max(200).optional(),
          })
        )
        .mutation(async ({ input }) => {
          const reservation = await db.getExternalUpcomingReservationById(input.id);
          if (!reservation) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "No se encontró la reserva importada",
            });
          }
          const token =
            process.env.CLOUDBEDS_FISCAL_ACCESS_TOKEN ||
            process.env.CLOUDBEDS_API_KEY;
          const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
          if (!token || !propertyId) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message:
                "Configura CLOUDBEDS_FISCAL_ACCESS_TOKEN y CLOUDBEDS_PROPERTY_ID para descargar documentos oficiales de Cloudbeds.",
            });
          }
          try {
            const documents = await fetchCloudbedsFiscalDocuments({
              token,
              propertyId,
              reservationId: reservation.sourceReservationId,
            });
            const document = documents.find(item => item.id === input.documentId);
            if (!document) {
              throw new TRPCError({
                code: "NOT_FOUND",
                message: "El documento no corresponde a esta reserva de Cloudbeds.",
              });
            }
            if (
              input.fileId &&
              !document.files.some(file => file.id === input.fileId)
            ) {
              throw new TRPCError({
                code: "NOT_FOUND",
                message: "El archivo no corresponde al documento seleccionado.",
              });
            }
            const downloaded = await downloadCloudbedsFiscalDocument({
              token,
              propertyId,
              documentId: input.documentId,
              fileId: input.fileId,
            });
            return {
              ...downloaded,
              fileName: downloaded.fileName || document.fileName || `Documento Cloudbeds ${document.id}.pdf`,
            };
          } catch (error) {
            if (error instanceof TRPCError) throw error;
            const message =
              error instanceof Error
                ? error.message
                : "No se pudo descargar el documento oficial de Cloudbeds.";
            throw new TRPCError({ code: "BAD_GATEWAY", message });
          }
        }),
      getCloudbedsReservationFiscalTransactions: protectedProcedure
        .input(z.object({ id: z.number(), kind: z.enum(["invoice", "receipt"]) }))
        .query(async ({ input }) => {
          const reservation = await db.getExternalUpcomingReservationById(input.id);
          if (!reservation) throw new TRPCError({ code: "NOT_FOUND", message: "No se encontró la reserva importada" });
          const token = process.env.CLOUDBEDS_FISCAL_ACCESS_TOKEN || process.env.CLOUDBEDS_API_KEY;
          const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
          if (!token || !propertyId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configura las credenciales fiscales de Cloudbeds para preparar el documento." });
          try {
            return await fetchCloudbedsFiscalTransactions({ token, propertyId, reservationId: reservation.sourceReservationId, documentKind: input.kind === "invoice" ? "INVOICE" : "RECEIPT" });
          } catch (error) {
            throw new TRPCError({ code: "BAD_GATEWAY", message: error instanceof Error ? error.message : "No se pudieron consultar los movimientos fiscales de Cloudbeds." });
          }
        }),
      createCloudbedsReservationFiscalDocument: adminProcedure
        .input(z.object({ id: z.number(), kind: z.enum(["invoice", "receipt"]), transactionIds: z.array(z.number().int().positive()).min(1).max(100) }))
        .mutation(async ({ input }) => {
          const reservation = await db.getExternalUpcomingReservationById(input.id);
          if (!reservation) throw new TRPCError({ code: "NOT_FOUND", message: "No se encontró la reserva importada" });
          const token = process.env.CLOUDBEDS_FISCAL_ACCESS_TOKEN || process.env.CLOUDBEDS_API_KEY;
          const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
          const apiKey = process.env.CLOUDBEDS_API_KEY;
          if (!token || !propertyId || !apiKey) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configura las credenciales fiscales y de reservas de Cloudbeds para emitir documentos." });
          try {
            const snapshot = await fetchCloudbedsReservationSnapshot(apiKey, propertyId, reservation.sourceReservationId);
            if (!snapshot.guestId) throw new Error("Cloudbeds no ha devuelto el huésped fiscal de esta reserva.");
            const receiptUserId = Number(process.env.CLOUDBEDS_FISCAL_USER_ID);
            await createCloudbedsFiscalDocument({ token, propertyId, reservationId: reservation.sourceReservationId, guestId: snapshot.guestId, userId: Number.isInteger(receiptUserId) && receiptUserId >= 0 ? receiptUserId : undefined, kind: input.kind, transactionIds: input.transactionIds });
            return { success: true };
          } catch (error) {
            throw new TRPCError({ code: "BAD_GATEWAY", message: error instanceof Error ? error.message : "Cloudbeds no pudo emitir el documento oficial." });
          }
        }),
      getCloudbedsPaymentMethods: protectedProcedure.query(async () => {
        const apiKey = process.env.CLOUDBEDS_API_KEY;
        const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
        if (!apiKey || !propertyId) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para consultar los métodos de pago.",
          });
        }
        try {
          return await fetchCloudbedsPaymentMethods(apiKey, propertyId);
        } catch (error) {
          const message = error instanceof Error ? error.message : "No se han podido consultar los métodos de pago de Cloudbeds.";
          throw new TRPCError({ code: "BAD_GATEWAY", message });
        }
      }),
      recordCloudbedsReservationPayment: adminProcedure
        .input(z.object({
          id: z.number(),
          type: z.string().trim().min(1).max(100),
          amount: z.number().positive().max(100000),
          description: z.string().trim().max(500).optional(),
          paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          isDeposit: z.boolean().default(false),
        }))
        .mutation(async ({ input }) => {
          const reservation = await db.getExternalUpcomingReservationById(input.id);
          if (!reservation) throw new TRPCError({ code: "NOT_FOUND", message: "No se encontró la reserva importada" });
          const apiKey = process.env.CLOUDBEDS_API_KEY;
          const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
          if (!apiKey || !propertyId) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para registrar pagos.",
            });
          }
          try {
            await recordCloudbedsReservationPayment({
              apiKey,
              propertyId,
              reservationId: reservation.sourceReservationId,
              type: input.type,
              amount: input.amount,
              description: [
                input.description,
                input.paymentDate ? `Fecha de liquidación prevista: ${input.paymentDate}` : undefined,
              ].filter(Boolean).join(" · ") || undefined,
              isDeposit: input.isDeposit,
            });
            let syncWarning: string | null = null;
            try {
              const snapshot = await fetchCloudbedsReservationSnapshot(apiKey, propertyId, reservation.sourceReservationId);
              await db.updateExternalUpcomingReservationCloudbeds(reservation.id, {
                reservationStatus: snapshot.reservationStatus ?? reservation.reservationStatus,
                ...(snapshot.amountPending !== null ? { amountPending: snapshot.amountPending } : {}),
              });
            } catch {
              syncWarning = "El pago se registró en Cloudbeds, pero no se pudo refrescar el saldo local. Actualiza las reservas para comprobarlo.";
            }
            return { success: true, syncWarning };
          } catch (error) {
            const message = error instanceof Error ? error.message : "No se pudo registrar el pago en Cloudbeds.";
            throw new TRPCError({ code: "BAD_GATEWAY", message });
          }
        }),
      updateCloudbedsUpcomingReservationStatus: protectedProcedure
        .input(z.object({
          id: z.number(),
          status: z.enum(["confirmed", "not_confirmed", "canceled", "checked_in", "checked_out", "no_show"]),
        }))
        .mutation(async ({ input }) => {
          const reservation = await db.getExternalUpcomingReservationById(input.id);
          if (!reservation) throw new TRPCError({ code: "NOT_FOUND", message: "No se encontró la reserva importada" });
          const apiKey = process.env.CLOUDBEDS_API_KEY;
          const propertyId = process.env.CLOUDBEDS_PROPERTY_ID;
          if (!apiKey || !propertyId) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID para cambiar el estado.",
            });
          }
          try {
            await updateCloudbedsReservationStatus({ apiKey, propertyId, reservationId: reservation.sourceReservationId, status: input.status });
            await db.updateExternalUpcomingReservationsBySourceReservationId(
              reservation.sourceReservationId,
              { reservationStatus: input.status }
            );
            return {
              success: true,
              status: input.status,
              releasedRoom: reservationReleasesAssignedRoom(input.status),
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : "No se pudo cambiar el estado en Cloudbeds.";
            throw new TRPCError({ code: "BAD_GATEWAY", message });
          }
        }),
      setCloudbedsUpcomingReservationReviewed: protectedProcedure
        .input(z.object({ id: z.number(), isReviewed: z.boolean() }))
        .mutation(async ({ input }) => {
          await db.setExternalUpcomingReservationReviewed(
            input.id,
            input.isReviewed
          );
          return { success: true };
        }),
      listCloudbedsReservationCommunications: adminProcedure.query(async () =>
        db.getExternalReservationCommunications()
      ),
      createCloudbedsReservationCommunication: adminProcedure
        .input(
          z.object({
            externalReservationId: z.number(),
            channel: z.enum(["email", "whatsapp", "other"]),
            status: z.enum([
              "pending",
              "prepared",
              "sent",
              "failed",
              "cancelled",
            ]),
            messageType: z.string().min(1).max(100).default("arrival"),
            notes: z.string().max(2000).optional(),
          })
        )
        .mutation(async ({ input, ctx }) => {
          const id = await db.createExternalReservationCommunication({
            ...input,
            notes: input.notes ?? null,
            createdBy: ctx.user.id,
            sentAt: input.status === "sent" ? new Date() : null,
          });
          return { success: true, id };
        }),
      sendCloudbedsReservationEmail: protectedProcedure
        .input(
          z.object({
            externalReservationId: z.number(),
            messageType: z.enum(["welcome", "online_checkin", "early_checkin"]),
            language: z.enum(["es", "en"]).default("es"),
            subject: z.string().trim().min(1).max(200).optional(),
            message: z.string().trim().min(1).max(10000).optional(),
          })
        )
        .mutation(async ({ input, ctx }) => {
          const reservation = await db.getExternalUpcomingReservationById(
            input.externalReservationId
          );
          if (!reservation)
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "No se encontró la reserva importada",
            });
          if (!reservation.guestEmail)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "La reserva no tiene un correo electrónico al que enviar el mensaje",
            });
          const language: ReservationMessageLanguage = input.language;
          const context = {
            guestName: reservation.guestName,
            checkInDate: reservation.checkInDate,
            checkOutDate: reservation.checkOutDate,
            roomNumber: reservation.roomNumber,
            roomType: reservation.roomType,
            reservationCode: reservation.reservationCode,
          };
          if (input.messageType === "online_checkin" || input.messageType === "early_checkin") {
            const checkinMode = input.messageType === "early_checkin" ? "early" : "access";
            const customMessage =
              input.subject && input.message
                ? buildEditedReservationEmail(input.subject, input.message)
                : null;
            const invitation = customMessage
              ? null
                : await createOnlineCheckinFromExternalReservation(
                  reservation,
                  ctx.user.id,
                  requestOrigin(ctx.req),
                  checkinMode
                );
            const settings = await db.getHostelSettings();
            const configuredInvitation =
              customMessage ||
              buildConfiguredOnlineCheckinEmail(
                configuredReservationTemplate(
                  settings,
                  input.messageType,
                  "email",
                  language
                ),
                context,
                invitation!.url,
                language,
                {
                  name: settings?.hostelName,
                  address: settings?.hostelAddress,
                  phone: settings?.hostelPhone,
                  email: settings?.hostelEmail,
                  wifiPassword: settings?.wifiPassword,
                },
                checkinMode
              );
            const { sendEmail } = await import("./email");
            const result = await sendEmail(
              reservation.guestEmail,
              configuredInvitation.subject,
              configuredInvitation.html,
              configuredInvitation.text
            );
            await db.createExternalReservationCommunication({
              externalReservationId: reservation.id,
              channel: "email",
              status: result.success ? "sent" : "failed",
              messageType: input.messageType,
              notes: result.success
                ? input.messageType === "early_checkin"
                  ? "Invitación de Pre-check-in enviada por recepción"
                  : "Invitación de Check-in Online con códigos enviada por recepción"
                : result.error || "No se pudo enviar la invitación",
              sentAt: result.success ? new Date() : null,
              createdBy: ctx.user.id,
            });
            if (!result.success)
              throw new TRPCError({
                code: "BAD_GATEWAY",
                message: result.error || "No se pudo enviar el correo",
              });
            return { success: true, checkinUrl: invitation?.url || null };
          }
          const { settings, context: welcomeContext } =
            await getExternalReservationWelcomeContext(reservation);
          const configuredTemplate =
            configuredReservationTemplate(settings, "welcome", "email", language);
          const message =
            input.subject && input.message
              ? buildEditedReservationEmail(input.subject, input.message)
              : buildConfiguredReservationWelcome(
                  configuredTemplate,
                  welcomeContext,
                  language,
                  {
                    name: settings?.hostelName,
                    address: settings?.hostelAddress,
                    phone: settings?.hostelPhone,
                    email: settings?.hostelEmail,
                    wifiPassword: settings?.wifiPassword,
                  }
                );
          const { sendEmail } = await import("./email");
          const result = await sendEmail(
            reservation.guestEmail,
            message.subject,
            message.html,
            message.text
          );
          await db.createExternalReservationCommunication({
            externalReservationId: reservation.id,
            channel: "email",
            status: result.success ? "sent" : "failed",
            messageType: "welcome",
            notes: result.success
              ? "Bienvenida enviada por recepción"
              : result.error || "No se pudo enviar la bienvenida",
            sentAt: result.success ? new Date() : null,
            createdBy: ctx.user.id,
          });
          if (!result.success)
            throw new TRPCError({
              code: "BAD_GATEWAY",
              message: result.error || "No se pudo enviar el correo",
            });
          return { success: true, checkinUrl: null };
        }),
      prepareCloudbedsReservationWelcome: protectedProcedure
        .input(
          z.object({
            externalReservationId: z.number(),
            language: z.enum(["es", "en"]).default("es"),
            messageType: z
              .enum(["welcome", "online_checkin", "early_checkin"])
              .default("welcome"),
          })
        )
        .mutation(async ({ input, ctx }) => {
          const reservation = await db.getExternalUpcomingReservationById(
            input.externalReservationId
          );
          if (!reservation)
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "No se encontró la reserva importada",
            });
          const settings = await db.getHostelSettings();
          const context = {
            guestName: reservation.guestName,
            checkInDate: reservation.checkInDate,
            checkOutDate: reservation.checkOutDate,
            roomNumber: reservation.roomNumber,
            roomType: reservation.roomType,
            reservationCode: reservation.reservationCode,
          };
          if (input.messageType === "online_checkin" || input.messageType === "early_checkin") {
            const checkinMode = input.messageType === "early_checkin" ? "early" : "access";
            const invitation = await createOnlineCheckinFromExternalReservation(
              reservation,
              ctx.user.id,
              requestOrigin(ctx.req),
              checkinMode
            );
            return buildConfiguredOnlineCheckinEmail(
              configuredReservationTemplate(
                settings,
                input.messageType,
                "email",
                input.language
              ),
              context,
              invitation.url,
              input.language,
              {
                name: settings?.hostelName,
                address: settings?.hostelAddress,
                phone: settings?.hostelPhone,
                email: settings?.hostelEmail,
              },
              checkinMode
            );
          }
          const { settings: welcomeSettings, context: welcomeContext } =
            await getExternalReservationWelcomeContext(reservation);
          const template =
            configuredReservationTemplate(
              welcomeSettings,
              "welcome",
              "email",
              input.language
            );
          return buildConfiguredReservationWelcome(
            template,
            welcomeContext,
            input.language,
            {
              name: welcomeSettings?.hostelName,
              address: welcomeSettings?.hostelAddress,
              phone: welcomeSettings?.hostelPhone,
              email: welcomeSettings?.hostelEmail,
              wifiPassword: welcomeSettings?.wifiPassword,
            }
          );
        }),
      prepareCloudbedsReservationWhatsApp: protectedProcedure
        .input(
          z.object({
            externalReservationId: z.number(),
            messageType: z.enum(["welcome", "online_checkin", "early_checkin"]),
            language: z.enum(["es", "en"]).default("es"),
            message: z.string().trim().min(1).max(10000).optional(),
          })
        )
        .mutation(async ({ input, ctx }) => {
          const reservation = await db.getExternalUpcomingReservationById(
            input.externalReservationId
          );
          if (!reservation)
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "No se encontró la reserva importada",
            });
          if (!reservation.guestPhone)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "La reserva no tiene un teléfono al que preparar WhatsApp",
            });
          const context = {
            guestName: reservation.guestName,
            checkInDate: reservation.checkInDate,
            checkOutDate: reservation.checkOutDate,
            roomNumber: reservation.roomNumber,
            roomType: reservation.roomType,
            reservationCode: reservation.reservationCode,
          };
          const checkinMode = input.messageType === "early_checkin" ? "early" : "access";
          const invitation =
            (input.messageType === "online_checkin" || input.messageType === "early_checkin") && !input.message?.trim()
              ? await createOnlineCheckinFromExternalReservation(
                  reservation,
                  ctx.user.id,
                  requestOrigin(ctx.req),
                  checkinMode
                )
              : null;
          const settings = await db.getHostelSettings();
          const welcomeContext =
            input.messageType === "welcome"
              ? (await getExternalReservationWelcomeContext(reservation)).context
              : context;
          const configuredTemplate =
            configuredReservationTemplate(
              settings,
              input.messageType,
              "whatsapp",
              input.language
            );
          const templatedMessage = buildConfiguredReservationWhatsApp(
            configuredTemplate,
            welcomeContext,
            input.messageType,
            invitation?.url || null,
            input.language,
            {
              name: settings?.hostelName,
              address: settings?.hostelAddress,
              phone: settings?.hostelPhone,
              email: settings?.hostelEmail,
              wifiPassword: settings?.wifiPassword,
            }
          );
          await db.createExternalReservationCommunication({
            externalReservationId: reservation.id,
            channel: "whatsapp",
            status: "prepared",
            messageType: input.messageType,
            notes: `Borrador de ${input.messageType === "online_checkin" ? "Check-in Online con códigos" : input.messageType === "early_checkin" ? "Pre-check-in" : "bienvenida"} preparado para confirmación manual`,
            sentAt: null,
            createdBy: ctx.user.id,
          });
          return {
            success: true,
            phone: reservation.guestPhone,
            message: input.message?.trim() || templatedMessage,
          };
        }),
    }),

    // Manual cleanup of old guests
    cleanupOldGuests: protectedProcedure.mutation(async () => {
      const { cleanupOldGuests } = await import("./cleanupOldGuests");
      const result = await cleanupOldGuests();
      return { success: true, deletedCount: result.deletedCount };
    }),
  }),
});
export type AppRouter = typeof appRouter;
