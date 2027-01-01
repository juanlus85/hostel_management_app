import {
  int,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  varchar,
  decimal,
  boolean,
  primaryKey,
  index,
} from "drizzle-orm/mysql-core";

// ==================== USERS ====================
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  username: varchar("username", { length: 100 }), // Username for login
  passwordHash: varchar("passwordHash", { length: 255 }), // Hashed password
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin", "housekeeping", "tablet"])
    .default("user")
    .notNull(),
  pin: varchar("pin", { length: 6 }), // PIN for quick clock-in/out
  color: varchar("color", { length: 7 }).default("#3b82f6"), // Color for calendar display
  displayOrder: int("displayOrder").default(0).notNull(), // Order of rows in shift calendars
  isActive: boolean("isActive").default(true).notNull(),
  // Schedule template: JSON with default shifts per day of week
  // Format: {"monday": {"start": "10:00", "end": "18:00"}, "tuesday": null, ...}
  scheduleTemplate: text("scheduleTemplate"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// ==================== BUSINESSES ====================
export const businesses = mysqlTable("businesses", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 100 }).notNull(),
  code: varchar("code", { length: 20 }).notNull().unique(), // 'hostel' or 'tienda'
  description: text("description"),
  isActive: boolean("isActive").default(true).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Business = typeof businesses.$inferSelect;
export type InsertBusiness = typeof businesses.$inferInsert;

// ==================== SHIFTS (Turnos) ====================
export const shifts = mysqlTable("shifts", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  scheduledDate: varchar("scheduledDate", { length: 10 }).notNull(), // YYYY-MM-DD format
  scheduledStart: varchar("scheduledStart", { length: 5 }).notNull(), // HH:MM format
  scheduledEnd: varchar("scheduledEnd", { length: 5 }).notNull(), // HH:MM format
  actualStart: timestamp("actualStart"),
  actualEnd: timestamp("actualEnd"),
  hoursWorked: decimal("hoursWorked", { precision: 5, scale: 2 }),
  notes: text("notes"),
  status: mysqlEnum("status", [
    "scheduled",
    "in_progress",
    "completed",
    "cancelled",
  ])
    .default("scheduled")
    .notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Shift = typeof shifts.$inferSelect;
export type InsertShift = typeof shifts.$inferInsert;

// ==================== CASH REGISTERS (Cajas) ====================
export const cashRegisters = mysqlTable("cash_registers", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId").notNull(),
  userId: int("userId").notNull(),
  shiftId: int("shiftId"),
  date: varchar("date", { length: 10 }).notNull(), // YYYY-MM-DD format
  openingAmount: decimal("openingAmount", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  closingAmount: decimal("closingAmount", { precision: 10, scale: 2 }),
  expectedAmount: decimal("expectedAmount", { precision: 10, scale: 2 }),
  difference: decimal("difference", { precision: 10, scale: 2 }),
  cashWithdrawn: decimal("cashWithdrawn", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  cardWithdrawn: decimal("cardWithdrawn", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  notes: text("notes"),
  status: mysqlEnum("status", ["open", "closed"]).default("open").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type CashRegister = typeof cashRegisters.$inferSelect;
export type InsertCashRegister = typeof cashRegisters.$inferInsert;

// ==================== TRANSACTIONS (Movimientos) ====================
export const transactions = mysqlTable("transactions", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId").notNull(),
  cashRegisterId: int("cashRegisterId"),
  userId: int("userId").notNull(),
  type: mysqlEnum("type", ["income", "expense"]).notNull(),
  category: varchar("category", { length: 100 }),
  concept: varchar("concept", { length: 255 }).notNull(),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  paymentMethod: mysqlEnum("paymentMethod", [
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
    .default("cash")
    .notNull(),
  date: varchar("date", { length: 10 }).notNull(), // YYYY-MM-DD format
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Transaction = typeof transactions.$inferSelect;
export type InsertTransaction = typeof transactions.$inferInsert;

// ==================== INVOICES (Facturas) ====================
export const invoices = mysqlTable("invoices", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId").notNull(),
  userId: int("userId").notNull(),
  transactionId: int("transactionId"),
  supplier: varchar("supplier", { length: 255 }),
  invoiceNumber: varchar("invoiceNumber", { length: 100 }),
  invoiceDate: varchar("invoiceDate", { length: 10 }),
  baseAmount: decimal("baseAmount", { precision: 10, scale: 2 }),
  vatRate: decimal("vatRate", { precision: 5, scale: 2 }),
  vatAmount: decimal("vatAmount", { precision: 10, scale: 2 }),
  totalAmount: decimal("totalAmount", { precision: 10, scale: 2 }),
  paymentMethod: mysqlEnum("paymentMethodInvoice", [
    "cuenta_bancaria",
    "tarjeta",
    "ana",
    "juanlu",
    "caja_hostel",
    "caja_tienda",
    "caja_fuerte",
    "caja_fuerte_cambio",
    "otros",
  ]).default("cuenta_bancaria"),
  imageUrl: text("imageUrl"),
  imageKey: varchar("imageKey", { length: 255 }),
  ocrData: text("ocrData"), // JSON string with OCR extracted data
  ocrStatus: mysqlEnum("ocrStatus", [
    "pending",
    "processing",
    "completed",
    "failed",
  ])
    .default("pending")
    .notNull(),
  isVerified: boolean("isVerified").default(false).notNull(),
  isScanned: boolean("isScanned").default(false).notNull(), // Escaneado/Contabilizado
  hasVAT: boolean("hasVAT").default(true).notNull(), // Factura con IVA / A contabilizar
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  updatedBy: int("updatedBy"),
});

export type Invoice = typeof invoices.$inferSelect;
export type InsertInvoice = typeof invoices.$inferInsert;

// ==================== ISSUED INVOICES (Facturas Emitidas) ====================
export const issuedInvoices = mysqlTable("issued_invoices", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  issuerBusiness: mysqlEnum("issuerBusiness", [
    "The Spot Central Hostel",
    "Sweet & Salty",
    "Organizus",
  ]).notNull(),
  recipient: varchar("recipient", { length: 255 }),
  invoiceNumber: varchar("invoiceNumber", { length: 100 }),
  invoiceDate: varchar("invoiceDate", { length: 10 }).notNull(),
  totalAmount: decimal("totalAmount", { precision: 10, scale: 2 }),
  imageUrl: text("imageUrl"),
  imageKey: varchar("imageKey", { length: 255 }),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type IssuedInvoice = typeof issuedInvoices.$inferSelect;
export type InsertIssuedInvoice = typeof issuedInvoices.$inferInsert;

// ==================== INVENTORY ITEMS (Productos) ====================
export const inventoryItems = mysqlTable("inventory_items", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  category: varchar("category", { length: 100 }),
  supplier: varchar("supplier", { length: 255 }),
  currentStock: decimal("currentStock", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  minimumStock: decimal("minimumStock", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  unit: varchar("unit", { length: 50 }).default("unidad").notNull(),
  costPrice: decimal("costPrice", { precision: 10, scale: 2 }),
  isActive: boolean("isActive").default(true).notNull(),
  notes: text("notes"),
  createdBy: int("createdBy"),
  updatedBy: int("updatedBy"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type InventoryItem = typeof inventoryItems.$inferSelect;
export type InsertInventoryItem = typeof inventoryItems.$inferInsert;

// ==================== ORDERS (Pedidos) ====================
export const orders = mysqlTable("orders", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId").notNull(),
  userId: int("userId").notNull(),
  supplier: varchar("supplier", { length: 255 }),
  orderDate: varchar("orderDate", { length: 10 }).notNull(),
  expectedDelivery: varchar("expectedDelivery", { length: 10 }),
  actualDelivery: varchar("actualDelivery", { length: 10 }),
  status: mysqlEnum("status", ["pending", "ordered", "delivered", "cancelled"])
    .default("pending")
    .notNull(),
  totalAmount: decimal("totalAmount", { precision: 10, scale: 2 }),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Order = typeof orders.$inferSelect;
export type InsertOrder = typeof orders.$inferInsert;

// ==================== ORDER ITEMS (Items de Pedido) ====================
export const orderItems = mysqlTable("order_items", {
  id: int("id").autoincrement().primaryKey(),
  orderId: int("orderId").notNull(),
  inventoryItemId: int("inventoryItemId"),
  itemName: varchar("itemName", { length: 255 }).notNull(),
  quantity: decimal("quantity", { precision: 10, scale: 2 }).notNull(),
  unitsPerPackage: decimal("unitsPerPackage", { precision: 10, scale: 2 })
    .default("1.00")
    .notNull(),
  unitPrice: decimal("unitPrice", { precision: 10, scale: 2 }),
  totalPrice: decimal("totalPrice", { precision: 10, scale: 2 }),
  loyverseProductHandle: varchar("loyverseProductHandle", { length: 160 }),
  loyverseStockAtSelection: decimal("loyverseStockAtSelection", {
    precision: 12,
    scale: 3,
  }),
  received: boolean("received").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type OrderItem = typeof orderItems.$inferSelect;
export type InsertOrderItem = typeof orderItems.$inferInsert;

// ==================== VÍNCULOS DE PLANTILLAS DE PEDIDO CON LOYVERSE ====================
export const loyverseOrderProductBindings = mysqlTable(
  "loyverse_order_product_bindings",
  {
    id: int("id").autoincrement().primaryKey(),
    templateKey: varchar("templateKey", { length: 160 }).notNull().unique(),
    loyverseProductHandle: varchar("loyverseProductHandle", { length: 160 }),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  }
);

export type LoyverseOrderProductBinding =
  typeof loyverseOrderProductBindings.$inferSelect;

// ==================== INCIDENTS (Incidencias) ====================
export const incidents = mysqlTable("incidents", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId").notNull(),
  userId: int("userId").notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  priority: mysqlEnum("priority", ["low", "medium", "high", "urgent"])
    .default("medium")
    .notNull(),
  status: mysqlEnum("status", ["open", "in_progress", "resolved", "closed"])
    .default("open")
    .notNull(),
  resolvedAt: timestamp("resolvedAt"),
  resolvedBy: int("resolvedBy"),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  updatedBy: int("updatedBy"),
});

export type Incident = typeof incidents.$inferSelect;
export type InsertIncident = typeof incidents.$inferInsert;

// ==================== TASKS (Tareas) ====================
export const tasks = mysqlTable("tasks", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId"),
  createdBy: int("createdBy").notNull(),
  assignedTo: int("assignedTo"),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  priority: mysqlEnum("priority", ["low", "medium", "high", "urgent"])
    .default("medium")
    .notNull(),
  status: mysqlEnum("status", [
    "pending",
    "in_progress",
    "completed",
    "cancelled",
  ])
    .default("pending")
    .notNull(),
  dueDate: varchar("dueDate", { length: 10 }),
  completedAt: timestamp("completedAt"),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  updatedBy: int("updatedBy"),
});

export type Task = typeof tasks.$inferSelect;
export type InsertTask = typeof tasks.$inferInsert;

// ==================== STOCK MOVEMENTS (Movimientos de Stock) ====================
export const stockMovements = mysqlTable("stock_movements", {
  id: int("id").autoincrement().primaryKey(),
  inventoryItemId: int("inventoryItemId").notNull(),
  userId: int("userId").notNull(),
  type: mysqlEnum("type", ["in", "out", "adjustment"]).notNull(),
  quantity: decimal("quantity", { precision: 10, scale: 2 }).notNull(),
  previousStock: decimal("previousStock", {
    precision: 10,
    scale: 2,
  }).notNull(),
  newStock: decimal("newStock", { precision: 10, scale: 2 }).notNull(),
  reason: varchar("reason", { length: 255 }),
  orderId: int("orderId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type StockMovement = typeof stockMovements.$inferSelect;
export type InsertStockMovement = typeof stockMovements.$inferInsert;

// ==================== SUPPLIERS (Proveedores) ====================
export const suppliers = mysqlTable("suppliers", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  legalName: varchar("legalName", { length: 255 }),
  contactName: varchar("contactName", { length: 255 }),
  phone: varchar("phone", { length: 50 }),
  email: varchar("email", { length: 320 }),
  address: text("address"),
  notes: text("notes"),
  isActive: boolean("isActive").default(true).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Supplier = typeof suppliers.$inferSelect;
export type InsertSupplier = typeof suppliers.$inferInsert;

// ==================== SHIFT TEMPLATES (Plantillas de Turnos) ====================
export const shiftTemplates = mysqlTable("shift_templates", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 100 }).notNull(),
  dayOfWeek: int("dayOfWeek").notNull(), // 0=Sunday, 1=Monday, etc.
  userId: int("userId").notNull(),
  scheduledStart: varchar("scheduledStart", { length: 5 }).notNull(),
  scheduledEnd: varchar("scheduledEnd", { length: 5 }).notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type ShiftTemplate = typeof shiftTemplates.$inferSelect;
export type InsertShiftTemplate = typeof shiftTemplates.$inferInsert;

// ==================== CASH CLOSINGS (Cierres de Caja Detallados) ====================
export const cashClosings = mysqlTable("cash_closings", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId").notNull(),
  userId: int("userId").notNull(),
  date: varchar("date", { length: 10 }).notNull(), // YYYY-MM-DD format
  // Desglose de monedas y billetes
  coins010: int("coins010").default(0).notNull(), // Cantidad de monedas de 0.10€
  coins020: int("coins020").default(0).notNull(), // Cantidad de monedas de 0.20€
  coins050: int("coins050").default(0).notNull(), // Cantidad de monedas de 0.50€
  coins100: int("coins100").default(0).notNull(), // Cantidad de monedas de 1€
  coins200: int("coins200").default(0).notNull(), // Cantidad de monedas de 2€
  bills5: int("bills5").default(0).notNull(), // Cantidad de billetes de 5€
  bills10: int("bills10").default(0).notNull(), // Cantidad de billetes de 10€
  bills20: int("bills20").default(0).notNull(), // Cantidad de billetes de 20€
  bills50: int("bills50").default(0).notNull(), // Cantidad de billetes de 50€
  // Totales calculados
  totalCash: decimal("totalCash", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  totalCards: decimal("totalCards", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  zReading: decimal("zReading", { precision: 10, scale: 2 })
    .default("0")
    .notNull(), // Z de la caja
  // Cambio del día anterior (automático)
  previousChange: decimal("previousChange", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  // Retiros
  prepaidBooking: decimal("prepaidBooking", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  withdrawnCash: decimal("withdrawnCash", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  withdrawnCards: decimal("withdrawnCards", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  // Descuadre
  expectedTotal: decimal("expectedTotal", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  actualTotal: decimal("actualTotal", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  difference: decimal("difference", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  // Cambio que queda para el día siguiente
  changeForNextDay: decimal("changeForNextDay", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  notes: text("notes"),
  status: mysqlEnum("status", ["draft", "closed"]).default("draft").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type CashClosing = typeof cashClosings.$inferSelect;
export type InsertCashClosing = typeof cashClosings.$inferInsert;

// ==================== CASH MOVEMENTS (Entradas/Salidas de Efectivo) ====================
export const cashMovements = mysqlTable("cash_movements", {
  id: int("id").autoincrement().primaryKey(),
  cashClosingId: int("cashClosingId").notNull(),
  type: mysqlEnum("type", ["in", "out"]).notNull(),
  description: varchar("description", { length: 255 }).notNull(),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type CashMovement = typeof cashMovements.$inferSelect;
export type InsertCashMovement = typeof cashMovements.$inferInsert;

// ==================== WEEKLY SUMMARIES (Resúmenes Semanales) ====================
export const weeklySummaries = mysqlTable("weekly_summaries", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId").notNull(),
  weekStart: varchar("weekStart", { length: 10 }).notNull(),
  weekEnd: varchar("weekEnd", { length: 10 }).notNull(),
  totalIncome: decimal("totalIncome", { precision: 12, scale: 2 })
    .default("0")
    .notNull(),
  totalExpenses: decimal("totalExpenses", { precision: 12, scale: 2 })
    .default("0")
    .notNull(),
  totalCashWithdrawn: decimal("totalCashWithdrawn", { precision: 12, scale: 2 })
    .default("0")
    .notNull(),
  totalCardWithdrawn: decimal("totalCardWithdrawn", { precision: 12, scale: 2 })
    .default("0")
    .notNull(),
  totalDifference: decimal("totalDifference", { precision: 12, scale: 2 })
    .default("0")
    .notNull(),
  totalHoursWorked: decimal("totalHoursWorked", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type WeeklySummary = typeof weeklySummaries.$inferSelect;
export type InsertWeeklySummary = typeof weeklySummaries.$inferInsert;

// ==================== NOTIFICATIONS (Notificaciones) ====================
export const notifications = mysqlTable("notifications", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(), // Usuario que recibe la notificación
  type: mysqlEnum("type", [
    "shift_assigned",
    "shift_modified",
    "shift_deleted",
    "room_checkout",
    "general",
  ]).notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  message: text("message").notNull(),
  relatedShiftId: int("relatedShiftId"), // ID del turno relacionado (opcional)
  isRead: boolean("isRead").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type Notification = typeof notifications.$inferSelect;
export type InsertNotification = typeof notifications.$inferInsert;

// ==================== SYSTEM SETTINGS (Configuración del Sistema) ====================
export const systemSettings = mysqlTable("system_settings", {
  id: int("id").autoincrement().primaryKey(),
  key: varchar("key", { length: 100 }).notNull().unique(),
  value: text("value"),
  description: varchar("description", { length: 255 }),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type SystemSetting = typeof systemSettings.$inferSelect;
export type InsertSystemSetting = typeof systemSettings.$inferInsert;

// ==================== ROOM STATUS (Estado de Habitaciones) ====================
export const roomStatus = mysqlTable("room_status", {
  id: int("id").autoincrement().primaryKey(),
  roomNumber: varchar("roomNumber", { length: 10 }).notNull(),
  date: varchar("date", { length: 10 }).notNull(), // YYYY-MM-DD
  status: mysqlEnum("status", [
    "checkout",
    "continues",
    "empty",
    "ready",
  ]).notNull(),
  beds: int("beds"), // Solo para habitación 42
  notes: text("notes"),
  updatedBy: int("updatedBy").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type RoomStatus = typeof roomStatus.$inferSelect;
export type InsertRoomStatus = typeof roomStatus.$inferInsert;

// ==================== OTROS GASTOS (Gastos No Facturados) ====================
export const otrosGastos = mysqlTable("otros_gastos", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId").notNull(),
  type: mysqlEnum("type", ["gasto", "ingreso"]).notNull().default("gasto"),
  concepto: varchar("concepto", { length: 255 }).notNull(),
  categoria: mysqlEnum("categoria", [
    "sueldos",
    "seguridad_social",
    "impuestos",
    "seguros",
    "otros",
  ])
    .notNull()
    .default("otros"),
  categoriaOtros: varchar("categoriaOtros", { length: 255 }), // Solo si categoria = "otros"
  importe: decimal("importe", { precision: 10, scale: 2 }).notNull(),
  paymentMethod: mysqlEnum("paymentMethod", [
    "cuenta_bancaria",
    "tarjeta",
    "ana",
    "juanlu",
    "caja_hostel",
    "caja_tienda",
    "caja_fuerte",
    "caja_fuerte_cambio",
    "otros",
  ]),
  fecha: varchar("fecha", { length: 10 }).notNull(), // YYYY-MM-DD format
  notas: text("notas"),
  createdBy: int("createdBy"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type OtroGasto = typeof otrosGastos.$inferSelect;
export type InsertOtroGasto = typeof otrosGastos.$inferInsert;

// ==================== SAFE BOXES (Cajas Fuertes) ====================
export const safeBoxes = mysqlTable("safe_boxes", {
  id: int("id").autoincrement().primaryKey(),
  businessId: int("businessId").notNull(), // 1 = Hostel, 2 = Tienda (Cambio)
  date: varchar("date", { length: 10 }).notNull(), // YYYY-MM-DD format
  type: mysqlEnum("type", [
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
  ]).notNull(),
  concept: varchar("concept", { length: 255 }), // Texto libre
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(), // Puede ser positivo o negativo
  accumulated: decimal("accumulated", { precision: 10, scale: 2 })
    .notNull()
    .default("0"), // Total acumulado después de este movimiento
  checkStatus: mysqlEnum("checkStatus", ["unchecked", "correct", "incorrect"])
    .default("unchecked")
    .notNull(),
  createdBy: int("createdBy"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type SafeBox = typeof safeBoxes.$inferSelect;
export type InsertSafeBox = typeof safeBoxes.$inferInsert;

// ==================== ACCESS CODES (Códigos de Acceso) ====================
export const accessCodes = mysqlTable("access_codes", {
  id: int("id").autoincrement().primaryKey(),
  roomNumber: varchar("roomNumber", { length: 10 }).notNull().unique(), // Número de habitación (4, 7, 8, 15, 16, 18, 23, 35, 42, 51)
  roomCode: varchar("roomCode", { length: 10 }).notNull(), // Código de la habitación (1215, 1118, 2119, etc.)
  roomType: varchar("roomType", { length: 255 }).notNull(), // Tipo de habitación en español
  floor: varchar("floor", { length: 50 }).notNull(), // Planta (Planta Baja, Primera Planta, Segunda Planta)
  floorLevel: varchar("floorLevel", { length: 50 }).notNull(), // Piso (Ground Floor, First Floor, Second Floor)
  entranceCode: varchar("entranceCode", { length: 10 }), // Código de entrada al hostel (1469)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type AccessCode = typeof accessCodes.$inferSelect;
export type InsertAccessCode = typeof accessCodes.$inferInsert;

// ==================== WEEKLY SUMMARY - CASH ENVELOPES ====================
export const weeklyCashEnvelopes = mysqlTable("weekly_cash_envelopes", {
  id: int("id").autoincrement().primaryKey(),
  weekStart: varchar("weekStart", { length: 10 }).notNull(), // YYYY-MM-DD (lunes de la semana)
  dayOfWeek: int("dayOfWeek").notNull(), // 1=Lunes, 2=Martes, ..., 7=Domingo
  expectedCash: decimal("expectedCash", { precision: 10, scale: 2 })
    .notNull()
    .default("0"), // Lo que debería haber
  actualCash: decimal("actualCash", { precision: 10, scale: 2 })
    .notNull()
    .default("0"), // Lo que había
  difference: decimal("difference", { precision: 10, scale: 2 })
    .notNull()
    .default("0"), // Desfase (actualCash - expectedCash)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type WeeklyCashEnvelope = typeof weeklyCashEnvelopes.$inferSelect;
export type InsertWeeklyCashEnvelope = typeof weeklyCashEnvelopes.$inferInsert;

// ==================== WEEKLY SUMMARY - AVAILABILITY SOURCES ====================
export const weeklyAvailabilitySources = mysqlTable(
  "weekly_availability_sources",
  {
    id: int("id").autoincrement().primaryKey(),
    name: varchar("name", { length: 100 }).notNull(), // Nombre de la fuente (BBVA, Santander, C.F. Hostel, etc.)
    type: mysqlEnum("type", ["bank", "cash_register", "safe"]).notNull(), // Tipo de fuente
    isActive: boolean("isActive").default(true).notNull(), // Permitir desactivar fuentes
    displayOrder: int("displayOrder").default(0).notNull(), // Orden de visualización
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  }
);

export type WeeklyAvailabilitySource =
  typeof weeklyAvailabilitySources.$inferSelect;
export type InsertWeeklyAvailabilitySource =
  typeof weeklyAvailabilitySources.$inferInsert;

// ==================== WEEKLY SUMMARY - AVAILABILITY RECORDS ====================
export const weeklyAvailabilityRecords = mysqlTable(
  "weekly_availability_records",
  {
    id: int("id").autoincrement().primaryKey(),
    weekStart: varchar("weekStart", { length: 10 }).notNull(), // YYYY-MM-DD (lunes de la semana)
    sourceId: int("sourceId").notNull(), // Referencia a weekly_availability_sources
    amount: decimal("amount", { precision: 10, scale: 2 })
      .notNull()
      .default("0"), // Cantidad disponible
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  }
);

export type WeeklyAvailabilityRecord =
  typeof weeklyAvailabilityRecords.$inferSelect;
export type InsertWeeklyAvailabilityRecord =
  typeof weeklyAvailabilityRecords.$inferInsert;

// ==================== APP SETTINGS ====================
export const appSettings = mysqlTable("app_settings", {
  id: int("id").autoincrement().primaryKey(),
  settingKey: varchar("settingKey", { length: 100 }).notNull().unique(), // Clave única del setting (ej: "openai_api_key", "smtp_host")
  settingValue: text("settingValue"), // Valor del setting (puede ser largo)
  isEncrypted: boolean("isEncrypted").default(false).notNull(), // Indica si el valor está encriptado
  description: text("description"), // Descripción del setting
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type AppSetting = typeof appSettings.$inferSelect;
export type InsertAppSetting = typeof appSettings.$inferInsert;

// ==================== HISTORICAL CASH DATA ====================
// Tabla para almacenar datos históricos de cajas (2014-2025) importados desde hoja de cálculo
export const historicalCashData = mysqlTable("historical_cash_data", {
  id: int("id").autoincrement().primaryKey(),
  year: int("year").notNull(), // Año (2014-2025)
  month: int("month").notNull(), // Mes (1-12)
  businessType: mysqlEnum("businessType", ["hostel", "tienda"]).notNull(),
  // Totales mensuales
  totalZ: decimal("totalZ", { precision: 12, scale: 2 }).default("0").notNull(), // Total Z del mes
  totalCash: decimal("totalCash", { precision: 12, scale: 2 })
    .default("0")
    .notNull(), // Total efectivo del mes
  totalCards: decimal("totalCards", { precision: 12, scale: 2 })
    .default("0")
    .notNull(), // Total tarjetas del mes
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type HistoricalCashData = typeof historicalCashData.$inferSelect;
export type InsertHistoricalCashData = typeof historicalCashData.$inferInsert;

// ==================== INVENTORY PRODUCTS ====================
export const inventoryProducts = mysqlTable("inventory_products", {
  id: int("id").autoincrement().primaryKey(),
  handle: varchar("handle", { length: 160 }).unique(), // Identificador único del CSV o de Loyverse
  ref: varchar("ref", { length: 50 }), // Referencia del producto
  name: varchar("name", { length: 255 }).notNull(), // Nombre del producto
  category: varchar("category", { length: 100 }), // Categoría
  cost: decimal("cost", { precision: 10, scale: 2 }).default("0").notNull(), // Coste
  price: decimal("price", { precision: 10, scale: 2 }).default("0").notNull(), // Precio de venta
  inStock: decimal("inStock", { precision: 10, scale: 3 })
    .default("0")
    .notNull(), // En inventario
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type InventoryProduct = typeof inventoryProducts.$inferSelect;
export type InsertInventoryProduct = typeof inventoryProducts.$inferInsert;

// ==================== CHEF SANDWICH ORDERS ====================
// Tabla para pedidos específicos de Bocatas del Chef
export const chefSandwichOrders = mysqlTable("chef_sandwich_orders", {
  id: int("id").autoincrement().primaryKey(),
  orderDate: varchar("orderDate", { length: 10 }).notNull(), // YYYY-MM-DD
  // Productos predefinidos
  burguerBoxes: int("burguerBoxes").default(0).notNull(),
  burguerUnits: int("burguerUnits").default(0).notNull(),
  mojoBoxes: int("mojoBoxes").default(0).notNull(),
  mojoUnits: int("mojoUnits").default(0).notNull(),
  serranitoBoxes: int("serranitoBoxes").default(0).notNull(),
  serranitoUnits: int("serranitoUnits").default(0).notNull(),
  lomoWBoxes: int("lomoWBoxes").default(0).notNull(),
  lomoWUnits: int("lomoWUnits").default(0).notNull(),
  frankfurtBoxes: int("frankfurtBoxes").default(0).notNull(),
  frankfurtUnits: int("frankfurtUnits").default(0).notNull(),
  tortillaBoxes: int("tortillaBoxes").default(0).notNull(),
  tortillaUnits: int("tortillaUnits").default(0).notNull(),
  empanadoBoxes: int("empanadoBoxes").default(0).notNull(),
  empanadoUnits: int("empanadoUnits").default(0).notNull(),
  bbqBoxes: int("bbqBoxes").default(0).notNull(),
  bbqUnits: int("bbqUnits").default(0).notNull(),
  polloBaconBoxes: int("polloBaconBoxes").default(0).notNull(),
  polloBaconUnits: int("polloBaconUnits").default(0).notNull(),
  carbonaraBoxes: int("carbonaraBoxes").default(0).notNull(),
  carbonaraUnits: int("carbonaraUnits").default(0).notNull(),
  yorkBoxes: int("yorkBoxes").default(0).notNull(),
  yorkUnits: int("yorkUnits").default(0).notNull(),
  serranoBoxes: int("serranoBoxes").default(0).notNull(),
  serranoUnits: int("serranoUnits").default(0).notNull(),
  piripiBoxes: int("piripiBoxes").default(0).notNull(),
  piripiUnits: int("piripiUnits").default(0).notNull(),
  // Tostas (6 por caja)
  tostaBarbacoa: int("tostaBarbacoa").default(0).notNull(),
  tostaCarbonara: int("tostaCarbonara").default(0).notNull(),
  tostaPolloBoxes: int("tostaPolloBoxes").default(0).notNull(),
  tostaPolloUnits: int("tostaPolloUnits").default(0).notNull(),
  tostaRuloCabra: int("tostaRuloCabra").default(0).notNull(),
  tosta3Quesos: int("tosta3Quesos").default(0).notNull(),
  tostaYork: int("tostaYork").default(0).notNull(),
  // Bocapizzas (16 por caja)
  bocapizzaYork: int("bocapizzaYork").default(0).notNull(),
  bocapizzaBacon: int("bocapizzaBacon").default(0).notNull(),
  bocapizzaBBQ: int("bocapizzaBBQ").default(0).notNull(),
  bocapizza4Q: int("bocapizza4Q").default(0).notNull(),
  bocapizzaAtun: int("bocapizzaAtun").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type ChefSandwichOrder = typeof chefSandwichOrders.$inferSelect;
export type InsertChefSandwichOrder = typeof chefSandwichOrders.$inferInsert;

// ==================== GUESTS (Huéspedes Check-in) ====================
export const guests = mysqlTable("guests", {
  id: int("id").autoincrement().primaryKey(),
  // Información básica del huésped
  firstName: varchar("firstName", { length: 100 }).notNull(),
  lastName: varchar("lastName", { length: 100 }).notNull(),
  documentNumber: varchar("documentNumber", { length: 50 }).notNull(),
  documentSupport: varchar("documentSupport", { length: 50 }), // Número de soporte para DNI español
  documentType: varchar("documentType", { length: 50 })
    .default("Passport")
    .notNull(), // Passport, ID Card, Driver License
  gender: mysqlEnum("gender", ["Hombre", "Mujer", "Otro"]),
  nationality: varchar("nationality", { length: 100 }),
  birthDate: varchar("birthDate", { length: 10 }), // YYYY-MM-DD
  documentExpiry: varchar("documentExpiry", { length: 10 }), // YYYY-MM-DD
  relationship: varchar("relationship", { length: 2 }), // Parentesco, necesario para menores

  // Dirección
  street: varchar("street", { length: 255 }),
  addressExtra: varchar("addressExtra", { length: 255 }),
  postalCode: varchar("postalCode", { length: 20 }),
  city: varchar("city", { length: 100 }),
  province: varchar("province", { length: 100 }),
  country: varchar("country", { length: 100 }),

  // Contacto
  phone: varchar("phone", { length: 50 }),
  phoneExtra: varchar("phoneExtra", { length: 50 }),
  email: varchar("email", { length: 320 }),

  // Información de reserva
  reservationNumber: varchar("reservationNumber", { length: 100 }),
  checkInDate: varchar("checkInDate", { length: 10 }), // YYYY-MM-DD - Opcional para check-in anticipado
  checkOutDate: varchar("checkOutDate", { length: 10 }),
  roomNumber: varchar("roomNumber", { length: 10 }),
  roomType: varchar("roomType", { length: 100 }),
  roomCode: varchar("roomCode", { length: 10 }), // Código de acceso habitación
  entranceCode: varchar("entranceCode", { length: 10 }), // Código de entrada hostel
  numberOfRooms: int("numberOfRooms").default(1).notNull(),
  hasInternet: boolean("hasInternet").default(true).notNull(),
  accommodationType: mysqlEnum("accommodationType", [
    "S.A. (Solo Aloj.)",
    "A.D. (Aloj. y Desayuno)",
    "M.P. (Media Pensión)",
    "P.C. (Pensión Completa)",
  ])
    .default("S.A. (Solo Aloj.)")
    .notNull(),
  reservationOrigin: mysqlEnum("reservationOrigin", [
    "Walk In",
    "Booking.com",
    "Airbnb",
    "Expedia",
    "Website",
    "Phone",
    "Email",
    "Other",
  ])
    .default("Walk In")
    .notNull(),

  // Información de pago
  paymentType: mysqlEnum("paymentType", [
    "EFECT",
    "TARJT",
    "TRANS",
    "PLATF",
    "MOVIL",
    "TREG",
    "DESTI",
    "OTRO",
  ])
    .default("TRANS")
    .notNull(),
  paymentDate: varchar("paymentDate", { length: 10 }), // YYYY-MM-DD
  amountPaid: decimal("amountPaid", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  amountPending: decimal("amountPending", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  paymentHolder: varchar("paymentHolder", { length: 255 }),
  paymentMethod: varchar("paymentMethod", { length: 255 }),

  // Número de personas
  numberOfGuests: int("numberOfGuests").default(1).notNull(),

  // Firma y términos
  signature: text("signature"), // Base64 de la firma
  acceptedTerms: boolean("acceptedTerms").default(false).notNull(),
  acceptedPrivacy: boolean("acceptedPrivacy").default(false).notNull(),

  // Metadatos
  isMainGuest: boolean("isMainGuest").default(true).notNull(), // Si es el huésped principal
  groupId: varchar("groupId", { length: 100 }), // ID del grupo de huéspedes (para múltiples huéspedes)
  status: mysqlEnum("status", ["pending", "completed", "online", "cancelled"])
    .default("pending")
    .notNull(),
  checkinType: mysqlEnum("checkinType", ["presencial", "anticipado", "online"])
    .default("presencial")
    .notNull(), // Tipo de check-in
  language: mysqlEnum("language", ["es", "en"]).default("es").notNull(),
  token: varchar("token", { length: 255 }).unique(), // Token único para check-in online
  sendCodes: boolean("sendCodes").default(false).notNull(), // Si se enviaron códigos (online vs anticipado)

  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  createdBy: int("createdBy"), // Usuario que creó el registro
});

export type Guest = typeof guests.$inferSelect;
export type InsertGuest = typeof guests.$inferInsert;

// ==================== ONLINE CHECK-IN LINKS ====================
// Enlaces de un solo uso creados por recepción antes de que el huésped complete el registro.
export const onlineCheckinLinks = mysqlTable("online_checkin_links", {
  id: int("id").autoincrement().primaryKey(),
  token: varchar("token", { length: 128 }).notNull().unique(),
  checkinMode: mysqlEnum("checkinMode", ["access", "early"])
    .default("access")
    .notNull(),
  status: mysqlEnum("status", ["pending", "completed", "cancelled", "expired"])
    .default("pending")
    .notNull(),
  email: varchar("email", { length: 320 }).notNull(),
  prefilledFirstName: varchar("prefilledFirstName", { length: 120 }),
  prefilledLastName: varchar("prefilledLastName", { length: 160 }),
  prefilledPhone: varchar("prefilledPhone", { length: 80 }),
  language: mysqlEnum("language", ["es", "en"]).default("es").notNull(),
  reservationNumber: varchar("reservationNumber", { length: 100 }),
  reservationOrigin: mysqlEnum("reservationOrigin", [
    "Walk In",
    "Booking.com",
    "Airbnb",
    "Expedia",
    "Website",
    "Phone",
    "Email",
    "Other",
  ])
    .default("Website")
    .notNull(),
  checkInDate: varchar("checkInDate", { length: 10 }).notNull(),
  checkOutDate: varchar("checkOutDate", { length: 10 }).notNull(),
  roomNumber: varchar("roomNumber", { length: 10 }).notNull(),
  roomType: varchar("roomType", { length: 100 }),
  roomCode: varchar("roomCode", { length: 20 }),
  entranceCode: varchar("entranceCode", { length: 20 }),
  numberOfRooms: int("numberOfRooms").default(1).notNull(),
  numberOfGuests: int("numberOfGuests").default(1).notNull(),
  paymentType: mysqlEnum("paymentType", [
    "EFECT",
    "TARJT",
    "TRANS",
    "PLATF",
    "MOVIL",
    "TREG",
    "DESTI",
    "OTRO",
  ])
    .default("TRANS")
    .notNull(),
  amountPaid: decimal("amountPaid", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  amountPending: decimal("amountPending", { precision: 10, scale: 2 })
    .default("0")
    .notNull(),
  createdBy: int("createdBy"),
  guestId: int("guestId"),
  expiresAt: varchar("expiresAt", { length: 10 }).notNull(),
  completedAt: timestamp("completedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type OnlineCheckinLink = typeof onlineCheckinLinks.$inferSelect;
export type InsertOnlineCheckinLink = typeof onlineCheckinLinks.$inferInsert;

// El esquema legacy permanece intacto: estas tablas amplían solo las invitaciones nuevas.
export const reservationMessageFlows = mysqlTable("reservation_message_flows", {
  id: int("id").autoincrement().primaryKey(),
  requestId: varchar("requestId", { length: 64 }).notNull().unique(),
  token: varchar("token", { length: 64 }).notNull().unique(),
  externalReservationId: int("externalReservationId").notNull(),
  sourceReservationId: varchar("sourceReservationId", { length: 100 }).notNull(),
  onlineLinkId: int("onlineLinkId").unique(),
  purpose: mysqlEnum("purpose", ["early", "access", "manual", "direct"]).notNull(),
  language: mysqlEnum("language", ["es", "en"]).notNull(),
  guestEmail: varchar("guestEmail", { length: 320 }).notNull(),
  guestPhone: varchar("guestPhone", { length: 80 }).notNull(),
  subject: varchar("subject", { length: 255 }).notNull(),
  message: text("message").notNull(),
  requiresPayment: boolean("requiresPayment").default(false).notNull(),
  amountCents: int("amountCents").default(0).notNull(),
  paymentStatus: mysqlEnum("paymentStatus", ["none", "pending", "paid"]).default("none").notNull(),
  paymentReservationKey: varchar("paymentReservationKey", { length: 200 }).unique(),
  paymentSandbox: boolean("paymentSandbox").default(false).notNull(),
  allowTestCloudbeds: boolean("allowTestCloudbeds").default(false).notNull(),
  paidCheckoutId: varchar("paidCheckoutId", { length: 128 }).unique(),
  paidTransactionCode: varchar("paidTransactionCode", { length: 128 }).unique(),
  paidAt: timestamp("paidAt"),
  cloudbedsStatus: mysqlEnum("cloudbedsStatus", ["not_required", "pending", "syncing", "synced", "review", "test_skipped"]).default("not_required").notNull(),
  syncNote: text("syncNote"),
  cloudbedsClaimAt: timestamp("cloudbedsClaimAt", { fsp: 3 }),
  paymentLockAt: timestamp("paymentLockAt", { fsp: 3 }),
  emailClaimAt: timestamp("emailClaimAt", { fsp: 3 }),
  sentAt: timestamp("sentAt"),
  createdBy: int("createdBy").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [index("message_flows_reservation_idx").on(table.externalReservationId)]);

export const checkinPaymentSessions = mysqlTable("checkin_payment_sessions", {
  id: int("id").autoincrement().primaryKey(),
  flowId: int("flowId").notNull(),
  reference: varchar("reference", { length: 64 }).notNull().unique(),
  checkoutId: varchar("checkoutId", { length: 128 }).unique(),
  checkoutUrl: text("checkoutUrl"),
  merchantCode: varchar("merchantCode", { length: 64 }).notNull(),
  amountCents: int("amountCents").notNull(),
  status: varchar("status", { length: 24 }).default("PENDING").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  verifiedAt: timestamp("verifiedAt"),
}, table => [index("checkin_payments_flow_idx").on(table.flowId)]);

export type ReservationMessageFlow = typeof reservationMessageFlows.$inferSelect;
export type InsertReservationMessageFlow = typeof reservationMessageFlows.$inferInsert;
export type CheckinPaymentSession = typeof checkinPaymentSessions.$inferSelect;

// ==================== HOSTEL SETTINGS (Configuración Check-in) ====================
export const hostelSettingsCheckin = mysqlTable("hostel_settings_checkin", {
  id: int("id").autoincrement().primaryKey(),
  // Datos del hostel
  hostelName: varchar("hostelName", { length: 255 }),
  hostelAddress: text("hostelAddress"),
  hostelPhone: varchar("hostelPhone", { length: 50 }),
  hostelEmail: varchar("hostelEmail", { length: 320 }),
  hostelWebsite: varchar("hostelWebsite", { length: 255 }),
  hostelRta: varchar("hostelRta", { length: 100 }), // Número RTA
  policeCode: varchar("policeCode", { length: 100 }), // Código establecimiento para Sistema Hospedajes
  municipioCode: varchar("municipioCode", { length: 5 }), // Código INE del municipio (5 dígitos)
  hostelLogo: text("hostelLogo"), // Base64 o URL del logo

  // Información adicional
  wifiPassword: varchar("wifiPassword", { length: 255 }),
  checkoutTime: varchar("checkoutTime", { length: 5 }), // HH:MM
  defaultEntranceCode: varchar("defaultEntranceCode", { length: 10 }),

  // Términos y condiciones (bilingüe)
  termsConditionsEs: text("termsConditionsEs"),
  termsConditionsEn: text("termsConditionsEn"),
  termsUrlEs: varchar("termsUrlEs", { length: 500 }),
  termsUrlEn: varchar("termsUrlEn", { length: 500 }),
  privacyPolicyEs: text("privacyPolicyEs"),
  privacyPolicyEn: text("privacyPolicyEn"),
  privacyUrlEs: varchar("privacyUrlEs", { length: 500 }),
  privacyUrlEn: varchar("privacyUrlEn", { length: 500 }),
  welcomeMessageEs: text("welcomeMessageEs"),
  welcomeMessageEn: text("welcomeMessageEn"),
  reservationWelcomeEmailEs: text("reservationWelcomeEmailEs"),
  reservationWelcomeEmailEn: text("reservationWelcomeEmailEn"),
  reservationCheckinEmailEs: text("reservationCheckinEmailEs"),
  reservationCheckinEmailEn: text("reservationCheckinEmailEn"),
  reservationEarlyCheckinEmailEs: text("reservationEarlyCheckinEmailEs"),
  reservationEarlyCheckinEmailEn: text("reservationEarlyCheckinEmailEn"),
  reservationWelcomeWhatsappEs: text("reservationWelcomeWhatsappEs"),
  reservationWelcomeWhatsappEn: text("reservationWelcomeWhatsappEn"),
  reservationCheckinWhatsappEs: text("reservationCheckinWhatsappEs"),
  reservationCheckinWhatsappEn: text("reservationCheckinWhatsappEn"),
  reservationEarlyCheckinWhatsappEs: text("reservationEarlyCheckinWhatsappEs"),
  reservationEarlyCheckinWhatsappEn: text("reservationEarlyCheckinWhatsappEn"),
  arrivalMapUrl: varchar("arrivalMapUrl", { length: 500 }),
  arrivalIntroEs: text("arrivalIntroEs"),
  arrivalIntroEn: text("arrivalIntroEn"),
  keyInstructionsEs: text("keyInstructionsEs"),
  keyInstructionsEn: text("keyInstructionsEn"),
  commonAreasEs: text("commonAreasEs"),
  commonAreasEn: text("commonAreasEn"),
  houseRulesEs: text("houseRulesEs"),
  houseRulesEn: text("houseRulesEn"),

  // Tipos de habitación disponibles (JSON array)
  roomTypes: text("roomTypes"), // JSON: ["Individual", "Doble", "Triple", "Cuádruple", "Suite"]

  // Configuración SMTP
  smtpHost: varchar("smtpHost", { length: 255 }),
  smtpPort: int("smtpPort"),
  smtpUser: varchar("smtpUser", { length: 255 }),
  smtpPassword: varchar("smtpPassword", { length: 255 }),
  smtpFromEmail: varchar("smtpFromEmail", { length: 320 }),
  smtpFromName: varchar("smtpFromName", { length: 255 }),

  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type HostelSettingCheckin = typeof hostelSettingsCheckin.$inferSelect;
export type InsertHostelSettingCheckin =
  typeof hostelSettingsCheckin.$inferInsert;

// ==================== EXTERNAL IMPORTS (aislado de la operación diaria) ====================
export const externalImportRuns = mysqlTable("external_import_runs", {
  id: int("id").autoincrement().primaryKey(),
  provider: mysqlEnum("provider", ["loyverse", "cloudbeds"]).notNull(),
  importType: mysqlEnum("importType", ["daily_cash", "future"])
    .default("daily_cash")
    .notNull(),
  status: mysqlEnum("status", ["pending", "running", "completed", "failed"])
    .default("pending")
    .notNull(),
  dateFrom: varchar("dateFrom", { length: 10 }),
  dateTo: varchar("dateTo", { length: 10 }),
  recordsImported: int("recordsImported").default(0).notNull(),
  totalAmount: decimal("totalAmount", { precision: 12, scale: 2 })
    .default("0")
    .notNull(),
  errorMessage: text("errorMessage"),
  metadata: text("metadata"),
  createdBy: int("createdBy").notNull(),
  startedAt: timestamp("startedAt"),
  finishedAt: timestamp("finishedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const externalDailyCashRecords = mysqlTable(
  "external_daily_cash_records",
  {
    id: int("id").autoincrement().primaryKey(),
    importRunId: int("importRunId").notNull(),
    provider: mysqlEnum("provider", ["loyverse", "cloudbeds"]).notNull(),
    sourceStoreId: varchar("sourceStoreId", { length: 100 }),
    sourceStoreName: varchar("sourceStoreName", { length: 255 }),
    sourceShiftId: varchar("sourceShiftId", { length: 100 }),
    businessLabel: varchar("businessLabel", { length: 255 }),
    businessDate: varchar("businessDate", { length: 10 }).notNull(),
    currency: varchar("currency", { length: 10 }).default("EUR").notNull(),
    openingCash: decimal("openingCash", { precision: 12, scale: 2 })
      .default("0")
      .notNull(),
    closingCash: decimal("closingCash", { precision: 12, scale: 2 })
      .default("0")
      .notNull(),
    cashSales: decimal("cashSales", { precision: 12, scale: 2 })
      .default("0")
      .notNull(),
    cardSales: decimal("cardSales", { precision: 12, scale: 2 })
      .default("0")
      .notNull(),
    totalSales: decimal("totalSales", { precision: 12, scale: 2 })
      .default("0")
      .notNull(),
    rawData: text("rawData"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  }
);

// Próximas reservas importadas: aisladas de los huéspedes y reservas operativas del hostel.
export const externalUpcomingReservations = mysqlTable(
  "external_upcoming_reservations",
  {
    id: int("id").autoincrement().primaryKey(),
    importRunId: int("importRunId").notNull(),
    provider: mysqlEnum("provider", ["cloudbeds"])
      .default("cloudbeds")
      .notNull(),
    sourceReservationId: varchar("sourceReservationId", {
      length: 100,
    }).notNull(),
    reservationCode: varchar("reservationCode", { length: 100 }),
    guestName: varchar("guestName", { length: 255 }),
    guestEmail: varchar("guestEmail", { length: 320 }),
    guestPhone: varchar("guestPhone", { length: 80 }),
    checkInDate: varchar("checkInDate", { length: 10 }).notNull(),
    checkOutDate: varchar("checkOutDate", { length: 10 }),
    roomType: varchar("roomType", { length: 255 }),
    roomNumber: varchar("roomNumber", { length: 100 }),
    reservationStatus: varchar("reservationStatus", { length: 80 }),
    guestCount: int("guestCount"),
    reservationNotes: text("reservationNotes"),
    bookingSource: varchar("bookingSource", { length: 255 }),
    amountPending: decimal("amountPending", { precision: 12, scale: 2 })
      .default("0")
      .notNull(),
    isReviewed: boolean("isReviewed").default(false).notNull(),
    rawData: text("rawData"),
    importedAt: timestamp("importedAt").defaultNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  }
);

// Auditoría de comunicaciones externas: no envía mensajes por sí misma.
export const externalReservationCommunications = mysqlTable(
  "external_reservation_communications",
  {
    id: int("id").autoincrement().primaryKey(),
    externalReservationId: int("externalReservationId").notNull(),
    channel: mysqlEnum("channel", ["email", "whatsapp", "other"]).notNull(),
    status: mysqlEnum("status", [
      "pending",
      "prepared",
      "sent",
      "failed",
      "cancelled",
    ])
      .default("pending")
      .notNull(),
    messageType: varchar("messageType", { length: 100 })
      .default("arrival")
      .notNull(),
    notes: text("notes"),
    sentAt: timestamp("sentAt"),
    createdBy: int("createdBy"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  }
);

export type ExternalImportRun = typeof externalImportRuns.$inferSelect;
export type InsertExternalImportRun = typeof externalImportRuns.$inferInsert;
export type ExternalDailyCashRecord =
  typeof externalDailyCashRecords.$inferSelect;
export type InsertExternalDailyCashRecord =
  typeof externalDailyCashRecords.$inferInsert;
export type ExternalUpcomingReservation =
  typeof externalUpcomingReservations.$inferSelect;
export type InsertExternalUpcomingReservation =
  typeof externalUpcomingReservations.$inferInsert;
export type ExternalReservationCommunication =
  typeof externalReservationCommunications.$inferSelect;
export type InsertExternalReservationCommunication =
  typeof externalReservationCommunications.$inferInsert;

// ==================== ARCHIVO DE VENTAS TIENDA ====================
// Totales por jornada 07:00–07:00 Europe/Madrid; no se guardan tickets ni PII.
export const storeProductSalesDaily = mysqlTable(
  "store_product_sales_daily",
  {
    sourceStoreId: varchar("sourceStoreId", { length: 36 }).notNull(),
    date: varchar("date", { length: 10 }).notNull(),
    itemId: varchar("itemId", { length: 36 }).notNull(),
    variantId: varchar("variantId", { length: 36 }).notNull(),
    productHandle: varchar("productHandle", { length: 100 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    sku: varchar("sku", { length: 255 }).notNull(),
    quantity: decimal("quantity", { precision: 16, scale: 3 }).notNull(),
    amount: decimal("amount", { precision: 16, scale: 2 }).notNull(),
    createdAt: timestamp("createdAt", { fsp: 3 }).defaultNow().notNull(),
    updatedAt: timestamp("updatedAt", { fsp: 3 }).defaultNow().onUpdateNow().notNull(),
  },
  table => [
    primaryKey({ columns: [table.sourceStoreId, table.date, table.itemId, table.variantId] }),
    index("store_product_sales_daily_date_idx").on(table.date),
  ]
);

export const storeSalesSyncDays = mysqlTable("store_sales_sync_days", {
  date: varchar("date", { length: 10 }).primaryKey(),
  status: mysqlEnum("status", ["complete", "partial"]).notNull(),
  receiptCount: int("receiptCount").default(0).notNull(),
  // NULL existe únicamente mientras la transacción mantiene el bloqueo inicial.
  syncedAt: timestamp("syncedAt", { fsp: 3 }),
  createdAt: timestamp("createdAt", { fsp: 3 }).defaultNow().notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).defaultNow().onUpdateNow().notNull(),
});

export type StoreProductSalesDaily = typeof storeProductSalesDaily.$inferSelect;
export type InsertStoreProductSalesDaily = typeof storeProductSalesDaily.$inferInsert;
export type StoreSalesSyncDay = typeof storeSalesSyncDays.$inferSelect;
export type InsertStoreSalesSyncDay = typeof storeSalesSyncDays.$inferInsert;
