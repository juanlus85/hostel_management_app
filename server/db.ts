import {
  eq,
  and,
  gte,
  lte,
  lt,
  desc,
  asc,
  sql,
  or,
  like,
  notInArray,
  isNull,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { aggregateDailyCashSales } from "../shared/dailyCashSales";
import { reservationReleasesAssignedRoom } from "../shared/reservationStatus";
import { aggregateDashboardTrend } from "../shared/dashboardTrend";
import { aggregateClosedCashSummary } from "../shared/dashboardCashSummary";
import { buildMonthlyCashComparison, madridCashComparisonDate } from "../shared/monthlyCashComparison";
import { calculateSafeBoxAccumulations } from "../shared/safeBoxAccumulation";
import { preserveImportedStayDates } from "../shared/cloudbedsReservationStay";
import {
  DEFAULT_RESERVATION_AGENDA_LAYOUT,
  parseReservationAgendaLayout,
} from "../shared/reservationAgendaLayout";
import {
  InsertUser,
  users,
  businesses,
  InsertBusiness,
  Business,
  shifts,
  InsertShift,
  Shift,
  cashRegisters,
  InsertCashRegister,
  CashRegister,
  transactions,
  InsertTransaction,
  Transaction,
  invoices,
  InsertInvoice,
  Invoice,
  issuedInvoices,
  InsertIssuedInvoice,
  IssuedInvoice,
  inventoryItems,
  InsertInventoryItem,
  InventoryItem,
  orders,
  InsertOrder,
  Order,
  orderItems,
  InsertOrderItem,
  OrderItem,
  incidents,
  InsertIncident,
  Incident,
  tasks,
  InsertTask,
  Task,
  stockMovements,
  InsertStockMovement,
  StockMovement,
  weeklySummaries,
  InsertWeeklySummary,
  WeeklySummary,
  suppliers,
  InsertSupplier,
  Supplier,
  shiftTemplates,
  InsertShiftTemplate,
  ShiftTemplate,
  cashClosings,
  InsertCashClosing,
  CashClosing,
  cashMovements,
  InsertCashMovement,
  CashMovement,
  notifications,
  InsertNotification,
  Notification,
  systemSettings,
  InsertSystemSetting,
  SystemSetting,
  roomStatus,
  InsertRoomStatus,
  RoomStatus,
  otrosGastos,
  InsertOtroGasto,
  OtroGasto,
  safeBoxes,
  InsertSafeBox,
  SafeBox,
  accessCodes,
  InsertAccessCode,
  AccessCode,
  weeklyCashEnvelopes,
  InsertWeeklyCashEnvelope,
  WeeklyCashEnvelope,
  weeklyAvailabilitySources,
  InsertWeeklyAvailabilitySource,
  WeeklyAvailabilitySource,
  weeklyAvailabilityRecords,
  InsertWeeklyAvailabilityRecord,
  WeeklyAvailabilityRecord,
  appSettings,
  InsertAppSetting,
  AppSetting,
  historicalCashData,
  InsertHistoricalCashData,
  HistoricalCashData,
  guests,
  InsertGuest,
  Guest,
  onlineCheckinLinks,
  InsertOnlineCheckinLink,
  OnlineCheckinLink,
  hostelSettingsCheckin,
  InsertHostelSettingCheckin,
  HostelSettingCheckin,
  externalImportRuns,
  InsertExternalImportRun,
  ExternalImportRun,
  externalDailyCashRecords,
  InsertExternalDailyCashRecord,
  ExternalDailyCashRecord,
  externalUpcomingReservations,
  InsertExternalUpcomingReservation,
  ExternalUpcomingReservation,
  externalReservationCommunications,
  InsertExternalReservationCommunication,
  ExternalReservationCommunication,
} from "../drizzle/schema";
import { ENV } from "./_core/env";
import { aggregateSupplierExpenses } from "../shared/supplierExpenses";
import { displayOrderUpdates } from "../shared/workerDisplayOrder";
import {
  hasPhysicalRoomNumber,
  resolveGuestRoomAssignment,
} from "../shared/guestRoomAssignment";

let _db: ReturnType<typeof drizzle> | null = null;

function isMissingHostelSettingsColumn(error: unknown) {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    if (current instanceof Error) {
      messages.push(current.message);
      current = (current as Error & { cause?: unknown }).cause;
    } else {
      messages.push(String(current));
      break;
    }
  }
  const message = messages.join(" ");
  return (
    /hostel_settings_checkin/i.test(message) &&
    /(unknown column|doesn't exist|no such column)/i.test(message)
  );
}

function resultRows(result: any): Record<string, unknown>[] {
  if (Array.isArray(result?.[0])) return result[0];
  return Array.isArray(result) ? result : [];
}

async function supportedHostelSettingsData(
  db: any,
  data: Partial<InsertHostelSettingCheckin>
) {
  const columnsResult = await db.execute(sql`SHOW COLUMNS FROM hostel_settings_checkin`);
  const availableColumns = new Set(
    resultRows(columnsResult)
      .map(column => typeof column.Field === "string" ? column.Field : "")
      .filter(Boolean)
  );
  return Object.fromEntries(
    Object.entries(data).filter(([key]) => availableColumns.has(key))
  ) as Partial<InsertHostelSettingCheckin>;
}

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

// ==================== USERS ====================
export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }
  try {
    const values: InsertUser = { openId: user.openId };
    const updateSet: Record<string, unknown> = {};
    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];
    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };
    textFields.forEach(assignNullable);
    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = "admin";
      updateSet.role = "admin";
    }
    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }
    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }
    await db
      .insert(users)
      .values(values)
      .onDuplicateKeyUpdate({ set: updateSet });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(users)
    .where(eq(users.openId, openId))
    .limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function getAllUsers() {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(users)
    .where(eq(users.isActive, true))
    .orderBy(asc(users.displayOrder), asc(users.name));
}

export async function getUserById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function updateUser(id: number, data: Partial<InsertUser>) {
  const db = await getDb();
  if (!db) return;
  await db.update(users).set(data).where(eq(users.id, id));
}

export async function updateUserDisplayOrders(userIds: number[]) {
  const db = await getDb();
  if (!db) return;
  await Promise.all(
    displayOrderUpdates(userIds).map(({ id, displayOrder }) =>
      db.update(users).set({ displayOrder }).where(eq(users.id, id))
    )
  );
}

export async function deleteUser(id: number) {
  const db = await getDb();
  if (!db) return;
  // Delete all shifts assigned to this user first
  await db.delete(shifts).where(eq(shifts.userId, id));
  // Soft delete by setting isActive to false
  await db.update(users).set({ isActive: false }).where(eq(users.id, id));
}

// ==================== BUSINESSES ====================
export async function getAllBusinesses() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(businesses).where(eq(businesses.isActive, true));
}

export async function getBusinessByCode(code: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(businesses)
    .where(eq(businesses.code, code))
    .limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function createBusiness(data: InsertBusiness) {
  const db = await getDb();
  if (!db) return;
  await db.insert(businesses).values(data);
}

export async function ensureOrganizusBusiness() {
  const db = await getDb();
  if (!db) return undefined;

  const existing = await getBusinessByCode("organizus");
  if (existing) return existing;

  await db
    .insert(businesses)
    .values({
      name: "Organizus",
      code: "organizus",
      description: "Organizus",
    })
    .onDuplicateKeyUpdate({
      set: { name: "Organizus", description: "Organizus", isActive: true },
    });

  return getBusinessByCode("organizus");
}

export async function initializeBusinesses() {
  const db = await getDb();
  if (!db) return;
  const existing = await db.select().from(businesses);
  if (existing.length === 0) {
    await db.insert(businesses).values([
      {
        name: "The Spot Central Hostel",
        code: "hostel",
        description: "Hostel",
      },
      { name: "Sweet & Salty", code: "tienda", description: "Tienda/Café" },
    ]);
  }

  await ensureOrganizusBusiness();
}

// ==================== SHIFTS ====================
export async function getShiftsByDateRange(startDate: string, endDate: string) {
  const db = await getDb();
  if (!db) return [];
  const tabletUserIds = db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, "tablet"));
  return db
    .select()
    .from(shifts)
    .where(
      and(
        gte(shifts.scheduledDate, startDate),
        lte(shifts.scheduledDate, endDate),
        notInArray(shifts.userId, tabletUserIds)
      )
    )
    .orderBy(asc(shifts.scheduledDate), asc(shifts.scheduledStart));
}

export async function getShiftsByUser(
  userId: number,
  startDate?: string,
  endDate?: string
) {
  const db = await getDb();
  if (!db) return [];
  const user = await getUserById(userId);
  if (user?.role === "tablet") return [];
  let conditions = [eq(shifts.userId, userId)];
  if (startDate) conditions.push(gte(shifts.scheduledDate, startDate));
  if (endDate) conditions.push(lte(shifts.scheduledDate, endDate));
  return db
    .select()
    .from(shifts)
    .where(and(...conditions))
    .orderBy(desc(shifts.scheduledDate));
}

export async function createShift(data: InsertShift) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(shifts).values(data);
  return result[0].insertId;
}

export async function updateShift(id: number, data: Partial<InsertShift>) {
  const db = await getDb();
  if (!db) return;
  await db.update(shifts).set(data).where(eq(shifts.id, id));
}

export async function getShiftById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const result = await db
    .select()
    .from(shifts)
    .where(eq(shifts.id, id))
    .limit(1);
  return result.length > 0 ? result[0] : null;
}

export async function deleteShift(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(shifts).where(eq(shifts.id, id));
}

export async function clockIn(shiftId: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(shifts)
    .set({ actualStart: new Date(), status: "in_progress" })
    .where(eq(shifts.id, shiftId));
}

export async function clockOut(shiftId: number) {
  const db = await getDb();
  if (!db) return;
  const shift = await db
    .select()
    .from(shifts)
    .where(eq(shifts.id, shiftId))
    .limit(1);
  if (shift.length > 0 && shift[0].actualStart) {
    const start = new Date(shift[0].actualStart);
    const end = new Date();
    const hours = (end.getTime() - start.getTime()) / (1000 * 60 * 60);
    await db
      .update(shifts)
      .set({
        actualEnd: end,
        status: "completed",
        hoursWorked: hours.toFixed(2),
      })
      .where(eq(shifts.id, shiftId));
  }
}

// ==================== CASH REGISTERS ====================
export async function getCashRegistersByBusiness(
  businessId: number,
  startDate?: string,
  endDate?: string
) {
  const db = await getDb();
  if (!db) return [];
  let conditions = [eq(cashRegisters.businessId, businessId)];
  if (startDate) conditions.push(gte(cashRegisters.date, startDate));
  if (endDate) conditions.push(lte(cashRegisters.date, endDate));
  return db
    .select()
    .from(cashRegisters)
    .where(and(...conditions))
    .orderBy(desc(cashRegisters.date));
}

export async function getOpenCashRegister(businessId: number, userId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(cashRegisters)
    .where(
      and(
        eq(cashRegisters.businessId, businessId),
        eq(cashRegisters.userId, userId),
        eq(cashRegisters.status, "open")
      )
    )
    .limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function createCashRegister(data: InsertCashRegister) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(cashRegisters).values(data);
  return result[0].insertId;
}

export async function updateCashRegister(
  id: number,
  data: Partial<InsertCashRegister>
) {
  const db = await getDb();
  if (!db) return;
  await db.update(cashRegisters).set(data).where(eq(cashRegisters.id, id));
}

export async function closeCashRegister(
  id: number,
  closingAmount: string,
  notes?: string
) {
  const db = await getDb();
  if (!db) return;
  // Get all transactions for this cash register
  const txns = await db
    .select()
    .from(transactions)
    .where(eq(transactions.cashRegisterId, id));
  const register = await db
    .select()
    .from(cashRegisters)
    .where(eq(cashRegisters.id, id))
    .limit(1);
  if (register.length === 0) return;

  const opening = parseFloat(register[0].openingAmount || "0");
  const cashWithdrawn = parseFloat(register[0].cashWithdrawn || "0");
  let totalIncome = 0;
  let totalExpense = 0;

  txns.forEach(t => {
    if (t.type === "income" && t.paymentMethod === "cash")
      totalIncome += parseFloat(t.amount || "0");
    if (t.type === "expense" && t.paymentMethod === "cash")
      totalExpense += parseFloat(t.amount || "0");
  });

  const expectedAmount = opening + totalIncome - totalExpense - cashWithdrawn;
  const difference = parseFloat(closingAmount) - expectedAmount;

  await db
    .update(cashRegisters)
    .set({
      closingAmount,
      expectedAmount: expectedAmount.toFixed(2),
      difference: difference.toFixed(2),
      status: "closed",
      notes,
    })
    .where(eq(cashRegisters.id, id));
}

// ==================== TRANSACTIONS ====================
export async function getTransactionsByBusiness(
  businessId: number,
  startDate?: string,
  endDate?: string
) {
  const db = await getDb();
  if (!db) return [];
  let conditions = [eq(transactions.businessId, businessId)];
  if (startDate) conditions.push(gte(transactions.date, startDate));
  if (endDate) conditions.push(lte(transactions.date, endDate));
  return db
    .select()
    .from(transactions)
    .where(and(...conditions))
    .orderBy(desc(transactions.date), desc(transactions.createdAt));
}

export async function createTransaction(data: InsertTransaction) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(transactions).values(data);
  return result[0].insertId;
}

export async function updateTransaction(
  id: number,
  data: Partial<InsertTransaction>
) {
  const db = await getDb();
  if (!db) return;
  await db.update(transactions).set(data).where(eq(transactions.id, id));
}

export async function deleteTransaction(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(transactions).where(eq(transactions.id, id));
}

// ==================== INVOICES ====================
export async function getInvoicesByBusiness(
  businessId: number,
  startDate?: string,
  endDate?: string
) {
  const db = await getDb();
  if (!db) return [];
  let conditions = [eq(invoices.businessId, businessId)];
  if (startDate) conditions.push(gte(invoices.invoiceDate, startDate));
  if (endDate) conditions.push(lte(invoices.invoiceDate, endDate));
  return db
    .select()
    .from(invoices)
    .where(and(...conditions))
    .orderBy(desc(invoices.invoiceDate));
}

export async function getInvoiceById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const result = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, id))
    .limit(1);
  return result[0] || null;
}

export async function createInvoice(data: InsertInvoice) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(invoices).values(data);
  return result[0].insertId;
}

export async function updateInvoice(id: number, data: Partial<InsertInvoice>) {
  const db = await getDb();
  if (!db) return;
  await db.update(invoices).set(data).where(eq(invoices.id, id));
}

export async function deleteInvoice(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(invoices).where(eq(invoices.id, id));
}

// ==================== ISSUED INVOICES ====================
export async function getIssuedInvoices(startDate?: string, endDate?: string) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (startDate) conditions.push(gte(issuedInvoices.invoiceDate, startDate));
  if (endDate) conditions.push(lte(issuedInvoices.invoiceDate, endDate));
  return db
    .select()
    .from(issuedInvoices)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(issuedInvoices.invoiceDate));
}

export async function createIssuedInvoice(data: InsertIssuedInvoice) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(issuedInvoices).values(data);
  return result[0].insertId;
}

export async function deleteIssuedInvoice(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(issuedInvoices).where(eq(issuedInvoices.id, id));
}

// ==================== INVENTORY ====================
export async function getInventoryByBusiness(businessId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.businessId, businessId),
        eq(inventoryItems.isActive, true)
      )
    )
    .orderBy(asc(inventoryItems.category), asc(inventoryItems.name));
}

export async function getLowStockItems(businessId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.businessId, businessId),
        eq(inventoryItems.isActive, true),
        sql`${inventoryItems.currentStock} <= ${inventoryItems.minimumStock}`
      )
    );
}

export async function createInventoryItem(data: InsertInventoryItem) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(inventoryItems).values(data);
  return result[0].insertId;
}

export async function updateInventoryItem(
  id: number,
  data: Partial<InsertInventoryItem>
) {
  const db = await getDb();
  if (!db) return;
  await db.update(inventoryItems).set(data).where(eq(inventoryItems.id, id));
}

export async function deleteInventoryItem(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(inventoryItems).where(eq(inventoryItems.id, id));
}

export async function adjustStock(
  itemId: number,
  userId: number,
  quantity: number,
  type: "in" | "out" | "adjustment",
  reason?: string
) {
  const db = await getDb();
  if (!db) return;
  const item = await db
    .select()
    .from(inventoryItems)
    .where(eq(inventoryItems.id, itemId))
    .limit(1);
  if (item.length === 0) return;

  const previousStock = parseFloat(item[0].currentStock || "0");
  let newStock = previousStock;
  if (type === "in") newStock += quantity;
  else if (type === "out") newStock -= quantity;
  else newStock = quantity;

  await db.insert(stockMovements).values({
    inventoryItemId: itemId,
    userId,
    type,
    quantity: quantity.toString(),
    previousStock: previousStock.toString(),
    newStock: newStock.toString(),
    reason,
  });

  await db
    .update(inventoryItems)
    .set({ currentStock: newStock.toString() })
    .where(eq(inventoryItems.id, itemId));
}

// ==================== ORDERS ====================
export async function getOrdersByBusiness(businessId: number, status?: string) {
  const db = await getDb();
  if (!db) return [];
  let conditions = [eq(orders.businessId, businessId)];
  if (status) conditions.push(eq(orders.status, status as any));
  return db
    .select()
    .from(orders)
    .where(and(...conditions))
    .orderBy(desc(orders.orderDate));
}

export async function createOrder(data: InsertOrder) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(orders).values(data);
  return result[0].insertId;
}

export async function updateOrder(id: number, data: Partial<InsertOrder>) {
  const db = await getDb();
  if (!db) return;
  await db.update(orders).set(data).where(eq(orders.id, id));
}

export async function getOrderItems(orderId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
}

export async function addOrderItem(data: InsertOrderItem) {
  const db = await getDb();
  if (!db) return;
  await db.insert(orderItems).values(data);
}

// ==================== INCIDENTS ====================
export async function getIncidentsByBusiness(
  businessId: number,
  status?: string
) {
  const db = await getDb();
  if (!db) return [];
  let conditions = [eq(incidents.businessId, businessId)];
  if (status) conditions.push(eq(incidents.status, status as any));
  return db
    .select()
    .from(incidents)
    .where(and(...conditions))
    .orderBy(desc(incidents.createdAt));
}

export async function createIncident(data: InsertIncident) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(incidents).values(data);
  return result[0].insertId;
}

export async function updateIncident(
  id: number,
  data: Partial<InsertIncident>
) {
  const db = await getDb();
  if (!db) return;
  await db.update(incidents).set(data).where(eq(incidents.id, id));
}

export async function deleteIncident(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(incidents).where(eq(incidents.id, id));
}

// ==================== TASKS ====================
export async function getTasks(
  businessId?: number,
  assignedTo?: number,
  status?: string
) {
  const db = await getDb();
  if (!db) return [];
  let conditions: any[] = [];
  if (businessId) conditions.push(eq(tasks.businessId, businessId));
  if (assignedTo) conditions.push(eq(tasks.assignedTo, assignedTo));
  if (status) conditions.push(eq(tasks.status, status as any));
  return db
    .select()
    .from(tasks)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(tasks.createdAt));
}

export async function createTask(data: InsertTask) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(tasks).values(data);
  return result[0].insertId;
}

export async function updateTask(id: number, data: Partial<InsertTask>) {
  const db = await getDb();
  if (!db) return;
  await db.update(tasks).set(data).where(eq(tasks.id, id));
}

export async function deleteTask(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(tasks).where(eq(tasks.id, id));
}

// ==================== DASHBOARD STATS ====================
export async function getDashboardMonthlyCashComparison(now = new Date()) {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible");
  const asOfDate = madridCashComparisonDate(now);
  const year = Number(asOfDate.slice(0, 4));
  const month = Number(asOfDate.slice(5, 7));
  const [closings, historical] = await Promise.all([
    db.select({
      date: cashClosings.date,
      businessType: businesses.code,
      zReading: cashClosings.zReading,
      status: cashClosings.status,
    })
      .from(cashClosings)
      .innerJoin(businesses, eq(cashClosings.businessId, businesses.id))
      .where(and(
        gte(cashClosings.date, `${year - 5}-01-01`),
        lte(cashClosings.date, asOfDate),
        sql`MONTH(${cashClosings.date}) = ${month}`,
        eq(cashClosings.status, "closed"),
        or(eq(businesses.code, "hostel"), eq(businesses.code, "tienda"))
      )),
    db.select({
      id: historicalCashData.id,
      year: historicalCashData.year,
      month: historicalCashData.month,
      businessType: historicalCashData.businessType,
      totalZ: historicalCashData.totalZ,
    })
      .from(historicalCashData)
      .where(and(
        gte(historicalCashData.year, year - 5),
        lt(historicalCashData.year, year),
        eq(historicalCashData.month, month)
      )),
  ]);
  return buildMonthlyCashComparison(asOfDate, closings, historical);
}

export async function getDashboardStats(
  businessId: number,
  startDate: string,
  endDate: string
) {
  const db = await getDb();
  if (!db) return null;

  console.log(
    "[getDashboardStats] businessId:",
    businessId,
    "startDate:",
    startDate,
    "endDate:",
    endDate
  );

  // Usar cashClosings para obtener los totales reales
  const closings = await db
    .select()
    .from(cashClosings)
    .where(
      and(
        eq(cashClosings.businessId, businessId),
        gte(cashClosings.date, startDate),
        lte(cashClosings.date, endDate)
      )
    );

  console.log("[getDashboardStats] Found", closings.length, "closings");
  if (closings.length > 0) {
    console.log(
      "[getDashboardStats] First closing:",
      closings[0].date,
      "zReading:",
      closings[0].zReading
    );
    console.log(
      "[getDashboardStats] Last closing:",
      closings[closings.length - 1].date
    );
  }

  // También obtener transacciones antiguas por compatibilidad
  const txns = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.businessId, businessId),
        gte(transactions.date, startDate),
        lte(transactions.date, endDate)
      )
    );

  let totalIncomeZ = 0; // Ingresos de caja (zReading)
  let otherIncome = 0; // Otros ingresos (type='ingreso')
  let totalExpenses = 0;
  let totalDifference = 0;
  let withdrawnCash = 0;
  let withdrawnCards = 0;
  let prepaidBooking = 0;

  // Solo los cierres cerrados aportan ingresos y retiradas al dashboard.
  ({
    totalIncomeZ,
    totalDifference,
    withdrawnCash,
    withdrawnCards,
    prepaidBooking,
  } = aggregateClosedCashSummary(closings));

  // Sumar gastos de facturas
  const invs = await db
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, businessId),
        gte(invoices.invoiceDate, startDate),
        lte(invoices.invoiceDate, endDate)
      )
    );
  invs.forEach(inv => {
    totalExpenses += parseFloat(inv.totalAmount || "0");
  });

  // Sumar otros gastos (sueldos, seguros, impuestos, etc.)
  const otrosGastosTotal = await getTotalOtrosGastos(
    businessId,
    startDate,
    endDate
  );
  totalExpenses += otrosGastosTotal;

  // Sumar otros ingresos (separado de ingresos Z)
  otherIncome = await getTotalOtrosIngresos(businessId, startDate, endDate);

  // También sumar transacciones antiguas si existen
  let oldTxnsIncome = 0;
  txns.forEach(t => {
    if (t.type === "income") oldTxnsIncome += parseFloat(t.amount || "0");
    else totalExpenses += parseFloat(t.amount || "0");
  });

  const lowStock = await getLowStockItems(businessId);
  const openIncidents = await getIncidentsByBusiness(businessId, "open");
  const pendingOrders = await getOrdersByBusiness(businessId, "pending");

  return {
    totalIncomeZ, // Ingresos de caja (zReading)
    otherIncome, // Otros ingresos (type='ingreso')
    totalIncome: totalIncomeZ + otherIncome + oldTxnsIncome, // Total para balance
    totalExpenses,
    netResult: totalIncomeZ + otherIncome + oldTxnsIncome - totalExpenses,
    totalDifference,
    withdrawnCash,
    withdrawnCards,
    prepaidBooking,
    lowStockCount: lowStock.length,
    openIncidentsCount: openIncidents.length,
    pendingOrdersCount: pendingOrders.length,
  };
}

export async function getSupplierExpenses(
  businessId: number,
  startDate: string,
  endDate: string
) {
  const db = await getDb();
  if (!db) return [];
  const invs = await db
    .select({ supplier: invoices.supplier, totalAmount: invoices.totalAmount })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, businessId),
        gte(invoices.invoiceDate, startDate),
        lte(invoices.invoiceDate, endDate)
      )
    );
  return aggregateSupplierExpenses(invs);
}

export async function getDashboardTrend(
  businessId: number,
  startDate: string,
  endDate: string
) {
  const db = await getDb();
  if (!db) return [];
  const [closings, invs, others] = await Promise.all([
    db
      .select({
        date: cashClosings.date,
        amount: cashClosings.zReading,
        status: cashClosings.status,
      })
      .from(cashClosings)
      .where(
        and(
          eq(cashClosings.businessId, businessId),
          gte(cashClosings.date, startDate),
          lte(cashClosings.date, endDate)
        )
      ),
    db
      .select({ date: invoices.invoiceDate, amount: invoices.totalAmount })
      .from(invoices)
      .where(
        and(
          eq(invoices.businessId, businessId),
          gte(invoices.invoiceDate, startDate),
          lte(invoices.invoiceDate, endDate)
        )
      ),
    db
      .select({
        date: otrosGastos.fecha,
        amount: otrosGastos.importe,
        type: otrosGastos.type,
      })
      .from(otrosGastos)
      .where(
        and(
          eq(otrosGastos.businessId, businessId),
          gte(otrosGastos.fecha, startDate),
          lte(otrosGastos.fecha, endDate)
        )
      ),
  ]);
  return aggregateDashboardTrend(
    [
      ...closings
        .filter(closing => closing.status === "closed")
        .map(closing => ({ date: closing.date, amount: closing.amount })),
      ...others
        .filter(entry => entry.type === "ingreso")
        .map(entry => ({ date: entry.date, amount: entry.amount })),
    ],
    [
      ...invs
        .filter(invoice => Boolean(invoice.date))
        .map(invoice => ({ date: invoice.date!, amount: invoice.amount })),
      ...others
        .filter(entry => entry.type === "gasto")
        .map(entry => ({ date: entry.date, amount: entry.amount })),
    ]
  );
}

export async function getHoursWorkedByUser(
  userId: number,
  startDate: string,
  endDate: string
) {
  const db = await getDb();
  if (!db) return 0;
  const userShifts = await db
    .select()
    .from(shifts)
    .where(
      and(
        eq(shifts.userId, userId),
        eq(shifts.status, "completed"),
        gte(shifts.scheduledDate, startDate),
        lte(shifts.scheduledDate, endDate)
      )
    );

  return userShifts.reduce(
    (sum, s) => sum + parseFloat(s.hoursWorked || "0"),
    0
  );
}

// ==================== SUPPLIERS ====================
export async function getAllSuppliers() {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(suppliers)
    .where(eq(suppliers.isActive, true))
    .orderBy(asc(suppliers.name));
}

export async function createSupplier(data: InsertSupplier) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(suppliers).values(data);
  return result[0].insertId;
}

export async function updateSupplier(
  id: number,
  data: Partial<InsertSupplier>
) {
  const db = await getDb();
  if (!db) return;
  await db.update(suppliers).set(data).where(eq(suppliers.id, id));
}

export async function deleteSupplier(id: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(suppliers)
    .set({ isActive: false })
    .where(eq(suppliers.id, id));
}

// ==================== SHIFT TEMPLATES ====================
export async function getAllShiftTemplates() {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(shiftTemplates)
    .where(eq(shiftTemplates.isActive, true))
    .orderBy(asc(shiftTemplates.dayOfWeek));
}

export async function createShiftTemplate(data: InsertShiftTemplate) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(shiftTemplates).values(data);
  return result[0].insertId;
}

export async function updateShiftTemplate(
  id: number,
  data: Partial<InsertShiftTemplate>
) {
  const db = await getDb();
  if (!db) return;
  await db.update(shiftTemplates).set(data).where(eq(shiftTemplates.id, id));
}

export async function deleteShiftTemplate(id: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(shiftTemplates)
    .set({ isActive: false })
    .where(eq(shiftTemplates.id, id));
}

export async function generateShiftsFromTemplates(
  startDate: string,
  endDate: string
) {
  const db = await getDb();
  if (!db) return;

  const templates = await getAllShiftTemplates();
  const start = new Date(startDate);
  const end = new Date(endDate);

  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dayOfWeek = d.getDay();
    const dateStr = d.toISOString().split("T")[0];

    // Check if shifts already exist for this date
    const existingShifts = await db
      .select()
      .from(shifts)
      .where(eq(shifts.scheduledDate, dateStr));
    if (existingShifts.length > 0) continue;

    // Create shifts from templates for this day
    const dayTemplates = templates.filter(t => t.dayOfWeek === dayOfWeek);
    for (const template of dayTemplates) {
      await db.insert(shifts).values({
        userId: template.userId,
        scheduledDate: dateStr,
        scheduledStart: template.scheduledStart,
        scheduledEnd: template.scheduledEnd,
        status: "scheduled",
      });
    }
  }
}

// ==================== EMPLOYEE MANAGEMENT ====================
import bcrypt from "bcryptjs";

export async function createEmployeeWithCredentials(
  name: string,
  email: string | undefined,
  username: string,
  password: string,
  role: "user" | "admin" | "housekeeping" | "tablet" = "user"
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // Check if username already exists
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.username, username));
  if (existing.length > 0) {
    throw new Error("El nombre de usuario ya existe");
  }

  // Generate a unique openId for manual employees
  const openId = `manual_${Date.now()}_${Math.random().toString(36).substring(7)}`;

  // Hash the password
  const passwordHash = await bcrypt.hash(password, 10);

  const result = await db.insert(users).values({
    openId,
    name,
    email,
    username,
    passwordHash,
    loginMethod: "password",
    role,
    isActive: true,
    lastSignedIn: new Date(),
  });
  return result[0].insertId;
}

export async function updateUserPassword(userId: number, newPassword: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await db.update(users).set({ passwordHash }).where(eq(users.id, userId));
}

export async function getUserByUsername(username: string) {
  const db = await getDb();
  if (!db) return null;
  const result = await db
    .select()
    .from(users)
    .where(eq(users.username, username));
  return result[0] || null;
}

export async function verifyUserPassword(username: string, password: string) {
  const user = await getUserByUsername(username);
  if (!user || !user.passwordHash) return null;

  const isValid = await bcrypt.compare(password, user.passwordHash);
  return isValid ? user : null;
}

// ==================== CASH REGISTER AUTO ====================
export async function getOrCreateDailyCashRegister(
  businessId: number,
  userId: number,
  date: string
) {
  const db = await getDb();
  if (!db) return null;

  // Check if cash register exists for this date and business
  const existing = await db
    .select()
    .from(cashRegisters)
    .where(
      and(
        eq(cashRegisters.businessId, businessId),
        eq(cashRegisters.date, date)
      )
    )
    .limit(1);

  if (existing.length > 0) {
    return existing[0];
  }

  // Get previous day's closing amount
  const previousDate = new Date(date);
  previousDate.setDate(previousDate.getDate() - 1);
  const prevDateStr = previousDate.toISOString().split("T")[0];

  const previousCash = await db
    .select()
    .from(cashRegisters)
    .where(
      and(
        eq(cashRegisters.businessId, businessId),
        eq(cashRegisters.date, prevDateStr),
        eq(cashRegisters.status, "closed")
      )
    )
    .limit(1);

  const openingAmount =
    previousCash.length > 0 ? previousCash[0].closingAmount || "0" : "0";

  // Create new cash register
  const result = await db.insert(cashRegisters).values({
    businessId,
    userId,
    date,
    openingAmount,
    status: "open",
  });

  const newCash = await db
    .select()
    .from(cashRegisters)
    .where(eq(cashRegisters.id, result[0].insertId))
    .limit(1);
  return newCash[0];
}

// ==================== CASH CLOSINGS (Cierres de Caja Detallados) ====================
export async function getCashClosingsByBusiness(
  businessId: number,
  startDate?: string,
  endDate?: string
) {
  const db = await getDb();
  if (!db) return [];
  let conditions = [eq(cashClosings.businessId, businessId)];
  if (startDate) conditions.push(gte(cashClosings.date, startDate));
  if (endDate) conditions.push(lte(cashClosings.date, endDate));
  return db
    .select()
    .from(cashClosings)
    .where(and(...conditions))
    .orderBy(desc(cashClosings.date));
}

export async function getCashClosingByDate(businessId: number, date: string) {
  const db = await getDb();
  if (!db) return null;
  const result = await db
    .select()
    .from(cashClosings)
    .where(
      and(eq(cashClosings.businessId, businessId), eq(cashClosings.date, date))
    )
    .limit(1);
  return result.length > 0 ? result[0] : null;
}

export async function getPreviousCashClosing(businessId: number, date: string) {
  const db = await getDb();
  if (!db) return null;
  // Buscar el cierre del día anterior (cerrado o no)
  const result = await db
    .select()
    .from(cashClosings)
    .where(
      and(
        eq(cashClosings.businessId, businessId),
        sql`${cashClosings.date} < ${date}`
      )
    )
    .orderBy(desc(cashClosings.date))
    .limit(1);
  return result.length > 0 ? result[0] : null;
}

export async function getOrCreateCashClosing(
  businessId: number,
  userId: number,
  date: string
) {
  const db = await getDb();
  if (!db) return null;

  // Check if closing exists for this date
  const existing = await getCashClosingByDate(businessId, date);

  // Get previous day's closing to get the change
  const previous = await getPreviousCashClosing(businessId, date);
  // Usar changeForNextDay si existe y no es 0, sino usar totalCash del día anterior
  const previousChangeValue = previous
    ? parseFloat(previous.changeForNextDay || "0") > 0
      ? previous.changeForNextDay
      : parseFloat(previous.totalCash || "0") > 0
        ? previous.totalCash
        : "0"
    : "0";

  // Si ya existe pero el previousChange es 0 y tenemos un valor del día anterior, actualizarlo
  if (existing) {
    if (
      parseFloat(existing.previousChange || "0") === 0 &&
      parseFloat(previousChangeValue) > 0
    ) {
      await db
        .update(cashClosings)
        .set({ previousChange: previousChangeValue })
        .where(eq(cashClosings.id, existing.id));
      return { ...existing, previousChange: previousChangeValue };
    }
    return existing;
  }

  const previousChange = previousChangeValue;

  // Create new closing
  const result = await db.insert(cashClosings).values({
    businessId,
    userId,
    date,
    previousChange,
    status: "draft",
  });

  const newClosing = await db
    .select()
    .from(cashClosings)
    .where(eq(cashClosings.id, result[0].insertId))
    .limit(1);
  return newClosing[0];
}

export async function updateCashClosing(
  id: number,
  data: Partial<InsertCashClosing>
) {
  const db = await getDb();
  if (!db) return;
  await db.update(cashClosings).set(data).where(eq(cashClosings.id, id));

  // Si se actualiza changeForNextDay o totalCash, actualizar el previousChange del día siguiente
  if (data.changeForNextDay || data.totalCash) {
    // Obtener el cierre actual para saber la fecha y negocio
    const current = await db
      .select()
      .from(cashClosings)
      .where(eq(cashClosings.id, id))
      .limit(1);
    if (current.length > 0) {
      const currentClosing = current[0];
      const currentDate = new Date(currentClosing.date);
      const nextDate = new Date(currentDate);
      nextDate.setDate(nextDate.getDate() + 1);
      const nextDateStr = nextDate.toISOString().split("T")[0];

      // Buscar si existe cierre del día siguiente
      const nextClosing = await db
        .select()
        .from(cashClosings)
        .where(
          and(
            eq(cashClosings.businessId, currentClosing.businessId),
            eq(cashClosings.date, nextDateStr)
          )
        )
        .limit(1);

      if (nextClosing.length > 0) {
        // Actualizar el previousChange del día siguiente
        const newPreviousChange =
          data.changeForNextDay ||
          data.totalCash ||
          currentClosing.changeForNextDay ||
          currentClosing.totalCash ||
          "0";
        await db
          .update(cashClosings)
          .set({ previousChange: newPreviousChange })
          .where(eq(cashClosings.id, nextClosing[0].id));
      }
    }
  }
}

export async function closeCashClosing(id: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(cashClosings)
    .set({ status: "closed" })
    .where(eq(cashClosings.id, id));
}

export async function reopenCashClosing(id: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(cashClosings)
    .set({ status: "draft" })
    .where(eq(cashClosings.id, id));
}

// ==================== CASH MOVEMENTS (Entradas/Salidas) ====================
export async function getCashMovementsByClosing(cashClosingId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(cashMovements)
    .where(eq(cashMovements.cashClosingId, cashClosingId))
    .orderBy(asc(cashMovements.createdAt));
}

export async function createCashMovement(data: InsertCashMovement) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(cashMovements).values(data);
  return result[0].insertId;
}

export async function deleteCashMovement(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(cashMovements).where(eq(cashMovements.id, id));
}

// ==================== CSV EXPORT ====================
export async function exportCashClosingsToCSV(
  businessId: number,
  startDate: string,
  endDate: string
) {
  const closings = await getCashClosingsByBusiness(
    businessId,
    startDate,
    endDate
  );

  const headers = [
    "Fecha",
    "Monedas 0.10",
    "Monedas 0.20",
    "Monedas 0.50",
    "Monedas 1€",
    "Monedas 2€",
    "Billetes 5€",
    "Billetes 10€",
    "Billetes 20€",
    "Billetes 50€",
    "Total Efectivo",
    "Total Tarjetas",
    "Z",
    "Cambio Anterior",
    "Prepago Booking",
    "Retirado Efectivo",
    "Retirado Tarjetas",
    "Total Esperado",
    "Total Real",
    "Descuadre",
    "Cambio Siguiente",
    "Estado",
  ];

  const rows = closings.map(c => [
    c.date,
    c.coins010,
    c.coins020,
    c.coins050,
    c.coins100,
    c.coins200,
    c.bills5,
    c.bills10,
    c.bills20,
    c.bills50,
    c.totalCash,
    c.totalCards,
    c.zReading,
    c.previousChange,
    c.prepaidBooking,
    c.withdrawnCash,
    c.withdrawnCards,
    c.expectedTotal,
    c.actualTotal,
    c.difference,
    c.changeForNextDay,
    c.status,
  ]);

  const csv = [headers.join(","), ...rows.map(r => r.join(","))].join("\n");
  return csv;
}

// ==================== NOTIFICATIONS ====================
export async function createNotification(data: InsertNotification) {
  const db = await getDb();
  if (!db) return;
  const result = await db.insert(notifications).values(data);
  return result[0].insertId;
}

export async function getNotificationsByUser(userId: number, limit = 50) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
}

export async function getUnreadNotificationsCount(userId: number) {
  const db = await getDb();
  if (!db) return 0;
  const result = await db
    .select({ count: sql<number>`count(*)` })
    .from(notifications)
    .where(
      and(eq(notifications.userId, userId), eq(notifications.isRead, false))
    );
  return result[0]?.count || 0;
}

export async function markNotificationAsRead(id: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(notifications)
    .set({ isRead: true })
    .where(eq(notifications.id, id));
}

export async function markAllNotificationsAsRead(userId: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(notifications)
    .set({ isRead: true })
    .where(eq(notifications.userId, userId));
}

export async function deleteOldNotifications(daysOld = 30) {
  const db = await getDb();
  if (!db) return;
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - daysOld);
  await db
    .delete(notifications)
    .where(sql`${notifications.createdAt} < ${cutoffDate}`);
}

// ==================== ROOM STATUS ====================
export async function getRoomStatusByDate(date: string) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(roomStatus).where(eq(roomStatus.date, date));
}

export async function updateRoomStatus(data: {
  roomNumber: string;
  date: string;
  status: "checkout" | "continues" | "empty" | "ready";
  beds?: number;
  notes?: string;
  updatedBy: number;
}) {
  const db = await getDb();
  if (!db) return null;

  const existing = await db
    .select()
    .from(roomStatus)
    .where(
      and(
        eq(roomStatus.roomNumber, data.roomNumber),
        eq(roomStatus.date, data.date)
      )
    )
    .limit(1);

  if (existing.length > 0) {
    await db
      .update(roomStatus)
      .set({
        status: data.status,
        beds: data.beds,
        notes: data.notes,
        updatedBy: data.updatedBy,
      })
      .where(eq(roomStatus.id, existing[0].id));
    return { ...existing[0], ...data };
  } else {
    await db.insert(roomStatus).values(data);
    const inserted = await db
      .select()
      .from(roomStatus)
      .where(
        and(
          eq(roomStatus.roomNumber, data.roomNumber),
          eq(roomStatus.date, data.date)
        )
      )
      .limit(1);
    return inserted[0] || null;
  }
}

// ==================== OTROS GASTOS ====================
export async function createOtroGasto(data: {
  businessId: number;
  type: "gasto" | "ingreso";
  concepto: string;
  categoria: "sueldos" | "seguridad_social" | "impuestos" | "seguros" | "otros";
  categoriaOtros?: string;
  importe: string;
  paymentMethod?:
    | "cuenta_bancaria"
    | "tarjeta"
    | "ana"
    | "juanlu"
    | "caja_hostel"
    | "caja_tienda"
    | "caja_fuerte"
    | "caja_fuerte_cambio"
    | "otros";
  fecha: string;
  notas?: string;
  createdBy: number;
}) {
  const db = await getDb();
  if (!db) return null;

  // Construir objeto de inserción manualmente para evitar problemas con campos auto-generados
  const insertData = {
    businessId: data.businessId,
    type: data.type,
    concepto: data.concepto,
    categoria: data.categoria,
    categoriaOtros: data.categoriaOtros || null,
    importe: data.importe,
    paymentMethod: data.paymentMethod || null,
    fecha: data.fecha,
    notas: data.notas || null,
    createdBy: data.createdBy,
  };

  const result = await db.insert(otrosGastos).values(insertData);
  return result[0].insertId;
}

export async function listOtrosGastos(
  businessId: number,
  startDate?: string,
  endDate?: string
) {
  const db = await getDb();
  if (!db) return [];

  if (startDate && endDate) {
    return db
      .select()
      .from(otrosGastos)
      .where(
        and(
          eq(otrosGastos.businessId, businessId),
          gte(otrosGastos.fecha, startDate),
          lte(otrosGastos.fecha, endDate)
        )
      )
      .orderBy(desc(otrosGastos.fecha));
  }

  return db
    .select()
    .from(otrosGastos)
    .where(eq(otrosGastos.businessId, businessId))
    .orderBy(desc(otrosGastos.fecha));
}

export async function updateOtroGasto(
  id: number,
  data: Partial<InsertOtroGasto>
) {
  const db = await getDb();
  if (!db) return;
  await db.update(otrosGastos).set(data).where(eq(otrosGastos.id, id));
}

export async function deleteOtroGasto(id: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(otrosGastos).where(eq(otrosGastos.id, id));
}

export async function getTotalOtrosGastos(
  businessId: number,
  startDate?: string,
  endDate?: string
) {
  const db = await getDb();
  if (!db) return 0;

  let conditions = and(
    eq(otrosGastos.businessId, businessId),
    eq(otrosGastos.type, "gasto")
  ) as any;

  if (startDate && endDate) {
    conditions = and(
      eq(otrosGastos.businessId, businessId),
      eq(otrosGastos.type, "gasto"),
      gte(otrosGastos.fecha, startDate),
      lte(otrosGastos.fecha, endDate)
    ) as any;
  }

  const result = await db
    .select({
      total: sql<string>`COALESCE(SUM(CAST(${otrosGastos.importe} AS DECIMAL(10,2))), 0)`,
    })
    .from(otrosGastos)
    .where(conditions);

  return parseFloat(result[0]?.total || "0");
}

export async function getTotalOtrosIngresos(
  businessId: number,
  startDate?: string,
  endDate?: string
) {
  const db = await getDb();
  if (!db) return 0;

  let conditions = and(
    eq(otrosGastos.businessId, businessId),
    eq(otrosGastos.type, "ingreso")
  ) as any;

  if (startDate && endDate) {
    conditions = and(
      eq(otrosGastos.businessId, businessId),
      eq(otrosGastos.type, "ingreso"),
      gte(otrosGastos.fecha, startDate),
      lte(otrosGastos.fecha, endDate)
    ) as any;
  }

  const result = await db
    .select({
      total: sql<string>`COALESCE(SUM(CAST(${otrosGastos.importe} AS DECIMAL(10,2))), 0)`,
    })
    .from(otrosGastos)
    .where(conditions);

  return parseFloat(result[0]?.total || "0");
}

export async function getDailyWithdrawals(
  businessId: number,
  startDate: string,
  endDate: string
) {
  const db = await getDb();
  if (!db) return [];

  const result = await db
    .select({
      date: cashClosings.date,
      cashWithdrawn: cashClosings.withdrawnCash,
      cardWithdrawn: cashClosings.withdrawnCards,
    })
    .from(cashClosings)
    .where(
      and(
        eq(cashClosings.businessId, businessId),
        eq(cashClosings.status, "closed"),
        gte(cashClosings.date, startDate),
        lte(cashClosings.date, endDate)
      )
    )
    .orderBy(cashClosings.date);

  return result;
}

// ==================== SAFE BOXES (Cajas Fuertes) ====================
export async function getSafeBoxMovements(
  businessId: number,
  limit: number = 30
) {
  const db = await getDb();
  if (!db) return [];

  return db
    .select()
    .from(safeBoxes)
    .where(eq(safeBoxes.businessId, businessId))
    .orderBy(desc(safeBoxes.date), desc(safeBoxes.id))
    .limit(limit);
}

export async function createSafeBoxMovement(data: InsertSafeBox) {
  const db = await getDb();
  if (!db) return;

  const result = await db.insert(safeBoxes).values({
    ...data,
    accumulated: "0.00",
  });
  await recalculateSafeBoxAccumulated(data.businessId);

  return result;
}

export async function updateSafeBoxMovement(
  id: number,
  data: Partial<InsertSafeBox>
) {
  const db = await getDb();
  if (!db) return;

  const currentMovement = await db
    .select({ businessId: safeBoxes.businessId })
    .from(safeBoxes)
    .where(eq(safeBoxes.id, id))
    .limit(1);
  if (currentMovement.length === 0) return;

  await db.update(safeBoxes).set(data).where(eq(safeBoxes.id, id));
  await recalculateSafeBoxAccumulated(currentMovement[0].businessId);
}

export async function deleteSafeBoxMovement(id: number) {
  const db = await getDb();
  if (!db) return;

  const movement = await db
    .select()
    .from(safeBoxes)
    .where(eq(safeBoxes.id, id))
    .limit(1);
  if (movement.length === 0) return;

  await db.delete(safeBoxes).where(eq(safeBoxes.id, id));

  await recalculateSafeBoxAccumulated(movement[0].businessId);
}

async function recalculateSafeBoxAccumulated(businessId: number) {
  const db = await getDb();
  if (!db) return;

  // Get all movements for this business ordered by date and id
  const allMovements = await db
    .select()
    .from(safeBoxes)
    .where(eq(safeBoxes.businessId, businessId))
    .orderBy(safeBoxes.date, safeBoxes.id);

  const accumulatedById = calculateSafeBoxAccumulations(allMovements);
  for (const movement of allMovements) {
    await db
      .update(safeBoxes)
      .set({ accumulated: accumulatedById.get(movement.id) || "0.00" })
      .where(eq(safeBoxes.id, movement.id));
  }
}

export async function updateSafeBoxCheckStatus(
  id: number,
  checkStatus: "unchecked" | "correct" | "incorrect"
) {
  const db = await getDb();
  if (!db) return;

  await db.update(safeBoxes).set({ checkStatus }).where(eq(safeBoxes.id, id));
}

// ==================== ACCESS CODES (Códigos de Acceso) ====================

export async function getAllAccessCodes() {
  const db = await getDb();
  if (!db) return [];
  return await db
    .select()
    .from(accessCodes)
    .orderBy(asc(accessCodes.roomNumber));
}

export async function getAccessCodeById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const [code] = await db
    .select()
    .from(accessCodes)
    .where(eq(accessCodes.id, id));
  return code;
}

export async function createAccessCode(data: InsertAccessCode) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const [code] = await db.insert(accessCodes).values(data).$returningId();
  return code.id;
}

export async function updateAccessCode(
  id: number,
  data: Partial<InsertAccessCode>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(accessCodes).set(data).where(eq(accessCodes.id, id));
}

export async function deleteAccessCode(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(accessCodes).where(eq(accessCodes.id, id));
}

export async function updateEntranceCode(entranceCode: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Buscar el registro ENTRADA
  const [entrance] = await db
    .select()
    .from(accessCodes)
    .where(eq(accessCodes.roomNumber, "ENTRADA"));
  if (entrance) {
    // Actualizar si existe
    await db
      .update(accessCodes)
      .set({ roomCode: entranceCode })
      .where(eq(accessCodes.roomNumber, "ENTRADA"));
  } else {
    // Crear si no existe
    await db.insert(accessCodes).values({
      roomNumber: "ENTRADA",
      roomCode: entranceCode,
      roomType: "Código de Entrada al Hostel",
      floor: "N/A",
      floorLevel: "N/A",
    });
  }
}

// ==================== WEEKLY CASH ENVELOPES ====================

export async function getWeeklyCashEnvelopes(weekStart: string) {
  const db = await getDb();
  if (!db) return [];
  return await db
    .select()
    .from(weeklyCashEnvelopes)
    .where(eq(weeklyCashEnvelopes.weekStart, weekStart))
    .orderBy(asc(weeklyCashEnvelopes.dayOfWeek));
}

export async function upsertWeeklyCashEnvelope(data: InsertWeeklyCashEnvelope) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // Buscar si ya existe
  const [existing] = await db
    .select()
    .from(weeklyCashEnvelopes)
    .where(
      and(
        eq(weeklyCashEnvelopes.weekStart, data.weekStart),
        eq(weeklyCashEnvelopes.dayOfWeek, data.dayOfWeek)
      )
    );

  if (existing) {
    // Actualizar
    await db
      .update(weeklyCashEnvelopes)
      .set(data)
      .where(eq(weeklyCashEnvelopes.id, existing.id));
    return existing.id;
  } else {
    // Crear
    const [result] = await db
      .insert(weeklyCashEnvelopes)
      .values(data)
      .$returningId();
    return result.id;
  }
}

// ==================== WEEKLY AVAILABILITY SOURCES ====================

export async function getAllAvailabilitySources() {
  const db = await getDb();
  if (!db) return [];
  return await db
    .select()
    .from(weeklyAvailabilitySources)
    .where(eq(weeklyAvailabilitySources.isActive, true))
    .orderBy(asc(weeklyAvailabilitySources.displayOrder));
}

export async function createAvailabilitySource(
  data: InsertWeeklyAvailabilitySource
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const [source] = await db
    .insert(weeklyAvailabilitySources)
    .values(data)
    .$returningId();
  return source.id;
}

export async function updateAvailabilitySource(
  id: number,
  data: Partial<InsertWeeklyAvailabilitySource>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .update(weeklyAvailabilitySources)
    .set(data)
    .where(eq(weeklyAvailabilitySources.id, id));
}

export async function deleteAvailabilitySource(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Soft delete
  await db
    .update(weeklyAvailabilitySources)
    .set({ isActive: false })
    .where(eq(weeklyAvailabilitySources.id, id));
}

// ==================== WEEKLY AVAILABILITY RECORDS ====================

export async function getWeeklyAvailabilityRecords(weekStart: string) {
  const db = await getDb();
  if (!db) return [];
  return await db
    .select()
    .from(weeklyAvailabilityRecords)
    .where(eq(weeklyAvailabilityRecords.weekStart, weekStart));
}

export async function upsertWeeklyAvailabilityRecord(
  data: InsertWeeklyAvailabilityRecord
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // Buscar si ya existe
  const [existing] = await db
    .select()
    .from(weeklyAvailabilityRecords)
    .where(
      and(
        eq(weeklyAvailabilityRecords.weekStart, data.weekStart),
        eq(weeklyAvailabilityRecords.sourceId, data.sourceId)
      )
    );

  if (existing) {
    // Actualizar
    await db
      .update(weeklyAvailabilityRecords)
      .set({ amount: data.amount })
      .where(eq(weeklyAvailabilityRecords.id, existing.id));
    return existing.id;
  } else {
    // Crear
    const [result] = await db
      .insert(weeklyAvailabilityRecords)
      .values(data)
      .$returningId();
    return result.id;
  }
}

export async function getAllWeeklyAvailabilityRecords() {
  const db = await getDb();
  if (!db) return [];
  return await db
    .select()
    .from(weeklyAvailabilityRecords)
    .orderBy(desc(weeklyAvailabilityRecords.weekStart));
}

// ==================== APP SETTINGS ====================
export async function getSetting(key: string): Promise<AppSetting | undefined> {
  const db = await getDb();
  if (!db) return undefined;

  const result = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.settingKey, key))
    .limit(1);
  return result[0];
}

export async function upsertSetting(
  key: string,
  value: string,
  description?: string
): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const existing = await getSetting(key);

  if (existing) {
    await db
      .update(appSettings)
      .set({ settingValue: value, updatedAt: new Date() })
      .where(eq(appSettings.settingKey, key));
  } else {
    await db.insert(appSettings).values({
      settingKey: key,
      settingValue: value,
      description: description || null,
      isEncrypted: false,
    });
  }
}

const RESERVATION_AGENDA_LAYOUT_SETTING = "reservation_agenda_room_layout_v1";

/** Devuelve el orden físico permanente que utiliza la agenda de reservas. */
export async function getReservationAgendaRoomLayout() {
  const setting = await getSetting(RESERVATION_AGENDA_LAYOUT_SETTING);
  if (setting?.settingValue) return parseReservationAgendaLayout(setting.settingValue);
  const defaultLayout = JSON.stringify(DEFAULT_RESERVATION_AGENDA_LAYOUT);
  await upsertSetting(
    RESERVATION_AGENDA_LAYOUT_SETTING,
    defaultLayout,
    "Orden físico persistente de las habitaciones en la agenda Cloudbeds"
  );
  return DEFAULT_RESERVATION_AGENDA_LAYOUT;
}

export async function deleteSetting(key: string): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  await db.delete(appSettings).where(eq(appSettings.settingKey, key));
}

export async function getAllSettings(): Promise<AppSetting[]> {
  const db = await getDb();
  if (!db) return [];

  return await db.select().from(appSettings);
}

// ==================== HISTORICAL CASH DATA ====================
export async function getAllHistoricalCashData(): Promise<
  HistoricalCashData[]
> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(historicalCashData)
    .orderBy(historicalCashData.year, historicalCashData.month);
}

export async function getHistoricalCashDataByYear(
  year: number
): Promise<HistoricalCashData[]> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(historicalCashData)
    .where(eq(historicalCashData.year, year))
    .orderBy(historicalCashData.month);
}

export async function insertHistoricalCashData(
  data: InsertHistoricalCashData
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.insert(historicalCashData).values(data);
}

export async function getAggregatedHistoricalData(): Promise<{
  hostelByYear: { year: number; total: string }[];
  tiendaByYear: { year: number; total: string }[];
  hostelByMonth: { year: number; month: number; total: string }[];
  tiendaByMonth: { year: number; month: number; total: string }[];
}> {
  const db = await getDb();
  if (!db)
    return {
      hostelByYear: [],
      tiendaByYear: [],
      hostelByMonth: [],
      tiendaByMonth: [],
    };

  // Get historical data (2014-2025)
  const historicalData = await db
    .select()
    .from(historicalCashData)
    .orderBy(historicalCashData.year, historicalCashData.month);

  // Get current year data from cashClosings (2026+) and aggregate by month
  const currentYearClosings = await db
    .select({
      year: sql<number>`YEAR(${cashClosings.date})`,
      month: sql<number>`MONTH(${cashClosings.date})`,
      businessType: businesses.code,
      totalZ: sql<string>`SUM(${cashClosings.zReading})`,
    })
    .from(cashClosings)
    .innerJoin(businesses, eq(cashClosings.businessId, businesses.id))
    .where(sql`YEAR(${cashClosings.date}) >= 2026`)
    .groupBy(
      sql`YEAR(${cashClosings.date})`,
      sql`MONTH(${cashClosings.date})`,
      businesses.code
    );

  // Combine both data sources
  const allData = [
    ...historicalData,
    ...currentYearClosings.map(d => ({
      id: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      year: d.year,
      month: d.month,
      businessType: d.businessType as "hostel" | "tienda",
      totalZ: d.totalZ,
      totalCash: "0",
      totalCards: "0",
    })),
  ];

  // Aggregate by year for each business type
  const hostelByYear: { year: number; total: string }[] = [];
  const tiendaByYear: { year: number; total: string }[] = [];

  const yearTotals: { [key: string]: { hostel: number; tienda: number } } = {};

  allData.forEach(row => {
    const key = row.year.toString();
    if (!yearTotals[key]) {
      yearTotals[key] = { hostel: 0, tienda: 0 };
    }
    const z = parseFloat(row.totalZ);
    if (row.businessType === "hostel") {
      yearTotals[key].hostel += z;
    } else {
      yearTotals[key].tienda += z;
    }
  });

  Object.keys(yearTotals)
    .sort()
    .forEach(year => {
      hostelByYear.push({
        year: parseInt(year),
        total: yearTotals[year].hostel.toFixed(2),
      });
      tiendaByYear.push({
        year: parseInt(year),
        total: yearTotals[year].tienda.toFixed(2),
      });
    });

  // Get monthly data
  const hostelByMonth = allData
    .filter(d => d.businessType === "hostel")
    .map(d => ({
      year: d.year,
      month: d.month,
      total: d.totalZ,
    }));

  const tiendaByMonth = allData
    .filter(d => d.businessType === "tienda")
    .map(d => ({
      year: d.year,
      month: d.month,
      total: d.totalZ,
    }));

  return { hostelByYear, tiendaByYear, hostelByMonth, tiendaByMonth };
}

export async function getCurrentYearCashData(year: number): Promise<{
  hostel: {
    month: number;
    totalZ: string;
    totalCash: string;
    totalCards: string;
  }[];
  tienda: {
    month: number;
    totalZ: string;
    totalCash: string;
    totalCards: string;
  }[];
}> {
  const db = await getDb();
  if (!db) return { hostel: [], tienda: [] };

  // Get all cash closings for the year
  const startDate = `${year}-01-01`;
  const endDate = `${year}-12-31`;

  const closings = await db
    .select()
    .from(cashClosings)
    .where(
      and(
        gte(cashClosings.date, startDate),
        lte(cashClosings.date, endDate),
        eq(cashClosings.status, "closed")
      )
    );

  // Get business IDs
  const businessList = await db.select().from(businesses);
  const hostelBusiness = businessList.find(b => b.code === "hostel");
  const tiendaBusiness = businessList.find(b => b.code === "tienda");

  // Aggregate by month and business
  const monthlyData: {
    [key: string]: { totalZ: number; totalCash: number; totalCards: number };
  } = {};

  closings.forEach(closing => {
    const month = parseInt(closing.date.split("-")[1]);
    const businessType =
      closing.businessId === hostelBusiness?.id ? "hostel" : "tienda";
    const key = `${businessType}-${month}`;

    if (!monthlyData[key]) {
      monthlyData[key] = { totalZ: 0, totalCash: 0, totalCards: 0 };
    }

    monthlyData[key].totalZ += parseFloat(closing.zReading);
    monthlyData[key].totalCash += parseFloat(closing.totalCash);
    monthlyData[key].totalCards += parseFloat(closing.totalCards);
  });

  // Format results
  const hostel: {
    month: number;
    totalZ: string;
    totalCash: string;
    totalCards: string;
  }[] = [];
  const tienda: {
    month: number;
    totalZ: string;
    totalCash: string;
    totalCards: string;
  }[] = [];

  for (let month = 1; month <= 12; month++) {
    const hostelKey = `hostel-${month}`;
    const tiendaKey = `tienda-${month}`;

    if (monthlyData[hostelKey]) {
      hostel.push({
        month,
        totalZ: monthlyData[hostelKey].totalZ.toFixed(2),
        totalCash: monthlyData[hostelKey].totalCash.toFixed(2),
        totalCards: monthlyData[hostelKey].totalCards.toFixed(2),
      });
    }

    if (monthlyData[tiendaKey]) {
      tienda.push({
        month,
        totalZ: monthlyData[tiendaKey].totalZ.toFixed(2),
        totalCash: monthlyData[tiendaKey].totalCash.toFixed(2),
        totalCards: monthlyData[tiendaKey].totalCards.toFixed(2),
      });
    }
  }

  return { hostel, tienda };
}

export async function getCurrentYearDailyCashSales(year: number) {
  const db = await getDb();
  if (!db) return [];

  const closings = await db
    .select()
    .from(cashClosings)
    .where(
      and(
        gte(cashClosings.date, `${year}-01-01`),
        lte(cashClosings.date, `${year}-12-31`),
        eq(cashClosings.status, "closed")
      )
    );

  const businessList = await db.select().from(businesses);
  const hostelBusiness = businessList.find(
    business => business.code === "hostel"
  );
  const tiendaBusiness = businessList.find(
    business => business.code === "tienda"
  );

  return aggregateDailyCashSales(
    closings,
    hostelBusiness?.id,
    tiendaBusiness?.id
  ).map(row => ({
    ...row,
    hostelZ: row.hostelZ.toFixed(2),
    hostelCash: row.hostelCash.toFixed(2),
    hostelCards: row.hostelCards.toFixed(2),
    tiendaZ: row.tiendaZ.toFixed(2),
    tiendaCash: row.tiendaCash.toFixed(2),
    tiendaCards: row.tiendaCards.toFixed(2),
  }));
}

// ==================== ONLINE CHECK-IN LINKS ====================
export async function getOnlineCheckinLinks(): Promise<OnlineCheckinLink[]> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(onlineCheckinLinks)
    .orderBy(desc(onlineCheckinLinks.createdAt));
}

export async function createOnlineCheckinLink(data: InsertOnlineCheckinLink) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(onlineCheckinLinks).values(data);
  return result[0].insertId;
}

export async function getOnlineCheckinLinkByToken(
  token: string
): Promise<OnlineCheckinLink | null> {
  const db = await getDb();
  if (!db) return null;
  const [link] = await db
    .select()
    .from(onlineCheckinLinks)
    .where(eq(onlineCheckinLinks.token, token));
  return link || null;
}

export async function updateOnlineCheckinLink(
  id: number,
  data: Partial<InsertOnlineCheckinLink>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .update(onlineCheckinLinks)
    .set(data)
    .where(eq(onlineCheckinLinks.id, id));
}

// ==================== GLOBAL UTILITIES ====================
/**
 * Get available years from all tables in the database
 * Returns an array of years sorted from oldest to newest + next year
 * Used by all modules to populate year selectors dynamically
 */
export async function getAvailableYears(): Promise<number[]> {
  const db = await getDb();
  if (!db) return [];

  const { sql } = await import("drizzle-orm");

  try {
    // Use raw SQL to get distinct years from all tables
    const result: any = await db.execute(sql`
      SELECT DISTINCT year FROM (
        SELECT YEAR(date) as year FROM cash_closings WHERE date IS NOT NULL
        UNION
        SELECT YEAR(STR_TO_DATE(invoiceDate, '%d/%m/%Y')) as year FROM invoices WHERE invoiceDate IS NOT NULL
        UNION
        SELECT YEAR(fecha) as year FROM otros_gastos WHERE fecha IS NOT NULL
        UNION
        SELECT year FROM historical_cash_data WHERE year IS NOT NULL
      ) AS all_years
      WHERE year IS NOT NULL
      ORDER BY year ASC
    `);

    const resultArray = Array.isArray(result[0])
      ? result[0]
      : Array.isArray(result)
        ? result
        : [];
    const years = resultArray.map((row: any) => row.year);

    // If no years found, return current year
    if (years.length === 0) {
      return [new Date().getFullYear()];
    }

    // Always include current year if not already present
    const currentYear = new Date().getFullYear();
    if (!years.includes(currentYear)) {
      years.push(currentYear);
    }

    // Add next year if not already present
    const nextYear = currentYear + 1;
    if (!years.includes(nextYear)) {
      years.push(nextYear);
    }

    // Sort years again after adding current/next year
    years.sort((a, b) => a - b);

    return years;
  } catch (error) {
    console.error("[getAvailableYears] Error:", error);
    // Fallback: return current year
    return [new Date().getFullYear()];
  }
}

// ==================== INVENTORY PRODUCTS ====================
export async function getAllInventoryProducts() {
  const db = await getDb();
  if (!db) return [];
  const { inventoryProducts } = await import("../drizzle/schema");
  return db.select().from(inventoryProducts).orderBy(inventoryProducts.name);
}

export async function createInventoryProduct(data: {
  handle?: string;
  ref?: string;
  name: string;
  category?: string;
  cost: string;
  price: string;
  inStock: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { inventoryProducts } = await import("../drizzle/schema");
  const result = await db.insert(inventoryProducts).values(data);
  return result[0].insertId;
}

export async function updateInventoryProduct(
  id: number,
  data: Partial<{
    handle?: string;
    ref?: string;
    name?: string;
    category?: string;
    cost?: string;
    price?: string;
    inStock?: string;
  }>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { inventoryProducts } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await db
    .update(inventoryProducts)
    .set(data)
    .where(eq(inventoryProducts.id, id));
}

export async function deleteInventoryProduct(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { inventoryProducts } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await db.delete(inventoryProducts).where(eq(inventoryProducts.id, id));
}

export async function replaceAllInventoryProducts(
  products: Array<{
    handle?: string;
    ref?: string;
    name: string;
    category?: string;
    cost: string;
    price: string;
    inStock: string;
  }>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { inventoryProducts } = await import("../drizzle/schema");

  // Delete all existing products
  await db.delete(inventoryProducts);

  // Insert new products
  if (products.length > 0) {
    await db.insert(inventoryProducts).values(products);
  }
}

export async function syncLoyverseInventoryProducts(
  products: Array<{
    handle: string;
    legacyHandle: string;
    ref: string;
    name: string;
    category: string;
    cost: string;
    price: string;
    inStock: string;
  }>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { inventoryProducts } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const existing = await db.select().from(inventoryProducts);
  const byHandle = new Map(existing.map(product => [product.handle, product]));
  let created = 0;
  let updated = 0;
  for (const product of products) {
    const current =
      byHandle.get(product.handle) ?? byHandle.get(product.legacyHandle);
    if (current) {
      await db
        .update(inventoryProducts)
        .set({
          handle: product.handle,
          ref: product.ref,
          name: product.name,
          category: product.category,
          cost: product.cost,
          price: product.price,
          inStock: product.inStock,
        })
        .where(eq(inventoryProducts.id, current.id));
      updated += 1;
    } else {
      const { legacyHandle: _legacyHandle, ...values } = product;
      await db
        .insert(inventoryProducts)
        .values(values)
        .onDuplicateKeyUpdate({
          set: {
            ref: product.ref,
            name: product.name,
            category: product.category,
            cost: product.cost,
            price: product.price,
            inStock: product.inStock,
          },
        });
      created += 1;
    }
  }
  return { created, updated, total: products.length };
}

export async function getLoyverseOrderProductBindings() {
  const db = await getDb();
  if (!db) return [];
  const { loyverseOrderProductBindings } = await import("../drizzle/schema");
  return db.select().from(loyverseOrderProductBindings);
}

export async function setLoyverseOrderProductBinding(
  templateKey: string,
  loyverseProductHandle: string | null
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { loyverseOrderProductBindings } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const existing = await db
    .select()
    .from(loyverseOrderProductBindings)
    .where(eq(loyverseOrderProductBindings.templateKey, templateKey))
    .limit(1);
  if (existing[0]) {
    await db
      .update(loyverseOrderProductBindings)
      .set({ loyverseProductHandle })
      .where(eq(loyverseOrderProductBindings.id, existing[0].id));
  } else {
    await db
      .insert(loyverseOrderProductBindings)
      .values({ templateKey, loyverseProductHandle });
  }
}

// ==================== ORDERS MANAGEMENT (Pedidos Generales) ====================
export async function getAllOrdersWithItems() {
  const db = await getDb();
  if (!db) return [];
  const { orders, orderItems } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");

  const allOrders = await db.select().from(orders).orderBy(orders.createdAt);

  // Get items for each order
  const ordersWithItems = await Promise.all(
    allOrders.map(async order => {
      const items = await db
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id));
      return { ...order, items };
    })
  );

  return ordersWithItems;
}

export async function getOrderWithItemsById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const { orders, orderItems } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");

  const order = await db
    .select()
    .from(orders)
    .where(eq(orders.id, id))
    .limit(1);
  if (order.length === 0) return null;

  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, id));
  return { ...order[0], items };
}

export async function createOrderWithSupplier(data: {
  supplierName: string;
  estimatedDate?: string;
  notes?: string;
  userId: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { orders } = await import("../drizzle/schema");

  const result = await db.insert(orders).values({
    businessId: 1, // Default to hostel, can be changed later
    userId: data.userId,
    supplier: data.supplierName,
    orderDate: new Date().toISOString().split("T")[0],
    expectedDelivery: data.estimatedDate,
    notes: data.notes,
  });

  return result[0].insertId;
}

export async function updateOrderStatus(
  id: number,
  data: Partial<{
    supplierName?: string;
    estimatedDate?: string;
    isOrdered?: boolean;
    isReceived?: boolean;
    notes?: string;
  }>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { orders } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");

  const updateData: any = {};
  if (data.supplierName !== undefined) updateData.supplier = data.supplierName;
  if (data.estimatedDate !== undefined)
    updateData.expectedDelivery = data.estimatedDate;
  if (data.notes !== undefined) updateData.notes = data.notes;

  // Map isOrdered and isReceived to status
  if (data.isReceived === true) {
    updateData.status = "delivered";
    updateData.actualDelivery = new Date().toLocaleDateString("en-CA", {
      timeZone: "Europe/Madrid",
    });
  } else if (data.isOrdered === true) {
    updateData.status = "ordered";
    updateData.actualDelivery = null;
  } else if (data.isOrdered === false) {
    updateData.status = "pending";
    updateData.actualDelivery = null;
  }

  await db.update(orders).set(updateData).where(eq(orders.id, id));
}

export async function deleteOrderWithItems(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { orders, orderItems } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");

  // Delete items first
  await db.delete(orderItems).where(eq(orderItems.orderId, id));

  // Delete order
  await db.delete(orders).where(eq(orders.id, id));
}

export async function createOrderItemForProduct(data: {
  orderId: number;
  productName: string;
  quantity: string;
  unit?: string;
  unitsPerPackage?: string;
  loyverseProductHandle?: string;
  loyverseStockAtSelection?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { orderItems } = await import("../drizzle/schema");

  // Add unit to itemName if provided
  const itemName = data.unit
    ? `${data.productName} (${data.unit})`
    : data.productName;

  const result = await db.insert(orderItems).values({
    orderId: data.orderId,
    itemName,
    quantity: data.quantity,
    unitsPerPackage: data.unitsPerPackage ?? "1",
    loyverseProductHandle: data.loyverseProductHandle,
    loyverseStockAtSelection: data.loyverseStockAtSelection,
  });

  return result[0].insertId;
}

export async function updateOrderItemDetails(
  id: number,
  data: Partial<{
    productName?: string;
    quantity?: string;
    unit?: string;
    unitsPerPackage?: string;
  }>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { orderItems } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");

  const updateData: any = {};

  // If updating productName or unit, combine them
  if (data.productName !== undefined || data.unit !== undefined) {
    const currentItem = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.id, id))
      .limit(1);
    if (currentItem.length > 0) {
      const baseName =
        data.productName || currentItem[0].itemName.split(" (")[0];
      const unit =
        data.unit ||
        (currentItem[0].itemName.includes("(")
          ? currentItem[0].itemName.match(/\((.+)\)/)?.[1]
          : "");
      updateData.itemName = unit ? `${baseName} (${unit})` : baseName;
    }
  }

  if (data.quantity !== undefined) updateData.quantity = data.quantity;
  if (data.unitsPerPackage !== undefined) {
    updateData.unitsPerPackage = data.unitsPerPackage;
  }

  await db.update(orderItems).set(updateData).where(eq(orderItems.id, id));
}

export async function deleteOrderItemById(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { orderItems } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  await db.delete(orderItems).where(eq(orderItems.id, id));
}

// ==================== CHEF SANDWICH ORDERS ====================
export async function getAllChefOrders() {
  const db = await getDb();
  if (!db) return [];
  const { chefSandwichOrders } = await import("../drizzle/schema");
  return db
    .select()
    .from(chefSandwichOrders)
    .orderBy(chefSandwichOrders.createdAt);
}

export async function getLatestChefOrder() {
  const db = await getDb();
  if (!db) return null;
  const { chefSandwichOrders } = await import("../drizzle/schema");
  const { desc } = await import("drizzle-orm");
  const result = await db
    .select()
    .from(chefSandwichOrders)
    .orderBy(desc(chefSandwichOrders.createdAt))
    .limit(1);
  return result.length > 0 ? result[0] : null;
}

export async function createChefOrder(data: any) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { chefSandwichOrders } = await import("../drizzle/schema");

  const result = await db.insert(chefSandwichOrders).values(data);
  return result[0].insertId;
}

// ==================== GUESTS (Check-in) ====================
function isMissingGuestRelationshipColumn(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /relationship/i.test(message) && /unknown column|doesn't exist|no such column/i.test(message);
}

async function legacyGuestColumns() {
  const { getTableColumns } = await import("drizzle-orm");
  const { relationship: _relationship, ...columns } = getTableColumns(guests);
  return columns;
}

async function withGuestRelationshipFallback(
  query: (columns?: Record<string, unknown>) => Promise<any[]>
): Promise<any[]> {
  try {
    return await query();
  } catch (error) {
    if (!isMissingGuestRelationshipColumn(error)) throw error;
    const columns = await legacyGuestColumns();
    const rows = await query(columns);
    return rows.map(row => ({ ...row, relationship: null }));
  }
}

/**
 * Corrige los Check-ins ya guardados que conservaban el literal genérico
 * «Habitación» aunque el código de llave permite reconocer su habitación real.
 * No toca fichas sin código o con un número físico ya confirmado.
 */
export async function reconcileGuestRoomNumbersFromAccessCodes() {
  const db = await getDb();
  if (!db) return 0;
  const [storedGuests, configuredRooms] = await Promise.all([
    db
      .select({
        id: guests.id,
        roomNumber: guests.roomNumber,
        roomCode: guests.roomCode,
        roomType: guests.roomType,
      })
      .from(guests),
    db.select().from(accessCodes),
  ]);
  const repairs = storedGuests
    .filter(
      guest =>
        !hasPhysicalRoomNumber(guest.roomNumber) && Boolean(guest.roomCode?.trim())
    )
    .map(guest => ({ guest, assignment: resolveGuestRoomAssignment(guest, configuredRooms) }))
    .filter(({ assignment }) => Boolean(assignment.roomNumber))
    .map(({ guest, assignment }) =>
      db
        .update(guests)
        .set({
          roomNumber: assignment.roomNumber,
          roomType: assignment.roomType,
        })
        .where(eq(guests.id, guest.id))
    );
  await Promise.all(repairs);
  return repairs.length;
}

export async function getAllGuests() {
  const db = await getDb();
  if (!db) return [];
  await reconcileGuestRoomNumbersFromAccessCodes();
  const { and, or, eq, ne } = await import("drizzle-orm");

  // Excluir check-ins anticipados no completados (status pending)
  // Solo mostrar: completed, online, cancelled, o anticipados que ya están completed
  return withGuestRelationshipFallback(columns => {
    const selection = columns ? (db.select(columns as any) as any) : (db.select() as any);
    return selection
      .from(guests)
      .where(
        or(
          ne(guests.checkinType, "anticipado"),
          and(
            eq(guests.checkinType, "anticipado"),
            eq(guests.status, "completed")
          )
        )
      )
      .orderBy(guests.createdAt);
  });
}

export async function getGuestById(id: number) {
  const db = await getDb();
  if (!db) return null;
  await reconcileGuestRoomNumbersFromAccessCodes();
  const { eq } = await import("drizzle-orm");
  const result = await withGuestRelationshipFallback(columns => {
    const selection = columns ? (db.select(columns as any) as any) : (db.select() as any);
    return selection.from(guests).where(eq(guests.id, id)).limit(1);
  });
  return result.length > 0 ? result[0] : null;
}

/** Devuelve los viajeros de la misma ficha, dejando al principal en primer lugar. */
export async function getGuestsByGroupId(groupId: string | null | undefined) {
  if (!groupId?.trim()) return [];
  const db = await getDb();
  if (!db) return [];
  const result = await withGuestRelationshipFallback(columns => {
    const selection = columns ? (db.select(columns as any) as any) : (db.select() as any);
    return selection
      .from(guests)
      .where(eq(guests.groupId, groupId.trim()))
      .orderBy(desc(guests.isMainGuest), asc(guests.id));
  });
  return result;
}

export async function getGuestByToken(token: string) {
  const db = await getDb();
  if (!db) return null;
  const { eq } = await import("drizzle-orm");
  const result = await withGuestRelationshipFallback(columns => {
    const selection = columns ? (db.select(columns as any) as any) : (db.select() as any);
    return selection.from(guests).where(eq(guests.token, token)).limit(1);
  });
  return result.length > 0 ? result[0] : null;
}

export async function searchGuests(filters: {
  search?: string;
  startDate?: string;
  endDate?: string;
  status?: string;
}) {
  const db = await getDb();
  if (!db) return [];
  await reconcileGuestRoomNumbersFromAccessCodes();
  const { and, or, like, gte, lte, eq } = await import("drizzle-orm");

  const conditions: any[] = [];

  if (filters.search) {
    conditions.push(
      or(
        like(guests.firstName, `%${filters.search}%`),
        like(guests.lastName, `%${filters.search}%`),
        like(guests.documentNumber, `%${filters.search}%`),
        like(guests.reservationNumber, `%${filters.search}%`),
        like(guests.email, `%${filters.search}%`)
      )
    );
  }

  if (filters.startDate) {
    conditions.push(gte(guests.checkInDate, filters.startDate));
  }

  if (filters.endDate) {
    conditions.push(lte(guests.checkInDate, filters.endDate));
  }

  if (filters.status) {
    conditions.push(eq(guests.status, filters.status as any));
  }

  if (conditions.length === 0) {
    return withGuestRelationshipFallback(columns => {
      const selection = columns ? (db.select(columns as any) as any) : (db.select() as any);
      return selection.from(guests).orderBy(desc(guests.checkInDate), desc(guests.createdAt));
    });
  }

  return withGuestRelationshipFallback(columns => {
    const selection = columns ? (db.select(columns as any) as any) : (db.select() as any);
    return selection
      .from(guests)
      .where(and(...conditions))
      .orderBy(desc(guests.checkInDate), desc(guests.createdAt));
  });
}

export async function createGuest(data: InsertGuest) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const result = await db.insert(guests).values(data);
  return result[0].insertId;
}

export async function updateGuest(id: number, data: Partial<InsertGuest>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { eq } = await import("drizzle-orm");

  await db.update(guests).set(data).where(eq(guests.id, id));
}

export async function deleteGuest(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { eq } = await import("drizzle-orm");

  await db.delete(guests).where(eq(guests.id, id));
}

export async function deleteGuests(ids: number[]) {
  const uniqueIds = Array.from(new Set(ids));
  if (uniqueIds.length === 0) return 0;
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { inArray } = await import("drizzle-orm");

  await db.delete(guests).where(inArray(guests.id, uniqueIds));
  return uniqueIds.length;
}

// ==================== HOSTEL SETTINGS (Check-in) ====================
export async function getHostelSettings() {
  const db = await getDb();
  if (!db) return null;

  let result: HostelSettingCheckin[];
  try {
    result = await db.select().from(hostelSettingsCheckin).limit(1);
  } catch (error) {
    if (!isMissingHostelSettingsColumn(error)) throw error;
    const rawResult = await db.execute(sql`SELECT * FROM hostel_settings_checkin LIMIT 1`);
    result = resultRows(rawResult) as HostelSettingCheckin[];
  }
  return result.length > 0 ? result[0] : null;
}

export async function upsertHostelSettings(
  data: Partial<InsertHostelSettingCheckin>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const existing = await getHostelSettings();

  if (existing) {
    const { eq } = await import("drizzle-orm");
    try {
      await db
        .update(hostelSettingsCheckin)
        .set(data)
        .where(eq(hostelSettingsCheckin.id, existing.id));
    } catch (error) {
      if (!isMissingHostelSettingsColumn(error)) throw error;
      const compatibleData = await supportedHostelSettingsData(db, data);
      if (Object.keys(compatibleData).length > 0) {
        await db
          .update(hostelSettingsCheckin)
          .set(compatibleData)
          .where(eq(hostelSettingsCheckin.id, existing.id));
      }
    }
    return existing.id;
  } else {
    let result;
    try {
      result = await db
        .insert(hostelSettingsCheckin)
        .values(data as InsertHostelSettingCheckin);
    } catch (error) {
      if (!isMissingHostelSettingsColumn(error)) throw error;
      result = await db
        .insert(hostelSettingsCheckin)
        .values((await supportedHostelSettingsData(db, data)) as InsertHostelSettingCheckin);
    }
    return result[0].insertId;
  }
}

// ==================== EXTERNAL IMPORTS (aislado de la operación diaria) ====================
export async function getExternalImportRuns(): Promise<ExternalImportRun[]> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(externalImportRuns)
    .orderBy(desc(externalImportRuns.createdAt));
}

export async function getExternalDailyCashRecords(
  limit = 200
): Promise<ExternalDailyCashRecord[]> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(externalDailyCashRecords)
    .orderBy(
      desc(externalDailyCashRecords.businessDate),
      desc(externalDailyCashRecords.id)
    )
    .limit(limit);
}

export async function getExternalDailyCashRecordsByDateRange(
  dateFrom: string,
  dateTo: string
): Promise<ExternalDailyCashRecord[]> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(externalDailyCashRecords)
    .where(
      and(
        gte(externalDailyCashRecords.businessDate, dateFrom),
        lte(externalDailyCashRecords.businessDate, dateTo)
      )
    )
    .orderBy(desc(externalDailyCashRecords.businessDate));
}

export async function createExternalImportRun(data: InsertExternalImportRun) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(externalImportRuns).values(data);
  return result[0].insertId;
}

export async function updateExternalImportRun(
  id: number,
  data: Partial<InsertExternalImportRun>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .update(externalImportRuns)
    .set(data)
    .where(eq(externalImportRuns.id, id));
}

export async function failStaleExternalImportRuns() {
  const db = await getDb();
  if (!db) return;
  const staleBefore = new Date(Date.now() - 15 * 60 * 1000);
  await db
    .update(externalImportRuns)
    .set({
      status: "failed",
      errorMessage:
        "La ejecución no terminó antes de que se reiniciara el servidor",
      finishedAt: new Date(),
    })
    .where(
      and(
        eq(externalImportRuns.status, "running"),
        lt(externalImportRuns.startedAt, staleBefore)
      )
    );
}

export async function createExternalDailyCashRecords(
  records: InsertExternalDailyCashRecord[]
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  if (!records.length) return;
  await db.insert(externalDailyCashRecords).values(records);
}

export async function replaceLoyverseDailyCashRecords(
  dateFrom: string,
  dateTo: string,
  records: InsertExternalDailyCashRecord[]
) {
  return replaceExternalDailyCashRecords("loyverse", dateFrom, dateTo, records);
}

export async function replaceExternalDailyCashRecords(
  provider: "loyverse" | "cloudbeds",
  dateFrom: string,
  dateTo: string,
  records: InsertExternalDailyCashRecord[]
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .delete(externalDailyCashRecords)
    .where(
      and(
        eq(externalDailyCashRecords.provider, provider),
        gte(externalDailyCashRecords.businessDate, dateFrom),
        lte(externalDailyCashRecords.businessDate, dateTo)
      )
    );
  if (records.length) await db.insert(externalDailyCashRecords).values(records);
}

export async function getExternalUpcomingReservations(
  dateFrom: string,
  dateTo: string
): Promise<ExternalUpcomingReservation[]> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(externalUpcomingReservations)
    .where(
      and(
        lte(externalUpcomingReservations.checkInDate, dateTo),
        or(
          gte(externalUpcomingReservations.checkOutDate, dateFrom),
          isNull(externalUpcomingReservations.checkOutDate)
        )
      )
    )
    .orderBy(
      externalUpcomingReservations.checkInDate,
      externalUpcomingReservations.guestName
    );
}

export async function getExternalUpcomingReservationById(
  id: number
): Promise<ExternalUpcomingReservation | null> {
  const db = await getDb();
  if (!db) return null;
  const [reservation] = await db
    .select()
    .from(externalUpcomingReservations)
    .where(eq(externalUpcomingReservations.id, id))
    .limit(1);
  return reservation || null;
}

export async function updateExternalUpcomingReservationsBySourceReservationId(
  sourceReservationId: string,
  changes: { reservationStatus?: string | null; amountPending?: string }
) {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible");
  const releasesAssignedRoom = reservationReleasesAssignedRoom(
    changes.reservationStatus
  );
  await db
    .update(externalUpcomingReservations)
    .set({
      ...changes,
      ...(releasesAssignedRoom ? { roomNumber: null } : {}),
      importedAt: new Date(),
    })
    .where(
      and(
        eq(externalUpcomingReservations.provider, "cloudbeds"),
        eq(
          externalUpcomingReservations.sourceReservationId,
          sourceReservationId.trim()
        )
      )
    );
}

export async function getExternalUpcomingReservationBySourceId(
  sourceReservationId: string
): Promise<ExternalUpcomingReservation | null> {
  const db = await getDb();
  if (!db) return null;
  const [reservation] = await db
    .select()
    .from(externalUpcomingReservations)
    .where(
      and(
        eq(externalUpcomingReservations.provider, "cloudbeds"),
        eq(externalUpcomingReservations.sourceReservationId, sourceReservationId.trim())
      )
    )
    .orderBy(desc(externalUpcomingReservations.importedAt))
    .limit(1);
  return reservation || null;
}

export async function updateExternalUpcomingReservationCloudbeds(
  id: number,
  changes: { reservationStatus?: string | null; amountPending?: string }
) {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible");
  if (reservationReleasesAssignedRoom(changes.reservationStatus)) {
    const [reservation] = await db
      .select({ sourceReservationId: externalUpcomingReservations.sourceReservationId })
      .from(externalUpcomingReservations)
      .where(eq(externalUpcomingReservations.id, id))
      .limit(1);
    if (reservation) {
      await updateExternalUpcomingReservationsBySourceReservationId(
        reservation.sourceReservationId,
        changes
      );
      return;
    }
  }
  await db
    .update(externalUpcomingReservations)
    .set({
      ...changes,
      importedAt: new Date(),
    })
    .where(eq(externalUpcomingReservations.id, id));
}

export async function upsertExternalUpcomingReservations(
  records: InsertExternalUpcomingReservation[]
) {
  const db = await getDb();
  if (!db) return;
  for (const record of records) {
    if (reservationReleasesAssignedRoom(record.reservationStatus)) {
      // Cloudbeds puede conservar la asignación histórica en una cancelación.
      // Se consolida sin habitación para que no bloquee la agenda local.
      const existingRecords = await db
        .select({ id: externalUpcomingReservations.id })
        .from(externalUpcomingReservations)
        .where(
          eq(
            externalUpcomingReservations.sourceReservationId,
            record.sourceReservationId
          )
        );
      const [existing, ...duplicates] = existingRecords;
      const cancelledRecord = { ...record, roomNumber: null };
      if (existing) {
        await db
          .update(externalUpcomingReservations)
          .set({ ...cancelledRecord, importedAt: new Date() })
          .where(eq(externalUpcomingReservations.id, existing.id));
        for (const duplicate of duplicates) {
          await db
            .delete(externalUpcomingReservations)
            .where(eq(externalUpcomingReservations.id, duplicate.id));
        }
      } else {
        await db.insert(externalUpcomingReservations).values(cancelledRecord);
      }
      continue;
    }
    const assignmentCondition = record.roomNumber?.trim()
      ? eq(externalUpcomingReservations.roomNumber, record.roomNumber.trim())
      : isNull(externalUpcomingReservations.roomNumber);
    const existingRecords = await db
      .select({
        id: externalUpcomingReservations.id,
        checkInDate: externalUpcomingReservations.checkInDate,
        checkOutDate: externalUpcomingReservations.checkOutDate,
        roomType: externalUpcomingReservations.roomType,
        roomNumber: externalUpcomingReservations.roomNumber,
        reservationStatus: externalUpcomingReservations.reservationStatus,
        guestCount: externalUpcomingReservations.guestCount,
        reservationNotes: externalUpcomingReservations.reservationNotes,
        bookingSource: externalUpcomingReservations.bookingSource,
      })
      .from(externalUpcomingReservations)
      .where(
        and(
          eq(
            externalUpcomingReservations.sourceReservationId,
            record.sourceReservationId
          ),
          assignmentCondition
        )
      );
    const [existing, ...duplicates] = existingRecords;
    if (existing) {
      const stayDates = preserveImportedStayDates(existing, {
        checkInDate: record.checkInDate,
        checkOutDate: record.checkOutDate ?? null,
      });
      await db
        .update(externalUpcomingReservations)
        .set({
          importRunId: record.importRunId,
          reservationCode: record.reservationCode,
          guestName: record.guestName,
          guestEmail: record.guestEmail,
          guestPhone: record.guestPhone,
          checkInDate: stayDates.checkInDate,
          checkOutDate: stayDates.checkOutDate,
          roomType: record.roomType ?? existing.roomType,
          roomNumber: record.roomNumber ?? existing.roomNumber,
          reservationStatus: record.reservationStatus ?? existing.reservationStatus,
          guestCount: record.guestCount ?? existing.guestCount,
          reservationNotes: record.reservationNotes ?? existing.reservationNotes,
          bookingSource: record.bookingSource ?? existing.bookingSource,
          amountPending: record.amountPending,
          rawData: record.rawData,
          importedAt: new Date(),
        })
        .where(eq(externalUpcomingReservations.id, existing.id));
      // Una versión previa pudo guardar varios tramos de la misma reserva en
      // una misma habitación. La importación estable vuelve a usar una sola
      // estancia oficial y elimina únicamente esas copias exactas.
      for (const duplicate of duplicates) {
        await db
          .delete(externalUpcomingReservations)
          .where(eq(externalUpcomingReservations.id, duplicate.id));
      }
    } else {
      await db.insert(externalUpcomingReservations).values(record);
    }
  }
}

/**
 * Cuando una agenda se importa por bloques, no se pueden retirar reservas tras
 * el primer bloque: una estancia que empieza más adelante todavía no ha sido
 * consultada. Esta reconciliación se ejecuta una sola vez al recibir todos los
 * bloques de la misma ventana y elimina únicamente datos ya confirmados como
 * ausentes en Cloudbeds.
 */
export async function reconcileCloudbedsUpcomingImportRuns(
  dateFrom: string,
  dateTo: string,
  importRunIds: number[]
) {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible");
  const ids = Array.from(new Set(importRunIds.filter(id => Number.isInteger(id) && id > 0)));
  if (!ids.length) return { recordsRemoved: 0, roomAssignmentsRemoved: 0 };
  const importedCondition = or(
    ...ids.map(importRunId => eq(externalUpcomingReservations.importRunId, importRunId))
  );
  const records = await db
    .select({
      sourceReservationId: externalUpcomingReservations.sourceReservationId,
      roomNumber: externalUpcomingReservations.roomNumber,
    })
    .from(externalUpcomingReservations)
    .where(
      and(
        eq(externalUpcomingReservations.provider, "cloudbeds"),
        importedCondition,
        lte(externalUpcomingReservations.checkInDate, dateTo),
        or(
          gte(externalUpcomingReservations.checkOutDate, dateFrom),
          isNull(externalUpcomingReservations.checkOutDate)
        )
      )
    );
  const roomAssignmentsRemoved = await reconcileCloudbedsUpcomingRoomAssignments(
    dateFrom,
    dateTo,
    records
  );
  const recordsRemoved = await removeMissingCloudbedsUpcomingReservations(
    dateFrom,
    dateTo,
    records.map(record => record.sourceReservationId)
  );
  return { recordsRemoved, roomAssignmentsRemoved };
}

function normalizedImportedRoom(value: string | null | undefined) {
  return (value || "")
    .toLocaleLowerCase("es-ES")
    .replace(/^\s*habitaci[oó]n\s*/i, "")
    .replace(/\s+/g, " ")
    .trim() || "unassigned";
}

/**
 * El importador guarda una fila por habitación real. Tras corregir una
 * importación anterior, elimina las habitaciones sobrantes de la misma
 * reserva dentro del intervalo sincronizado; conserva las asignaciones que
 * Cloudbeds acaba de confirmar en este mismo ciclo.
 */
export async function reconcileCloudbedsUpcomingRoomAssignments(
  dateFrom: string,
  dateTo: string,
  records: Array<Pick<InsertExternalUpcomingReservation, "sourceReservationId" | "roomNumber">>
) {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible");
  const expectedRoomsByReservation = new Map<string, Set<string>>();
  for (const record of records) {
    const sourceReservationId = record.sourceReservationId.trim();
    if (!sourceReservationId) continue;
    const expected = expectedRoomsByReservation.get(sourceReservationId) || new Set<string>();
    expected.add(normalizedImportedRoom(record.roomNumber));
    expectedRoomsByReservation.set(sourceReservationId, expected);
  }

  let removed = 0;
  for (const [sourceReservationId, expectedRooms] of Array.from(
    expectedRoomsByReservation.entries()
  )) {
    const existing = await db
      .select({
        id: externalUpcomingReservations.id,
        roomNumber: externalUpcomingReservations.roomNumber,
      })
      .from(externalUpcomingReservations)
      .where(
        and(
          eq(externalUpcomingReservations.provider, "cloudbeds"),
          eq(externalUpcomingReservations.sourceReservationId, sourceReservationId),
          lte(externalUpcomingReservations.checkInDate, dateTo),
          or(
            gte(externalUpcomingReservations.checkOutDate, dateFrom),
            isNull(externalUpcomingReservations.checkOutDate)
          )
        )
      );
    const stale = existing.filter(
      reservation => !expectedRooms.has(normalizedImportedRoom(reservation.roomNumber))
    );
    for (const reservation of stale) {
      await db
        .delete(externalUpcomingReservations)
        .where(eq(externalUpcomingReservations.id, reservation.id));
      removed += 1;
    }
  }
  return removed;
}

/** Elimina de la agenda local reservas del rango que ya no están en Cloudbeds. */
export async function removeMissingCloudbedsUpcomingReservations(
  dateFrom: string,
  dateTo: string,
  activeReservationIds: string[]
) {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible");
  const activeIds = Array.from(new Set(activeReservationIds.map(id => id.trim()).filter(Boolean)));
  const dateScope = and(
    eq(externalUpcomingReservations.provider, "cloudbeds"),
    lte(externalUpcomingReservations.checkInDate, dateTo),
    or(
      gte(externalUpcomingReservations.checkOutDate, dateFrom),
      isNull(externalUpcomingReservations.checkOutDate)
    )
  );
  const condition = activeIds.length
    ? and(dateScope, notInArray(externalUpcomingReservations.sourceReservationId, activeIds))
    : dateScope;
  const result = await db.delete(externalUpcomingReservations).where(condition);
  return Number((result as { affectedRows?: number })?.affectedRows || 0);
}

export async function setExternalUpcomingReservationReviewed(
  id: number,
  isReviewed: boolean
) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(externalUpcomingReservations)
    .set({ isReviewed })
    .where(eq(externalUpcomingReservations.id, id));
}

export async function getExternalReservationCommunications(): Promise<
  ExternalReservationCommunication[]
> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(externalReservationCommunications)
    .orderBy(desc(externalReservationCommunications.createdAt));
}

export async function getExternalReservationCommunicationsByReservationId(
  externalReservationId: number
): Promise<ExternalReservationCommunication[]> {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(externalReservationCommunications)
    .where(eq(externalReservationCommunications.externalReservationId, externalReservationId))
    .orderBy(desc(externalReservationCommunications.createdAt));
}

export async function createExternalReservationCommunication(
  data: InsertExternalReservationCommunication
) {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible");
  const result = await db
    .insert(externalReservationCommunications)
    .values(data);
  return Number(result[0].insertId);
}
