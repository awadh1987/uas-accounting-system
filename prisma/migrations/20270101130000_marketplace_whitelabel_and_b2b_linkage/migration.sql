-- Additive Migration: White-Label Storefront Branding, Tenants Marketplace Metadata & B2B Linkage
-- Purely additive and idempotent across all PostgreSQL uas_* tenant databases.

-- 1. EnterpriseProfile white-label & storefront branding fields
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "whiteLabelEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandDisplayNameAr" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "brandDisplayNameEn" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "primaryColor" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "accentColor" TEXT;
ALTER TABLE "EnterpriseProfile" ADD COLUMN IF NOT EXISTS "logoLightUrl" TEXT;

-- 2. Central tenants marketplace directory metadata (only present on public.tenants)
DO $$
BEGIN
  IF to_regclass('public."tenants"') IS NOT NULL THEN
    ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "showOnHomepage" BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "sector" TEXT;
    ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "logoUrl" TEXT;
    ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "brandColor" TEXT;
    ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "taglineAr" TEXT;
    ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "taglineEn" TEXT;
  END IF;
END
$$;

-- 3. B2B farm-to-merchant linkage columns & indexes
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "linkedTenantSlug" TEXT;
CREATE INDEX IF NOT EXISTS "Vendor_linkedTenantSlug_idx" ON "Vendor"("linkedTenantSlug");

ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "sourceTenantSlug" TEXT;
ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "linkedClientRequestId" TEXT;
ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "b2bStatus" TEXT;
CREATE INDEX IF NOT EXISTS "PurchaseOrder_sourceTenantSlug_idx" ON "PurchaseOrder"("sourceTenantSlug");

ALTER TABLE "ClientGoodsRequest" ADD COLUMN IF NOT EXISTS "buyerTenantSlug" TEXT;
ALTER TABLE "ClientGoodsRequest" ADD COLUMN IF NOT EXISTS "buyerPurchaseOrderId" TEXT;
CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_tenantSlug_buyerTenantSlug_idx"
  ON "ClientGoodsRequest"("tenantSlug", "buyerTenantSlug");
