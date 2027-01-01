-- Strictly additive migration: 12 platform governance, custom domain, SaaS revenue,
-- master settings, communications, CMS, broadcast & audit models (zero drops/rewrites).

CREATE TABLE IF NOT EXISTS "TenantCustomDomain" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "verificationToken" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_DNS',
    "sslStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "lastCheckedAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TenantCustomDomain_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "TenantCustomDomain_domain_key" ON "TenantCustomDomain"("domain");
CREATE INDEX IF NOT EXISTS "TenantCustomDomain_tenantSlug_status_idx" ON "TenantCustomDomain"("tenantSlug", "status");
CREATE INDEX IF NOT EXISTS "TenantCustomDomain_status_updatedAt_idx" ON "TenantCustomDomain"("status", "updatedAt");

CREATE TABLE IF NOT EXISTS "TenantDatabaseConfig" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL,
    "dbMode" TEXT NOT NULL DEFAULT 'DEDICATED_DB',
    "localDbHost" TEXT,
    "host" TEXT,
    "port" INTEGER NOT NULL DEFAULT 5432,
    "database" TEXT,
    "username" TEXT,
    "sslMode" TEXT NOT NULL DEFAULT 'require',
    "encryptedCredentials" TEXT,
    "connectionStatus" TEXT NOT NULL DEFAULT 'UNCONFIGURED',
    "lastTestedAt" TIMESTAMP(3),
    "lastHealthAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TenantDatabaseConfig_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "TenantDatabaseConfig_tenantSlug_key" ON "TenantDatabaseConfig"("tenantSlug");
CREATE INDEX IF NOT EXISTS "TenantDatabaseConfig_dbMode_connectionStatus_idx" ON "TenantDatabaseConfig"("dbMode", "connectionStatus");

CREATE TABLE IF NOT EXISTS "SaasSubscriptionRevenueSchedule" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "orderId" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "customerTenantSlug" TEXT,
    "planId" TEXT NOT NULL,
    "billingCycle" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL DEFAULT 'USD',
    "exchangeRate" DECIMAL(65,30) NOT NULL DEFAULT 1,
    "grossForeignAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalBaseAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "recognizedBaseAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "deferredBaseBalance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "serviceStartDate" TIMESTAMP(3) NOT NULL,
    "serviceEndDate" TIMESTAMP(3) NOT NULL,
    "validityDays" INTEGER NOT NULL DEFAULT 30,
    "collectionJournalId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SaasSubscriptionRevenueSchedule_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SaasSubscriptionRevenueSchedule_orderId_key" ON "SaasSubscriptionRevenueSchedule"("orderId");
CREATE INDEX IF NOT EXISTS "SaasSubscriptionRevenueSchedule_status_serviceEndDate_idx" ON "SaasSubscriptionRevenueSchedule"("status", "serviceEndDate");

CREATE TABLE IF NOT EXISTS "SaasRevenueRecognitionLog" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT 'default',
    "scheduleId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "recognizedDate" TIMESTAMP(3) NOT NULL,
    "amountBase" DECIMAL(65,30) NOT NULL,
    "journalEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SaasRevenueRecognitionLog_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SaasRevenueRecognitionLog_scheduleId_periodCode_key" ON "SaasRevenueRecognitionLog"("scheduleId", "periodCode");
CREATE INDEX IF NOT EXISTS "SaasRevenueRecognitionLog_periodCode_idx" ON "SaasRevenueRecognitionLog"("periodCode");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SaasRevenueRecognitionLog_scheduleId_fkey'
  ) THEN
    ALTER TABLE "SaasRevenueRecognitionLog"
      ADD CONSTRAINT "SaasRevenueRecognitionLog_scheduleId_fkey"
      FOREIGN KEY ("scheduleId") REFERENCES "SaasSubscriptionRevenueSchedule"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "PlatformMasterSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "platformNameAr" TEXT NOT NULL DEFAULT 'منصة إدارة المزارع والوكالات الزراعية الموحدة',
    "platformNameEn" TEXT NOT NULL DEFAULT 'UAS | qat.world',
    "taglineAr" TEXT NOT NULL DEFAULT 'إدارة المزارع والقطفات • الفرز والمبيعات • بوابات العملاء والمحاسبة',
    "taglineEn" TEXT NOT NULL DEFAULT 'Farms & Harvest Cycles • Grading & Sales • Client Portals & ERP',
    "logoLightUrl" TEXT,
    "logoDarkUrl" TEXT,
    "faviconUrl" TEXT,
    "loginBannerUrl" TEXT,
    "primaryColor" TEXT NOT NULL DEFAULT '#059669',
    "secondaryColor" TEXT NOT NULL DEFAULT '#0f172a',
    "accentColor" TEXT NOT NULL DEFAULT '#0284c7',
    "defaultTheme" TEXT NOT NULL DEFAULT 'emerald',
    "supportEmail" TEXT NOT NULL DEFAULT 'support@qat.world',
    "supportPhone" TEXT NOT NULL DEFAULT '',
    "supportWhatsApp" TEXT NOT NULL DEFAULT '',
    "footerLocationAr" TEXT NOT NULL DEFAULT 'الجمهورية اليمنية - صنعاء',
    "footerLocationEn" TEXT NOT NULL DEFAULT 'Sana''a, Republic of Yemen',
    "footerCopyrightAr" TEXT NOT NULL DEFAULT '© 2026 منصة إدارة المزارع والوكالات الزراعية الموحدة (qat.world). جميع الحقوق محفوظة.',
    "footerCopyrightEn" TEXT NOT NULL DEFAULT '© 2026 UAS qat.world. All rights reserved.',
    "legalTermsUrl" TEXT NOT NULL DEFAULT '/terms',
    "privacyPolicyUrl" TEXT NOT NULL DEFAULT '/privacy',
    "enableSovereigntyBadge" BOOLEAN NOT NULL DEFAULT true,
    "sovereigntyBadgeTitleAr" TEXT NOT NULL DEFAULT 'سياسة سيادة البيانات وأمن البنية التحتية',
    "sovereigntyBadgeTitleEn" TEXT NOT NULL DEFAULT 'Data Sovereignty & Infrastructure Security',
    "sovereigntyBadgeTextAr" TEXT NOT NULL DEFAULT 'تُحفظ بيانات المزارع والوكالات والدفاتر المحاسبية ضمن بيئات معزولة مع تشفير النقل والتخزين وسجلات تدقيق كاملة.',
    "sovereigntyBadgeTextEn" TEXT NOT NULL DEFAULT 'Farm and agency accounting ledgers and operational records remain strictly isolated with encrypted storage and full audit trails.',
    "emailRecoveryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "smsRecoveryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "emailHeaderHtml" TEXT NOT NULL DEFAULT '',
    "emailFooterHtml" TEXT NOT NULL DEFAULT '',
    "emailFromNameAr" TEXT NOT NULL DEFAULT 'منصة إدارة المزارع والوكالات الزراعية الموحدة',
    "emailFromNameEn" TEXT NOT NULL DEFAULT 'UAS | qat.world',
    "dataResidencyRegion" TEXT NOT NULL DEFAULT 'YE-SANAA',
    "auditRetentionDays" INTEGER NOT NULL DEFAULT 365,
    "enforceTenantIsolation" BOOLEAN NOT NULL DEFAULT true,
    "allowTenantCustomDomains" BOOLEAN NOT NULL DEFAULT true,
    "metadataJson" TEXT NOT NULL DEFAULT '{}',
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PlatformMasterSettings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CommunicationGatewaySetting" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'PLATFORM',
    "tenantId" TEXT,
    "channel" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'smtp',
    "senderIdentity" TEXT NOT NULL,
    "hostOrUrl" TEXT NOT NULL DEFAULT '',
    "port" INTEGER,
    "username" TEXT NOT NULL DEFAULT '',
    "useTls" BOOLEAN NOT NULL DEFAULT true,
    "configJson" TEXT NOT NULL DEFAULT '{}',
    "secretEncrypted" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastTestAt" TIMESTAMP(3),
    "lastTestStatus" TEXT,
    "lastTestSummary" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CommunicationGatewaySetting_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CommunicationGatewaySetting_scope_channel_isActive_idx" ON "CommunicationGatewaySetting"("scope", "channel", "isActive");
CREATE INDEX IF NOT EXISTS "CommunicationGatewaySetting_tenantId_channel_idx" ON "CommunicationGatewaySetting"("tenantId", "channel");

CREATE TABLE IF NOT EXISTS "EmailTemplate" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'PLATFORM',
    "tenantId" TEXT NOT NULL DEFAULT '',
    "templateKey" TEXT NOT NULL,
    "subjectAr" TEXT NOT NULL,
    "subjectEn" TEXT NOT NULL,
    "bodyHtmlAr" TEXT NOT NULL,
    "bodyHtmlEn" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "EmailTemplate_scope_tenantId_templateKey_key" ON "EmailTemplate"("scope", "tenantId", "templateKey");
CREATE INDEX IF NOT EXISTS "EmailTemplate_scope_isActive_idx" ON "EmailTemplate"("scope", "isActive");

CREATE TABLE IF NOT EXISTS "CmsLandingSection" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT '__platform__',
    "sectionKey" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "title" TEXT NOT NULL DEFAULT '',
    "subtitle" TEXT NOT NULL DEFAULT '',
    "contentJson" TEXT NOT NULL DEFAULT '{}',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isVisible" BOOLEAN NOT NULL DEFAULT true,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CmsLandingSection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CmsLandingSection_tenantSlug_sectionKey_locale_key" ON "CmsLandingSection"("tenantSlug", "sectionKey", "locale");
CREATE INDEX IF NOT EXISTS "CmsLandingSection_tenantSlug_isVisible_sortOrder_idx" ON "CmsLandingSection"("tenantSlug", "isVisible", "sortOrder");

CREATE TABLE IF NOT EXISTS "CmsPolicyPage" (
    "id" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL DEFAULT '__platform__',
    "slug" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "summaryAr" TEXT NOT NULL DEFAULT '',
    "summaryEn" TEXT NOT NULL DEFAULT '',
    "sectionsJson" TEXT NOT NULL DEFAULT '[]',
    "version" TEXT NOT NULL DEFAULT '1.0',
    "effectiveDate" TEXT NOT NULL DEFAULT '2026-01-01',
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CmsPolicyPage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CmsPolicyPage_tenantSlug_slug_key" ON "CmsPolicyPage"("tenantSlug", "slug");
CREATE INDEX IF NOT EXISTS "CmsPolicyPage_tenantSlug_isPublished_idx" ON "CmsPolicyPage"("tenantSlug", "isPublished");

CREATE TABLE IF NOT EXISTS "SystemBroadcast" (
    "id" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "messageAr" TEXT NOT NULL,
    "messageEn" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'info',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "isDismissible" BOOLEAN NOT NULL DEFAULT true,
    "targetScope" TEXT NOT NULL DEFAULT 'all',
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SystemBroadcast_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "SystemBroadcast_isActive_startsAt_idx" ON "SystemBroadcast"("isActive", "startsAt");

CREATE TABLE IF NOT EXISTS "PlatformAuditLog" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorEmail" TEXT NOT NULL,
    "actorUserId" TEXT,
    "actorRole" TEXT NOT NULL DEFAULT 'SUPER_ADMIN',
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "tenantSlug" TEXT,
    "reason" TEXT,
    "details" TEXT NOT NULL DEFAULT '',
    "beforeJson" TEXT,
    "afterJson" TEXT,
    "ipAddress" TEXT,
    "metadataJson" TEXT,
    CONSTRAINT "PlatformAuditLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_createdAt_idx" ON "PlatformAuditLog"("createdAt");
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_tenantSlug_createdAt_idx" ON "PlatformAuditLog"("tenantSlug", "createdAt");
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_action_idx" ON "PlatformAuditLog"("action");

CREATE TABLE IF NOT EXISTS "PlatformGovernanceState" (
    "id" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "recordKey" TEXT NOT NULL,
    "tenantSlug" TEXT,
    "payloadJson" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PlatformGovernanceState_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PlatformGovernanceState_recordType_recordKey_key" ON "PlatformGovernanceState"("recordType", "recordKey");
CREATE INDEX IF NOT EXISTS "PlatformGovernanceState_recordType_tenantSlug_idx" ON "PlatformGovernanceState"("recordType", "tenantSlug");
