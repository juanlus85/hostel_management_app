-- v121: ejecutar únicamente este archivo para habilitar los nuevos mensajes y pagos.
-- No altera enlaces anteriores ni datos de huéspedes, cajas o Cloudbeds.
CREATE TABLE IF NOT EXISTS reservation_message_flows (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  requestId VARCHAR(64) NOT NULL UNIQUE,
  token VARCHAR(64) NOT NULL UNIQUE,
  externalReservationId INT NOT NULL,
  sourceReservationId VARCHAR(100) NOT NULL,
  onlineLinkId INT NULL UNIQUE,
  purpose ENUM('early','access','manual','direct') NOT NULL,
  language ENUM('es','en') NOT NULL,
  guestEmail VARCHAR(320) NOT NULL,
  guestPhone VARCHAR(80) NOT NULL,
  subject VARCHAR(255) NOT NULL,
  message TEXT NOT NULL,
  requiresPayment BOOLEAN NOT NULL DEFAULT FALSE,
  amountCents INT NOT NULL DEFAULT 0,
  paymentStatus ENUM('none','pending','paid') NOT NULL DEFAULT 'none',
  paymentReservationKey VARCHAR(200) NULL UNIQUE,
  paymentSandbox BOOLEAN NOT NULL DEFAULT FALSE,
  allowTestCloudbeds BOOLEAN NOT NULL DEFAULT FALSE,
  paidCheckoutId VARCHAR(128) NULL UNIQUE,
  paidTransactionCode VARCHAR(128) NULL UNIQUE,
  paidAt TIMESTAMP NULL DEFAULT NULL,
  cloudbedsStatus ENUM('not_required','pending','syncing','synced','review','test_skipped') NOT NULL DEFAULT 'not_required',
  syncNote TEXT NULL,
  cloudbedsClaimAt TIMESTAMP(3) NULL DEFAULT NULL,
  paymentLockAt TIMESTAMP(3) NULL DEFAULT NULL,
  emailClaimAt TIMESTAMP(3) NULL DEFAULT NULL,
  sentAt TIMESTAMP NULL DEFAULT NULL,
  createdBy INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX message_flows_reservation_idx (externalReservationId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS checkin_payment_sessions (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  flowId INT NOT NULL,
  reference VARCHAR(64) NOT NULL UNIQUE,
  checkoutId VARCHAR(128) NULL UNIQUE,
  checkoutUrl TEXT NULL,
  merchantCode VARCHAR(64) NOT NULL,
  amountCents INT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  verifiedAt TIMESTAMP NULL DEFAULT NULL,
  INDEX checkin_payments_flow_idx (flowId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
