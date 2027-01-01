-- Additive Migration: BarcodeAlias for Harvest Lot, Farm Bundle & Multi-Unit Barcodes
-- Purely additive and idempotent across all PostgreSQL uas_* tenant databases.

CREATE TABLE IF NOT EXISTS "BarcodeAlias" (
  "id" TEXT NOT NULL,
  "tenantSlug" TEXT NOT NULL DEFAULT 'default',
  "itemId" TEXT NOT NULL,
  "conversionId" TEXT,
  "variantId" TEXT,
  "barcode" TEXT NOT NULL,
  "symbology" TEXT NOT NULL DEFAULT 'CODE128',
  "aliasType" TEXT NOT NULL DEFAULT 'LEGACY',
  "note" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdById" TEXT,
  "createdByName" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BarcodeAlias_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'BarcodeAlias_itemId_fkey') THEN
    ALTER TABLE "BarcodeAlias"
      ADD CONSTRAINT "BarcodeAlias_itemId_fkey"
      FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'BarcodeAlias_conversionId_fkey') THEN
    ALTER TABLE "BarcodeAlias"
      ADD CONSTRAINT "BarcodeAlias_conversionId_fkey"
      FOREIGN KEY ("conversionId") REFERENCES "ItemUnitConversion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS "BarcodeAlias_tenantSlug_barcode_idx"
  ON "BarcodeAlias"("tenantSlug", "barcode");
CREATE INDEX IF NOT EXISTS "BarcodeAlias_tenantSlug_itemId_isActive_idx"
  ON "BarcodeAlias"("tenantSlug", "itemId", "isActive");
CREATE INDEX IF NOT EXISTS "BarcodeAlias_conversionId_idx"
  ON "BarcodeAlias"("conversionId");
