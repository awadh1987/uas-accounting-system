-- Phase 1: Financial FK Hardening (ON DELETE RESTRICT) + Double-Entry & Audit Immutability Triggers
-- Idempotent PostgreSQL migration for uas-qat (safe to apply to uas_qat_prod and all tenant DBs).

-- ---------------------------------------------------------------------------
-- 1. Replace core financial / inventory / harvest / payroll / portal-receipt
--    FOREIGN KEY constraints from ON DELETE CASCADE to ON DELETE RESTRICT
--    (and Attachment.journalEntryId to ON DELETE SET NULL).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      ('JournalEntryLine',        'journalEntryId', 'JournalEntry',        'id', 'RESTRICT', 'JournalEntryLine_journalEntryId_fkey'),
      ('Attachment',              'journalEntryId', 'JournalEntry',        'id', 'SET NULL', 'Attachment_journalEntryId_fkey'),
      ('ProjectAcquisitionCycle', 'projectId',      'Project',             'id', 'RESTRICT', 'ProjectAcquisitionCycle_projectId_fkey'),
      ('SubProject',              'projectId',      'Project',             'id', 'RESTRICT', 'SubProject_projectId_fkey'),
      ('HarvestCycle',            'projectId',      'Project',             'id', 'RESTRICT', 'HarvestCycle_projectId_fkey'),
      ('PurchaseOrderItem',       'purchaseOrderId','PurchaseOrder',       'id', 'RESTRICT', 'PurchaseOrderItem_purchaseOrderId_fkey'),
      ('GoodsReceipt',            'purchaseOrderId','PurchaseOrder',       'id', 'RESTRICT', 'GoodsReceipt_purchaseOrderId_fkey'),
      ('VendorBillItem',          'billId',         'VendorBill',          'id', 'RESTRICT', 'VendorBillItem_billId_fkey'),
      ('SalesInvoiceItem',        'invoiceId',      'SalesInvoice',        'id', 'RESTRICT', 'SalesInvoiceItem_invoiceId_fkey'),
      ('InventoryLot',            'projectId',      'Project',             'id', 'RESTRICT', 'InventoryLot_projectId_fkey'),
      ('HarvestInventoryBatch',   'projectId',      'Project',             'id', 'RESTRICT', 'HarvestInventoryBatch_projectId_fkey'),
      ('OperatingExpense',        'projectId',      'Project',             'id', 'RESTRICT', 'OperatingExpense_projectId_fkey'),
      ('WorkerWageEntry',         'workerId',       'Worker',              'id', 'RESTRICT', 'WorkerWageEntry_workerId_fkey'),
      ('WorkerWageEntry',         'projectId',      'Project',             'id', 'RESTRICT', 'WorkerWageEntry_projectId_fkey'),
      ('SaleTransaction',         'projectId',      'Project',             'id', 'RESTRICT', 'SaleTransaction_projectId_fkey'),
      ('SaleTransaction',         'customerId',     'Customer',            'id', 'RESTRICT', 'SaleTransaction_customerId_fkey'),
      ('StockBalance',            'itemId',         'InventoryItem',       'id', 'RESTRICT', 'StockBalance_itemId_fkey'),
      ('StockBalance',            'warehouseId',    'Warehouse',           'id', 'RESTRICT', 'StockBalance_warehouseId_fkey'),
      ('StockMovement',           'itemId',         'InventoryItem',       'id', 'RESTRICT', 'StockMovement_itemId_fkey'),
      ('TaxRate',                 'taxCodeId',      'TaxCode',             'id', 'RESTRICT', 'TaxRate_taxCodeId_fkey'),
      ('ClientGoodsRequest',      'clientAccountId','ClientPortalAccount', 'id', 'RESTRICT', 'ClientGoodsRequest_clientAccountId_fkey'),
      ('ClientGoodsRequestLine',  'requestId',      'ClientGoodsRequest',  'id', 'RESTRICT', 'ClientGoodsRequestLine_requestId_fkey'),
      ('ClientPaymentReceipt',    'clientAccountId','ClientPortalAccount', 'id', 'RESTRICT', 'ClientPaymentReceipt_clientAccountId_fkey')
    ) AS t(tbl, col, ref_tbl, ref_col, del_rule, con_name)
  LOOP
    IF to_regclass('public.' || quote_ident(rec.tbl)) IS NOT NULL
       AND to_regclass('public.' || quote_ident(rec.ref_tbl)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I', rec.tbl, rec.con_name);
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(%I) ON UPDATE CASCADE ON DELETE %s',
        rec.tbl, rec.con_name, rec.col, rec.ref_tbl, rec.ref_col, rec.del_rule
      );
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. JournalEntry Immutability Trigger
--    Blocks DELETE of POSTED entries and blocks edits to posted financial
--    fields, while permitting:
--      - Reversal metadata: isReversed, reversedByEntryId, status POSTED->REVERSED,
--        documentStatus POSTED->REVERSED, revisionNumber, updatedAt
--      - One-time sourceId linking (NULL/empty -> non-empty)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.uas_enforce_journal_entry_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'POSTED' THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot delete POSTED JournalEntry % (%)', OLD."entryNumber", OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'POSTED' THEN
    -- Block status changes other than POSTED -> POSTED or POSTED -> REVERSED
    IF NEW.status NOT IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot transition POSTED JournalEntry % to status %', OLD."entryNumber", NEW.status;
    END IF;

    IF NEW."documentStatus" IS DISTINCT FROM OLD."documentStatus"
       AND NEW."documentStatus" NOT IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot transition POSTED JournalEntry % documentStatus to %', OLD."entryNumber", NEW."documentStatus";
    END IF;

    -- Block edits to core immutable header fields
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW."entryNumber" IS DISTINCT FROM OLD."entryNumber"
       OR NEW.date IS DISTINCT FROM OLD.date
       OR NEW.reference IS DISTINCT FROM OLD.reference
       OR NEW."narrationAr" IS DISTINCT FROM OLD."narrationAr"
       OR NEW."narrationEn" IS DISTINCT FROM OLD."narrationEn"
       OR NEW."sourceType" IS DISTINCT FROM OLD."sourceType"
       OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
       OR NEW."subProjectId" IS DISTINCT FROM OLD."subProjectId"
       OR NEW."entryType" IS DISTINCT FROM OLD."entryType"
       OR NEW."fiscalYearId" IS DISTINCT FROM OLD."fiscalYearId"
       OR NEW."createdById" IS DISTINCT FROM OLD."createdById" THEN
      RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot mutate financial header fields of POSTED JournalEntry %', OLD."entryNumber";
    END IF;

    -- Permit only one-time sourceId linking when previously NULL or empty
    IF NEW."sourceId" IS DISTINCT FROM OLD."sourceId" THEN
      IF NOT (OLD."sourceId" IS NULL OR OLD."sourceId" = '') OR NEW."sourceId" IS NULL OR NEW."sourceId" = '' THEN
        RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot overwrite sourceId of POSTED JournalEntry %', OLD."entryNumber";
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_uas_journal_entry_immutability ON public."JournalEntry";
CREATE TRIGGER trg_uas_journal_entry_immutability
  BEFORE UPDATE OR DELETE ON public."JournalEntry"
  FOR EACH ROW
  EXECUTE FUNCTION public.uas_enforce_journal_entry_immutability();

-- ---------------------------------------------------------------------------
-- 3. JournalEntryLine Immutability Trigger (UPDATE/DELETE when parent POSTED)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.uas_enforce_journal_line_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_status TEXT;
  v_entry_no TEXT;
BEGIN
  SELECT status, "entryNumber" INTO v_status, v_entry_no
  FROM public."JournalEntry"
  WHERE id = OLD."journalEntryId";

  IF v_status = 'POSTED' THEN
    RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Cannot % line % on POSTED JournalEntry %', TG_OP, OLD.id, v_entry_no;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_uas_journal_line_immutability ON public."JournalEntryLine";
CREATE TRIGGER trg_uas_journal_line_immutability
  BEFORE UPDATE OR DELETE ON public."JournalEntryLine"
  FOR EACH ROW
  EXECUTE FUNCTION public.uas_enforce_journal_line_immutability();

-- ---------------------------------------------------------------------------
-- 4. Deferred Double-Entry Balance Constraint Triggers
--    Enforces ABS(SUM(debitBase) - SUM(creditBase)) <= 0.0001 and >= 2 lines
--    whenever a JournalEntry has status = 'POSTED' at transaction COMMIT.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.uas_check_journal_entry_balanced()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_je_id TEXT;
  v_status TEXT;
  v_entry_no TEXT;
  v_count INT;
  v_dr NUMERIC(24,6);
  v_cr NUMERIC(24,6);
BEGIN
  IF TG_TABLE_NAME = 'JournalEntry' THEN
    v_je_id := NEW.id;
  ELSE
    v_je_id := COALESCE(NEW."journalEntryId", OLD."journalEntryId");
  END IF;

  IF v_je_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT status, "entryNumber" INTO v_status, v_entry_no
  FROM public."JournalEntry"
  WHERE id = v_je_id;

  IF v_status IS DISTINCT FROM 'POSTED' THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(*), COALESCE(SUM("debitBase"), 0), COALESCE(SUM("creditBase"), 0)
    INTO v_count, v_dr, v_cr
  FROM public."JournalEntryLine"
  WHERE "journalEntryId" = v_je_id;

  IF v_count < 2 THEN
    RAISE EXCEPTION 'DB_DOUBLE_ENTRY_IMBALANCE: POSTED JournalEntry % (%) must have at least 2 lines (found %)', v_entry_no, v_je_id, v_count;
  END IF;

  IF ABS(v_dr - v_cr) > 0.0001 THEN
    RAISE EXCEPTION 'DB_DOUBLE_ENTRY_IMBALANCE: POSTED JournalEntry % (%) is unbalanced (debitBase=%, creditBase=%, diff=%)', v_entry_no, v_je_id, v_dr, v_cr, (v_dr - v_cr);
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_uas_je_balance_check ON public."JournalEntry";
CREATE CONSTRAINT TRIGGER trg_uas_je_balance_check
  AFTER INSERT OR UPDATE ON public."JournalEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.uas_check_journal_entry_balanced();

DROP TRIGGER IF EXISTS trg_uas_jel_balance_check ON public."JournalEntryLine";
CREATE CONSTRAINT TRIGGER trg_uas_jel_balance_check
  AFTER INSERT OR UPDATE OR DELETE ON public."JournalEntryLine"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.uas_check_journal_entry_balanced();

-- ---------------------------------------------------------------------------
-- 5. Audit Trail Immutability Triggers (append-only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.uas_enforce_audit_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'DB_IMMUTABILITY_VIOLATION: Table % is append-only; % is prohibited', TG_TABLE_NAME, TG_OP;
END;
$$;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['AuditLog', 'ImmutableAuditLog', 'PlatformAuditLog']
  LOOP
    IF to_regclass('public.' || quote_ident(tbl)) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_uas_audit_immutability ON public.%I', tbl);
      EXECUTE format(
        'CREATE TRIGGER trg_uas_audit_immutability BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.uas_enforce_audit_immutability()',
        tbl
      );
    END IF;
  END LOOP;
END $$;
