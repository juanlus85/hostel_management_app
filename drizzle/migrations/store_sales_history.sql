-- Archivo local de ventas Tienda; ejecutar únicamente en el despliegue autorizado.
-- No altera tablas existentes ni almacena tickets o datos personales.
CREATE TABLE IF NOT EXISTS `store_product_sales_daily` (
  `sourceStoreId` varchar(36) NOT NULL,
  `date` varchar(10) NOT NULL,
  `itemId` varchar(36) NOT NULL,
  `variantId` varchar(36) NOT NULL,
  `productHandle` varchar(100) NOT NULL,
  `name` varchar(255) NOT NULL,
  `sku` varchar(255) NOT NULL,
  `quantity` decimal(16,3) NOT NULL,
  `amount` decimal(16,2) NOT NULL,
  `createdAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`sourceStoreId`, `date`, `itemId`, `variantId`),
  KEY `store_product_sales_daily_date_idx` (`date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS `store_sales_sync_days` (
  `date` varchar(10) NOT NULL,
  `status` enum('complete','partial') NOT NULL,
  `receiptCount` int NOT NULL DEFAULT 0,
  `syncedAt` timestamp(3) NULL,
  `createdAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
