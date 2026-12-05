-- Boutique Operational Integration: Reconciled Authoritative Catalog, Branch Inventory Ledger,
-- Public Pickup Orders, Combined & Standalone Retail Checkout, and Serialized Gift Vouchers.
-- Safely reconciles pre-existing 2026-11-18 boutique_* schema on live DB or initializes cleanly from scratch.

BEGIN;

CREATE SCHEMA IF NOT EXISTS boutique_private;
REVOKE ALL ON SCHEMA boutique_private FROM PUBLIC, anon, authenticated;

-- ─── 0. RETIRE UNBACKED LEGACY 2026-11-18 CLIENT RPCs ─────────────────────────
DROP FUNCTION IF EXISTS public.crm_adjust_boutique_stock(text, uuid, integer, uuid);
DROP FUNCTION IF EXISTS public.crm_create_boutique_order(uuid, jsonb, text, text, uuid, uuid, text, text, boolean);
DROP FUNCTION IF EXISTS public.crm_issue_gift_voucher(text, uuid, text, text, text, text, uuid, text);
DROP FUNCTION IF EXISTS public.crm_redeem_gift_voucher(text, numeric, uuid);

-- ─── 1. TABLE: boutique_products ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.boutique_products (
  id               UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  sku              TEXT          NOT NULL UNIQUE,
  name             TEXT          NOT NULL,
  subtitle         TEXT          NULL DEFAULT '',
  category         TEXT          NOT NULL DEFAULT 'Oils',
  sku_type         TEXT          NOT NULL DEFAULT 'retail',
  format_volume    TEXT          NULL DEFAULT '',
  retail_price     NUMERIC(10,2) NOT NULL CHECK (retail_price >= 0),
  badge            TEXT          NULL,
  image_url        TEXT          NULL,
  is_active        BOOLEAN       NOT NULL DEFAULT true,
  track_inventory  BOOLEAN       NOT NULL DEFAULT true,
  storefront_order INTEGER       NOT NULL DEFAULT 100,
  metadata         JSONB         NOT NULL DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now()
);

ALTER TABLE public.boutique_products
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS subtitle TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'Oils',
  ADD COLUMN IF NOT EXISTS sku_type TEXT NOT NULL DEFAULT 'retail',
  ADD COLUMN IF NOT EXISTS format_volume TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS badge TEXT,
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS track_inventory BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS storefront_order INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.boutique_products'::regclass AND conname = 'boutique_products_sku_key'
  ) THEN
    ALTER TABLE public.boutique_products ADD CONSTRAINT boutique_products_sku_key UNIQUE (sku);
  END IF;
END $$;

-- Ensure canonical SKUs from src/lib/public/boutique-catalog.ts exist and sync wellness kits
INSERT INTO public.boutique_products (
  sku, name, subtitle, category, sku_type, format_volume, retail_price, badge, track_inventory, is_active, storefront_order
) VALUES
  ('ginger-oil', 'Ginger Oil', 'Warming Botanical Relief', 'Oils', 'retail', '100 ml Bottle', 300.00, 'Best Seller', true, true, 10),
  ('borneol-oil', 'Borneol Oil', 'Cooling Camphorated Aromatic Oil', 'Oils', 'retail', '100 ml Bottle', 300.00, 'Therapist Pick', true, true, 20),
  ('linen-spray', 'Linen Spray', 'Soothing Botanical Room & Pillow Mist', 'Sprays', 'retail', '100 ml Mist', 250.00, NULL, true, true, 30),
  ('gift-certificate', 'Gift Certificate', 'Give the Gift of Deep Calm', 'Gift Cards', 'voucher', 'Virtual or Printed Envelope', 500.00, 'Instant or Printed', false, true, 40),
  ('calm-evening-duo', 'Calm Evening Duo', 'Ginger Oil + Linen Spray Ritual Set', 'Wellness Kits', 'kit', 'Gift-Boxed Duo', 520.00, 'Save ₱30', true, true, 50),
  ('sanctuary-body-trilogy', 'Sanctuary Body Trilogy', 'Ginger Oil, Borneol Oil & Linen Spray', 'Wellness Kits', 'kit', 'Complete 3-Piece Set', 790.00, 'Save ₱60 · Best Value', true, true, 60)
ON CONFLICT (sku) DO NOTHING;

-- Synchronize kits if they were previously left inactive/typed as retail during 2026-11-18 prototype seeding
UPDATE public.boutique_products
SET sku_type = 'kit',
    is_active = true,
    track_inventory = true,
    updated_at = now()
WHERE sku IN ('calm-evening-duo', 'sanctuary-body-trilogy');

-- Ensure gift-denominations table exists on clean local DBs too
CREATE TABLE IF NOT EXISTS public.boutique_gift_denominations (
  option_key          TEXT          PRIMARY KEY,
  published_label     TEXT          NOT NULL,
  denomination        NUMERIC(10,2) NOT NULL CHECK (denomination > 0),
  delivery_format     TEXT          NOT NULL,
  is_issuance_enabled BOOLEAN       NOT NULL DEFAULT true,
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT now()
);

INSERT INTO public.boutique_gift_denominations (option_key, published_label, denomination, delivery_format, is_issuance_enabled) VALUES
  ('gc-500-virtual', '₱500 · Virtual E-Card', 500.00, 'Virtual E-Card', true),
  ('gc-1000-virtual', '₱1,000 · Virtual E-Card', 1000.00, 'Virtual E-Card', true),
  ('gc-1500-physical', '₱1,500 · Physical Spa Envelope', 1500.00, 'Physical In-Spa Card', true),
  ('gc-2500-physical', '₱2,500 · Physical Spa Envelope', 2500.00, 'Physical In-Spa Card', true)
ON CONFLICT (option_key) DO NOTHING;

-- ─── 2. TABLE: boutique_branch_inventory ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.boutique_branch_inventory (
  id                  UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id           UUID          NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  product_id          UUID          NOT NULL REFERENCES public.boutique_products(id) ON DELETE CASCADE,
  sku                 TEXT          REFERENCES public.boutique_products(sku) ON DELETE CASCADE,
  is_assigned         BOOLEAN       NOT NULL DEFAULT true,
  is_available        BOOLEAN       NOT NULL DEFAULT true,
  price_override      NUMERIC(10,2) NULL CHECK (price_override IS NULL OR price_override >= 0),
  stock_on_hand       INTEGER       NOT NULL DEFAULT 0 CHECK (stock_on_hand >= 0),
  on_hand             INTEGER       NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved            INTEGER       NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  low_stock_threshold INTEGER       NOT NULL DEFAULT 5,
  updated_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  UNIQUE (branch_id, product_id)
);

ALTER TABLE public.boutique_branch_inventory
  ADD COLUMN IF NOT EXISTS sku TEXT,
  ADD COLUMN IF NOT EXISTS is_available BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS on_hand INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reserved INTEGER NOT NULL DEFAULT 0;

-- Backfill SKU + availability from existing product_id rows
UPDATE public.boutique_branch_inventory bi
SET sku = p.sku,
    is_available = COALESCE(bi.is_assigned, true)
FROM public.boutique_products p
WHERE p.id = bi.product_id
  AND (bi.sku IS DISTINCT FROM p.sku OR bi.is_available IS DISTINCT FROM COALESCE(bi.is_assigned, true));

-- Remove prototype 2026-11-18 fabricated stock of 20 (since 0 orders exist) so opening inventory starts honestly at 0
UPDATE public.boutique_branch_inventory
SET stock_on_hand = 0,
    on_hand = 0,
    reserved = 0,
    updated_at = now()
WHERE NOT EXISTS (SELECT 1 FROM public.boutique_orders);

-- Ensure active branches have 0-initialized inventory rows for all physical SKUs
INSERT INTO public.boutique_branch_inventory (
  branch_id, product_id, sku, is_assigned, is_available, stock_on_hand, on_hand, reserved
)
SELECT b.id, p.id, p.sku, true, true, 0, 0, 0
FROM public.branches b
CROSS JOIN public.boutique_products p
WHERE b.is_active = true
  AND p.track_inventory = true
ON CONFLICT (branch_id, product_id) DO NOTHING;

-- Delete non-tracked voucher rows from physical branch inventory (vouchers are serialized ledger items)
DELETE FROM public.boutique_branch_inventory bi
USING public.boutique_products p
WHERE p.id = bi.product_id
  AND p.track_inventory = false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.boutique_branch_inventory'::regclass AND conname = 'boutique_branch_inventory_branch_sku_key'
  ) THEN
    ALTER TABLE public.boutique_branch_inventory ADD CONSTRAINT boutique_branch_inventory_branch_sku_key UNIQUE (branch_id, sku);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.boutique_branch_inventory'::regclass AND conname = 'check_boutique_reserved_lte_on_hand'
  ) THEN
    ALTER TABLE public.boutique_branch_inventory ADD CONSTRAINT check_boutique_reserved_lte_on_hand CHECK (on_hand >= 0 AND reserved >= 0 AND reserved <= on_hand);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_boutique_branch_inventory_sku
  ON public.boutique_branch_inventory (sku);

-- Keep legacy stock_on_hand & is_assigned columns aligned with on_hand & is_available
CREATE OR REPLACE FUNCTION boutique_private.sync_inventory_compat_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.stock_on_hand := NEW.on_hand;
  NEW.is_assigned := NEW.is_available;
  IF NEW.sku IS NULL AND NEW.product_id IS NOT NULL THEN
    SELECT sku INTO NEW.sku FROM public.boutique_products WHERE id = NEW.product_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION boutique_private.sync_inventory_compat_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sync_boutique_inventory_compat ON public.boutique_branch_inventory;
CREATE TRIGGER trg_sync_boutique_inventory_compat
  BEFORE INSERT OR UPDATE ON public.boutique_branch_inventory
  FOR EACH ROW EXECUTE FUNCTION boutique_private.sync_inventory_compat_columns();

-- ─── 3. TABLE: boutique_orders ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.boutique_orders (
  id                       UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number             TEXT          NOT NULL UNIQUE,
  branch_id                UUID          NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  source                   TEXT          NOT NULL DEFAULT 'crm_pos',
  customer_id              UUID          NULL REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name            TEXT          NULL DEFAULT 'Walk-in Guest',
  customer_phone           TEXT          NULL,
  normalized_phone         TEXT          NULL,
  customer_notes           TEXT          NULL,
  booking_id               UUID          NULL,
  status                   TEXT          NOT NULL DEFAULT 'pending_pickup',
  payment_status           TEXT          NOT NULL DEFAULT 'unpaid',
  payment_method           TEXT          NULL,
  payment_reference        TEXT          NULL,
  subtotal                 NUMERIC(10,2) NOT NULL DEFAULT 0,
  subtotal_amount          NUMERIC(10,2) NOT NULL DEFAULT 0,
  discount_amount          NUMERIC(10,2) NOT NULL DEFAULT 0,
  voucher_discount_amount  NUMERIC(10,2) NOT NULL DEFAULT 0,
  total_amount             NUMERIC(10,2) NOT NULL DEFAULT 0,
  amount_paid              NUMERIC(10,2) NOT NULL DEFAULT 0,
  booking_order_id         UUID          NULL REFERENCES public.booking_orders(id) ON DELETE RESTRICT,
  financial_transaction_id UUID          NULL REFERENCES public.financial_transactions(id) ON DELETE RESTRICT,
  reserved_until           TIMESTAMPTZ   NULL,
  idempotency_key          TEXT          NULL UNIQUE,
  created_by               UUID          NULL,
  paid_at                  TIMESTAMPTZ   NULL,
  completed_at             TIMESTAMPTZ   NULL,
  fulfilled_by             UUID          NULL REFERENCES public.staff(id) ON DELETE SET NULL,
  fulfilled_at             TIMESTAMPTZ   NULL,
  cancelled_by             UUID          NULL REFERENCES public.staff(id) ON DELETE SET NULL,
  cancelled_at             TIMESTAMPTZ   NULL,
  cancellation_reason      TEXT          NULL,
  refunded_by              UUID          NULL REFERENCES public.staff(id) ON DELETE SET NULL,
  refunded_at              TIMESTAMPTZ   NULL,
  refund_reason            TEXT          NULL,
  refund_transaction_id    UUID          NULL REFERENCES public.financial_transactions(id) ON DELETE RESTRICT,
  created_at               TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ   NOT NULL DEFAULT now()
);

ALTER TABLE public.boutique_orders
  ADD COLUMN IF NOT EXISTS normalized_phone TEXT,
  ADD COLUMN IF NOT EXISTS customer_notes TEXT,
  ADD COLUMN IF NOT EXISTS subtotal_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS voucher_discount_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS booking_order_id UUID REFERENCES public.booking_orders(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS financial_transaction_id UUID REFERENCES public.financial_transactions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reserved_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS fulfilled_by UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS fulfilled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
  ADD COLUMN IF NOT EXISTS refunded_by UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refund_reason TEXT,
  ADD COLUMN IF NOT EXISTS refund_transaction_id UUID REFERENCES public.financial_transactions(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_boutique_orders_idempotency
  ON public.boutique_orders (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_boutique_orders_branch_created
  ON public.boutique_orders (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_boutique_orders_phone
  ON public.boutique_orders (branch_id, normalized_phone)
  WHERE normalized_phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_boutique_orders_booking_order
  ON public.boutique_orders (booking_order_id)
  WHERE booking_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_boutique_orders_unpaid_reserved
  ON public.boutique_orders (branch_id, reserved_until)
  WHERE payment_status = 'unpaid' AND status IN ('pending_pickup', 'ready_for_pickup');

-- ─── 4. TABLE: boutique_order_items ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.boutique_order_items (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_order_id     UUID          NOT NULL REFERENCES public.boutique_orders(id) ON DELETE CASCADE,
  product_id            UUID          NOT NULL REFERENCES public.boutique_products(id) ON DELETE RESTRICT,
  sku_snapshot          TEXT          NOT NULL,
  product_name_snapshot TEXT          NOT NULL,
  sku                   TEXT          NULL REFERENCES public.boutique_products(sku) ON DELETE RESTRICT,
  product_name          TEXT          NULL,
  sku_type              TEXT          NOT NULL DEFAULT 'retail',
  option_key            TEXT          NULL,
  quantity              INTEGER       NOT NULL CHECK (quantity > 0),
  unit_price            NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0),
  line_total            NUMERIC(10,2) NOT NULL CHECK (line_total >= 0),
  track_inventory       BOOLEAN       NOT NULL DEFAULT true,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now()
);

ALTER TABLE public.boutique_order_items
  ADD COLUMN IF NOT EXISTS sku TEXT REFERENCES public.boutique_products(sku) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS product_name TEXT,
  ADD COLUMN IF NOT EXISTS sku_type TEXT NOT NULL DEFAULT 'retail',
  ADD COLUMN IF NOT EXISTS option_key TEXT,
  ADD COLUMN IF NOT EXISTS track_inventory BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_boutique_order_items_order
  ON public.boutique_order_items (boutique_order_id);

-- ─── 5. TABLE: boutique_stock_movements ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.boutique_stock_movements (
  id                       UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id                UUID        NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  product_id               UUID        NULL REFERENCES public.boutique_products(id) ON DELETE RESTRICT,
  sku                      TEXT        NOT NULL REFERENCES public.boutique_products(sku) ON DELETE RESTRICT,
  movement_type            TEXT        NOT NULL CHECK (movement_type IN (
                                         'opening_count',
                                         'restock',
                                         'online_reserve',
                                         'online_release',
                                         'sale_deduction',
                                         'transfer_out',
                                         'transfer_in',
                                         'refund_restore',
                                         'adjustment'
                                       )),
  delta_on_hand            INTEGER     NOT NULL DEFAULT 0,
  delta_reserved           INTEGER     NOT NULL DEFAULT 0,
  balance_on_hand          INTEGER     NOT NULL CHECK (balance_on_hand >= 0),
  balance_reserved         INTEGER     NOT NULL CHECK (balance_reserved >= 0 AND balance_reserved <= balance_on_hand),
  boutique_order_id        UUID        NULL REFERENCES public.boutique_orders(id) ON DELETE RESTRICT,
  booking_order_id         UUID        NULL REFERENCES public.booking_orders(id) ON DELETE RESTRICT,
  financial_transaction_id UUID        NULL REFERENCES public.financial_transactions(id) ON DELETE RESTRICT,
  reason                   TEXT        NULL,
  idempotency_key          TEXT        NULL UNIQUE,
  created_by               UUID        NULL REFERENCES public.staff(id) ON DELETE SET NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_boutique_stock_movements_branch_sku
  ON public.boutique_stock_movements (branch_id, sku, created_at DESC);

-- ─── 6. TABLE: boutique_gift_vouchers & redemptions ──────────────────────────
CREATE TABLE IF NOT EXISTS public.boutique_gift_vouchers (
  id                      UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_code            TEXT          NOT NULL UNIQUE,
  option_key              TEXT          NOT NULL REFERENCES public.boutique_gift_denominations(option_key),
  delivery_format         TEXT          NOT NULL DEFAULT 'Virtual E-Card',
  branch_id               UUID          NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  recipient_name          TEXT          NULL,
  recipient_phone         TEXT          NULL,
  purchaser_name          TEXT          NULL,
  purchaser_customer_id   UUID          NULL REFERENCES public.customers(id) ON DELETE SET NULL,
  initial_value           NUMERIC(10,2) NOT NULL CHECK (initial_value > 0),
  initial_amount          NUMERIC(10,2) NULL,
  remaining_balance       NUMERIC(10,2) NOT NULL CHECK (remaining_balance >= 0),
  payment_method          TEXT          NULL,
  payment_reference       TEXT          NULL,
  status                  TEXT          NOT NULL DEFAULT 'active',
  issuance_transaction_id UUID          NULL REFERENCES public.financial_transactions(id) ON DELETE RESTRICT,
  idempotency_key         TEXT          NULL UNIQUE,
  issued_by               UUID          NULL,
  issued_at               TIMESTAMPTZ   NOT NULL DEFAULT now(),
  redeemed_at             TIMESTAMPTZ   NULL,
  redeemed_by             UUID          NULL,
  redeemed_booking_id     UUID          NULL,
  expires_at              TIMESTAMPTZ   NULL,
  notes                   TEXT          NULL
);

ALTER TABLE public.boutique_gift_vouchers
  ADD COLUMN IF NOT EXISTS initial_amount NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS purchaser_name TEXT,
  ADD COLUMN IF NOT EXISTS issuance_transaction_id UUID REFERENCES public.financial_transactions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_boutique_vouchers_idempotency
  ON public.boutique_gift_vouchers (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_boutique_vouchers_branch
  ON public.boutique_gift_vouchers (branch_id, issued_at DESC);

CREATE TABLE IF NOT EXISTS public.boutique_voucher_redemptions (
  id                UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_id        UUID          NOT NULL REFERENCES public.boutique_gift_vouchers(id) ON DELETE RESTRICT,
  branch_id         UUID          NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  boutique_order_id UUID          NULL REFERENCES public.boutique_orders(id) ON DELETE RESTRICT,
  booking_order_id  UUID          NULL REFERENCES public.booking_orders(id) ON DELETE RESTRICT,
  redeemed_amount   NUMERIC(10,2) NOT NULL CHECK (redeemed_amount > 0),
  balance_after     NUMERIC(10,2) NOT NULL CHECK (balance_after >= 0),
  idempotency_key   TEXT          NOT NULL UNIQUE,
  redeemed_by       UUID          NULL REFERENCES public.staff(id) ON DELETE SET NULL,
  redeemed_at       TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- ─── 7. RLS LOCKDOWN & SCOPED STAFF READ POLICIES ────────────────────────────
ALTER TABLE public.boutique_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boutique_branch_inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boutique_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boutique_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boutique_stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boutique_gift_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boutique_voucher_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boutique_gift_denominations ENABLE ROW LEVEL SECURITY;

-- Drop legacy permissive policies from 2026-11-18
DROP POLICY IF EXISTS "Allow auth all boutique_branch_inventory" ON public.boutique_branch_inventory;
DROP POLICY IF EXISTS "Allow auth all boutique_gift_denominations" ON public.boutique_gift_denominations;
DROP POLICY IF EXISTS "Allow public read boutique_gift_denominations" ON public.boutique_gift_denominations;
DROP POLICY IF EXISTS "Allow auth all boutique_gift_vouchers" ON public.boutique_gift_vouchers;
DROP POLICY IF EXISTS "Allow auth all boutique_order_items" ON public.boutique_order_items;
DROP POLICY IF EXISTS "Allow auth all boutique_orders" ON public.boutique_orders;
DROP POLICY IF EXISTS "Allow auth write boutique_products" ON public.boutique_products;
DROP POLICY IF EXISTS "Allow authenticated delete on boutique_products" ON public.boutique_products;
DROP POLICY IF EXISTS "Allow public read boutique_products" ON public.boutique_products;

REVOKE ALL ON public.boutique_products FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.boutique_branch_inventory FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.boutique_orders FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.boutique_order_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.boutique_stock_movements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.boutique_gift_vouchers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.boutique_voucher_redemptions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.boutique_gift_denominations FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.boutique_products TO authenticated;
GRANT SELECT ON public.boutique_gift_denominations TO authenticated;
GRANT SELECT ON public.boutique_branch_inventory TO authenticated;
GRANT SELECT ON public.boutique_orders TO authenticated;
GRANT SELECT ON public.boutique_order_items TO authenticated;
GRANT SELECT ON public.boutique_stock_movements TO authenticated;
GRANT SELECT ON public.boutique_gift_vouchers TO authenticated;
GRANT SELECT ON public.boutique_voucher_redemptions TO authenticated;

DROP POLICY IF EXISTS boutique_products_staff_select ON public.boutique_products;
CREATE POLICY boutique_products_staff_select ON public.boutique_products
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.auth_user_id = auth.uid()
        AND s.is_active = true
        AND s.system_role IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff')
    )
  );

DROP POLICY IF EXISTS boutique_gift_denominations_staff_select ON public.boutique_gift_denominations;
CREATE POLICY boutique_gift_denominations_staff_select ON public.boutique_gift_denominations
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.auth_user_id = auth.uid()
        AND s.is_active = true
        AND s.system_role IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff')
    )
  );

DROP POLICY IF EXISTS boutique_branch_inventory_staff_select ON public.boutique_branch_inventory;
CREATE POLICY boutique_branch_inventory_staff_select ON public.boutique_branch_inventory
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.auth_user_id = auth.uid()
        AND s.is_active = true
        AND s.system_role IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff')
        AND (s.system_role = 'owner' OR s.branch_id = boutique_branch_inventory.branch_id)
    )
  );

DROP POLICY IF EXISTS boutique_orders_staff_select ON public.boutique_orders;
CREATE POLICY boutique_orders_staff_select ON public.boutique_orders
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.auth_user_id = auth.uid()
        AND s.is_active = true
        AND s.system_role IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff')
        AND (s.system_role = 'owner' OR s.branch_id = boutique_orders.branch_id)
    )
  );

DROP POLICY IF EXISTS boutique_order_items_staff_select ON public.boutique_order_items;
CREATE POLICY boutique_order_items_staff_select ON public.boutique_order_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.boutique_orders bo
      JOIN public.staff s ON s.auth_user_id = auth.uid()
      WHERE bo.id = boutique_order_items.boutique_order_id
        AND s.is_active = true
        AND s.system_role IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff')
        AND (s.system_role = 'owner' OR s.branch_id = bo.branch_id)
    )
  );

DROP POLICY IF EXISTS boutique_stock_movements_staff_select ON public.boutique_stock_movements;
CREATE POLICY boutique_stock_movements_staff_select ON public.boutique_stock_movements
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.auth_user_id = auth.uid()
        AND s.is_active = true
        AND s.system_role IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff')
        AND (s.system_role = 'owner' OR s.branch_id = boutique_stock_movements.branch_id)
    )
  );

DROP POLICY IF EXISTS boutique_gift_vouchers_staff_select ON public.boutique_gift_vouchers;
CREATE POLICY boutique_gift_vouchers_staff_select ON public.boutique_gift_vouchers
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.auth_user_id = auth.uid()
        AND s.is_active = true
        AND s.system_role IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff')
        AND (s.system_role = 'owner' OR s.branch_id = boutique_gift_vouchers.branch_id)
    )
  );

DROP POLICY IF EXISTS boutique_voucher_redemptions_staff_select ON public.boutique_voucher_redemptions;
CREATE POLICY boutique_voucher_redemptions_staff_select ON public.boutique_voucher_redemptions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.staff s
      WHERE s.auth_user_id = auth.uid()
        AND s.is_active = true
        AND s.system_role IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff')
        AND (s.system_role = 'owner' OR s.branch_id = boutique_voucher_redemptions.branch_id)
    )
  );

-- ─── 8. PRIVATE HELPERS ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION boutique_private.require_staff(
  p_branch_id uuid DEFAULT NULL,
  p_owner_only boolean DEFAULT false
) RETURNS public.staff
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Authentication required.';
  END IF;

  SELECT * INTO v_staff
  FROM public.staff
  WHERE auth_user_id = auth.uid()
    AND is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'STAFF_UNAUTHORIZED: Active staff account required.';
  END IF;

  IF p_owner_only THEN
    IF v_staff.system_role <> 'owner' THEN
      RAISE EXCEPTION 'OWNER_ONLY: Only owner may approve Boutique catalog changes.';
    END IF;
    RETURN v_staff;
  END IF;

  IF v_staff.system_role NOT IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff') THEN
    RAISE EXCEPTION 'BOUTIQUE_ROLE_UNAUTHORIZED: Role % cannot operate Boutique.', v_staff.system_role;
  END IF;

  IF p_branch_id IS NOT NULL AND v_staff.system_role <> 'owner' AND v_staff.branch_id IS DISTINCT FROM p_branch_id THEN
    RAISE EXCEPTION 'BRANCH_UNAUTHORIZED: Staff belongs to another branch.';
  END IF;

  RETURN v_staff;
END;
$$;
REVOKE ALL ON FUNCTION boutique_private.require_staff(uuid, boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION boutique_private.generate_order_number()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN 'CRD-BTQ-' || to_char((now() AT TIME ZONE 'Asia/Manila'), 'YYYYMMDD') || '-' ||
         upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
END;
$$;
REVOKE ALL ON FUNCTION boutique_private.generate_order_number() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION boutique_private.resolve_gift_option_price(p_option_key text)
RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_price NUMERIC;
BEGIN
  SELECT denomination INTO v_price
  FROM public.boutique_gift_denominations
  WHERE option_key = p_option_key
    AND is_issuance_enabled = true;

  IF FOUND THEN
    RETURN v_price;
  END IF;

  RETURN CASE p_option_key
    WHEN 'gc-500-virtual' THEN 500.00
    WHEN 'gc-1000-virtual' THEN 1000.00
    WHEN 'gc-1500-physical' THEN 1500.00
    WHEN 'gc-2500-physical' THEN 2500.00
    ELSE NULL
  END;
END;
$$;
REVOKE ALL ON FUNCTION boutique_private.resolve_gift_option_price(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION boutique_private.release_expired_orders(p_branch_id uuid DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ord public.boutique_orders;
  v_item RECORD;
  v_inv public.boutique_branch_inventory;
  v_released_count INTEGER := 0;
BEGIN
  FOR v_ord IN
    SELECT *
    FROM public.boutique_orders
    WHERE payment_status = 'unpaid'
      AND status IN ('pending_pickup', 'ready_for_pickup')
      AND reserved_until IS NOT NULL
      AND reserved_until < now()
      AND (p_branch_id IS NULL OR branch_id = p_branch_id)
    ORDER BY id
    FOR UPDATE SKIP LOCKED
  LOOP
    FOR v_item IN
      SELECT COALESCE(sku, sku_snapshot) AS item_sku,
             MAX(product_id) AS item_product_id,
             SUM(quantity)::integer AS qty
      FROM public.boutique_order_items
      WHERE boutique_order_id = v_ord.id
        AND track_inventory = true
      GROUP BY COALESCE(sku, sku_snapshot)
      ORDER BY COALESCE(sku, sku_snapshot)
    LOOP
      SELECT * INTO v_inv
      FROM public.boutique_branch_inventory
      WHERE branch_id = v_ord.branch_id
        AND sku = v_item.item_sku
      FOR UPDATE;

      IF FOUND AND v_inv.reserved > 0 THEN
        DECLARE
          v_release INTEGER := LEAST(v_item.qty, v_inv.reserved);
        BEGIN
          UPDATE public.boutique_branch_inventory
          SET reserved = reserved - v_release,
              updated_at = now()
          WHERE id = v_inv.id
          RETURNING * INTO v_inv;

          INSERT INTO public.boutique_stock_movements (
            branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
            balance_on_hand, balance_reserved, boutique_order_id, reason
          ) VALUES (
            v_ord.branch_id, v_inv.product_id, v_item.item_sku, 'online_release', 0, -v_release,
            v_inv.on_hand, v_inv.reserved, v_ord.id, 'Expired pickup hold released automatically'
          );
        END;
      END IF;
    END LOOP;

    UPDATE public.boutique_orders
    SET status = 'expired',
        cancellation_reason = 'Pickup reservation hold expired',
        cancelled_at = now(),
        updated_at = now()
    WHERE id = v_ord.id;

    v_released_count := v_released_count + 1;
  END LOOP;

  RETURN v_released_count;
END;
$$;
REVOKE ALL ON FUNCTION boutique_private.release_expired_orders(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION boutique_private.validate_and_post_payment(
  p_branch_id uuid,
  p_staff_id uuid,
  p_tx_type text,
  p_source_type text,
  p_source_id text,
  p_expected_total numeric,
  p_idempotency_key text,
  p_payments jsonb,
  p_business_date date DEFAULT NULL,
  p_external_reference text DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_part JSONB;
  v_part_amount NUMERIC;
  v_part_method TEXT;
  v_part_account_id UUID;
  v_part_ext_ref TEXT;
  v_account public.financial_accounts;
  v_total_payment NUMERIC := 0;
  v_business_date DATE := COALESCE(p_business_date, (now() AT TIME ZONE 'Asia/Manila')::date);
  v_now TIMESTAMPTZ := now();
  v_tx_id UUID;
  v_mov_id UUID;
  v_movements_json JSONB := '[]'::jsonb;
BEGIN
  IF p_expected_total <= 0 THEN
    RAISE EXCEPTION 'ZERO_PAYMENT_NOT_REQUIRED';
  END IF;

  IF p_payments IS NULL OR jsonb_typeof(p_payments) <> 'array' OR jsonb_array_length(p_payments) = 0 THEN
    RAISE EXCEPTION 'PAYMENT_REQUIRED: At least one payment tender is required.';
  END IF;

  FOR v_part IN SELECT * FROM jsonb_array_elements(p_payments)
  LOOP
    IF (v_part->>'amount') IS NULL THEN RAISE EXCEPTION 'INVALID_PAYMENT_AMOUNT'; END IF;
    v_part_amount := (v_part->>'amount')::numeric;
    IF v_part_amount <= 0 THEN RAISE EXCEPTION 'INVALID_PAYMENT_AMOUNT: Amount must be positive.'; END IF;

    v_part_method := v_part->>'payment_method';
    IF v_part_method IS NULL OR v_part_method NOT IN ('cash', 'gcash', 'maya', 'bank_transfer', 'card') THEN
      RAISE EXCEPTION 'INVALID_PAYMENT_METHOD: %', v_part_method;
    END IF;

    IF (v_part->>'financial_account_id') IS NULL THEN RAISE EXCEPTION 'ACCOUNT_ID_REQUIRED'; END IF;
    v_part_account_id := (v_part->>'financial_account_id')::uuid;

    SELECT * INTO v_account FROM public.financial_accounts WHERE id = v_part_account_id;
    IF NOT FOUND OR v_account.is_active IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'ACCOUNT_UNAVAILABLE: Financial account is missing or inactive.';
    END IF;

    IF v_account.branch_id IS NOT NULL AND v_account.branch_id IS DISTINCT FROM p_branch_id THEN
      RAISE EXCEPTION 'ACCOUNT_BRANCH_MISMATCH: Financial account belongs to another branch.';
    END IF;

    IF (v_part_method = 'cash' AND v_account.account_type <> 'cash_drawer') OR
       (v_part_method = 'gcash' AND v_account.account_type <> 'gcash') OR
       (v_part_method = 'maya' AND v_account.account_type <> 'maya') OR
       (v_part_method = 'bank_transfer' AND v_account.account_type <> 'bank_transfer') OR
       (v_part_method = 'card' AND v_account.account_type <> 'card_terminal') THEN
      RAISE EXCEPTION 'ACCOUNT_TYPE_MISMATCH: Method % incompatible with account type %', v_part_method, v_account.account_type;
    END IF;

    IF v_part_method = 'cash' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.cash_sessions cs
        WHERE cs.branch_id = p_branch_id
          AND cs.cash_drawer_account_id = v_part_account_id
          AND cs.status = 'open'
        FOR SHARE
      ) THEN
        RAISE EXCEPTION 'CASH_SESSION_REQUIRED: Open the cash drawer before recording physical cash operations.';
      END IF;
    END IF;

    v_total_payment := v_total_payment + v_part_amount;
  END LOOP;

  IF v_total_payment <> p_expected_total THEN
    RAISE EXCEPTION 'PAYMENT_TOTAL_MISMATCH: Payment total % must equal due amount %', v_total_payment, p_expected_total;
  END IF;

  INSERT INTO public.financial_transactions (
    branch_id, transaction_type, business_date, occurred_at, recorded_at, recorded_by,
    currency, status, idempotency_key, source_type, source_id, external_reference, notes
  ) VALUES (
    p_branch_id, p_tx_type, v_business_date, v_now, v_now, p_staff_id,
    'PHP', 'posted', p_idempotency_key, p_source_type, p_source_id, p_external_reference, p_notes
  ) RETURNING id INTO v_tx_id;

  FOR v_part IN SELECT * FROM jsonb_array_elements(p_payments)
  LOOP
    v_part_amount := (v_part->>'amount')::numeric;
    v_part_method := v_part->>'payment_method';
    v_part_account_id := (v_part->>'financial_account_id')::uuid;
    v_part_ext_ref := NULLIF(btrim(COALESCE(v_part->>'external_reference', '')), '');

    INSERT INTO public.financial_account_movements (
      transaction_id, financial_account_id, amount, payment_method, external_reference
    ) VALUES (
      v_tx_id, v_part_account_id, v_part_amount, v_part_method, v_part_ext_ref
    ) RETURNING id INTO v_mov_id;

    v_movements_json := v_movements_json || jsonb_build_object(
      'id', v_mov_id,
      'financial_account_id', v_part_account_id,
      'amount', v_part_amount,
      'payment_method', v_part_method,
      'external_reference', v_part_ext_ref
    );
  END LOOP;

  RETURN jsonb_build_object(
    'transaction_id', v_tx_id,
    'business_date', v_business_date,
    'total_paid', v_total_payment,
    'movements', v_movements_json
  );
END;
$$;
REVOKE ALL ON FUNCTION boutique_private.validate_and_post_payment(uuid, uuid, text, text, text, numeric, text, jsonb, date, text, text) FROM PUBLIC, anon, authenticated;

-- ─── 9. PUBLIC RPC: CREATE PERSISTENT PICKUP ORDER (service_role ONLY) ────────
CREATE OR REPLACE FUNCTION public.public_create_boutique_order_atomic(
  p_branch_id uuid,
  p_items jsonb,
  p_customer_name text,
  p_customer_phone text,
  p_notes text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_hold_hours integer DEFAULT 48
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch RECORD;
  v_existing public.boutique_orders;
  v_item JSONB;
  v_sku TEXT;
  v_qty INTEGER;
  v_option_key TEXT;
  v_product public.boutique_products;
  v_inv public.boutique_branch_inventory;
  v_unit_price NUMERIC(10,2);
  v_line_total NUMERIC(10,2);
  v_subtotal NUMERIC(10,2) := 0;
  v_order_id UUID;
  v_order_number TEXT;
  v_reserved_until TIMESTAMPTZ;
  v_items_out JSONB := '[]'::jsonb;
  v_clean_name TEXT := NULLIF(btrim(COALESCE(p_customer_name, '')), '');
  v_clean_phone TEXT := NULLIF(btrim(COALESCE(p_customer_phone, '')), '');
  v_norm_phone TEXT := regexp_replace(COALESCE(p_customer_phone, ''), '\D', '', 'g');
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED'; END IF;
  IF v_clean_name IS NULL OR length(v_clean_name) < 2 THEN RAISE EXCEPTION 'CUSTOMER_NAME_REQUIRED'; END IF;
  IF v_clean_phone IS NULL OR length(v_norm_phone) < 7 THEN RAISE EXCEPTION 'CUSTOMER_PHONE_REQUIRED'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 30 THEN
    RAISE EXCEPTION 'INVALID_CART_ITEMS';
  END IF;
  IF p_hold_hours IS NULL OR p_hold_hours < 1 OR p_hold_hours > 168 THEN p_hold_hours := 48; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('pub_btq_' || p_idempotency_key));

  SELECT * INTO v_existing FROM public.boutique_orders WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'sku', COALESCE(sku, sku_snapshot), 'product_name', COALESCE(product_name, product_name_snapshot),
      'quantity', quantity, 'unit_price', unit_price, 'line_total', line_total, 'option_key', option_key
    ) ORDER BY created_at, id), '[]'::jsonb)
    INTO v_items_out
    FROM public.boutique_order_items
    WHERE boutique_order_id = v_existing.id;

    RETURN jsonb_build_object(
      'ok', true, 'is_idempotent_replay', true,
      'order_id', v_existing.id, 'order_number', v_existing.order_number,
      'branch_id', v_existing.branch_id, 'status', v_existing.status,
      'payment_status', v_existing.payment_status, 'total_amount', v_existing.total_amount,
      'reserved_until', v_existing.reserved_until, 'items', v_items_out
    );
  END IF;

  SELECT id, name, is_active INTO v_branch FROM public.branches WHERE id = p_branch_id;
  IF NOT FOUND OR v_branch.is_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'BRANCH_UNAVAILABLE: Selected branch is inactive or not found.';
  END IF;

  PERFORM boutique_private.release_expired_orders(p_branch_id);

  v_order_number := boutique_private.generate_order_number();
  v_reserved_until := now() + make_interval(hours => p_hold_hours);

  INSERT INTO public.boutique_orders (
    order_number, branch_id, source, customer_name, customer_phone, normalized_phone,
    customer_notes, status, payment_status, subtotal, subtotal_amount,
    discount_amount, voucher_discount_amount, total_amount, amount_paid,
    reserved_until, idempotency_key, created_by
  ) VALUES (
    v_order_number, p_branch_id, 'public_web', v_clean_name, v_clean_phone, NULLIF(v_norm_phone, ''),
    NULLIF(btrim(COALESCE(p_notes, '')), ''), 'pending_pickup', 'unpaid', 0, 0,
    0, 0, 0, 0, v_reserved_until, p_idempotency_key, NULL
  ) RETURNING id INTO v_order_id;

  FOR v_item IN
    SELECT value FROM jsonb_array_elements(p_items) AS value
    ORDER BY COALESCE(value->>'sku', ''), COALESCE(value->>'option_key', '')
  LOOP
    v_sku := btrim(COALESCE(v_item->>'sku', ''));
    v_qty := COALESCE((v_item->>'quantity')::integer, 0);
    v_option_key := NULLIF(btrim(COALESCE(v_item->>'option_key', '')), '');
    IF v_sku = '' OR v_qty <= 0 OR v_qty > 50 THEN RAISE EXCEPTION 'INVALID_ITEM_QUANTITY'; END IF;

    SELECT * INTO v_product FROM public.boutique_products WHERE sku = v_sku;
    IF NOT FOUND OR v_product.is_active IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'PRODUCT_UNAVAILABLE: % is not currently available.', v_sku;
    END IF;

    IF v_product.sku_type = 'voucher' THEN
      v_unit_price := boutique_private.resolve_gift_option_price(COALESCE(v_option_key, ''));
      IF v_unit_price IS NULL THEN RAISE EXCEPTION 'INVALID_GIFT_OPTION'; END IF;
    ELSE
      v_unit_price := v_product.retail_price;
    END IF;

    IF v_product.track_inventory THEN
      SELECT * INTO v_inv
      FROM public.boutique_branch_inventory
      WHERE branch_id = p_branch_id AND product_id = v_product.id
      FOR UPDATE;

      IF NOT FOUND OR v_inv.is_available IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'BRANCH_PRODUCT_UNAVAILABLE: % is not offered at %.', v_product.name, v_branch.name;
      END IF;

      IF (v_inv.on_hand - v_inv.reserved) < v_qty THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Only % left of % at %.',
          GREATEST(0, v_inv.on_hand - v_inv.reserved), v_product.name, v_branch.name;
      END IF;

      UPDATE public.boutique_branch_inventory
      SET reserved = reserved + v_qty, updated_at = now()
      WHERE id = v_inv.id
      RETURNING * INTO v_inv;

      INSERT INTO public.boutique_stock_movements (
        branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
        balance_on_hand, balance_reserved, boutique_order_id, reason
      ) VALUES (
        p_branch_id, v_product.id, v_sku, 'online_reserve', 0, v_qty,
        v_inv.on_hand, v_inv.reserved, v_order_id, 'Public website pickup reservation'
      );
    END IF;

    v_line_total := v_unit_price * v_qty;
    v_subtotal := v_subtotal + v_line_total;

    INSERT INTO public.boutique_order_items (
      boutique_order_id, product_id, sku_snapshot, product_name_snapshot,
      sku, product_name, sku_type, option_key, quantity, unit_price, line_total, track_inventory
    ) VALUES (
      v_order_id, v_product.id, v_sku, v_product.name,
      v_sku, v_product.name, v_product.sku_type, v_option_key, v_qty, v_unit_price, v_line_total, v_product.track_inventory
    );

    v_items_out := v_items_out || jsonb_build_object(
      'sku', v_sku, 'product_name', v_product.name, 'sku_type', v_product.sku_type,
      'option_key', v_option_key, 'quantity', v_qty, 'unit_price', v_unit_price, 'line_total', v_line_total
    );
  END LOOP;

  UPDATE public.boutique_orders
  SET subtotal = v_subtotal,
      subtotal_amount = v_subtotal,
      total_amount = v_subtotal,
      updated_at = now()
  WHERE id = v_order_id;

  RETURN jsonb_build_object(
    'ok', true, 'is_idempotent_replay', false,
    'order_id', v_order_id, 'order_number', v_order_number,
    'branch_id', p_branch_id, 'branch_name', v_branch.name,
    'status', 'pending_pickup', 'payment_status', 'unpaid',
    'total_amount', v_subtotal, 'reserved_until', v_reserved_until, 'items', v_items_out
  );
END;
$$;
REVOKE ALL ON FUNCTION public.public_create_boutique_order_atomic(uuid, jsonb, text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_create_boutique_order_atomic(uuid, jsonb, text, text, text, text, integer) TO service_role;

-- ─── 10. CRM CATALOG, INVENTORY & LIFECYCLE RPCs ─────────────────────────────
CREATE OR REPLACE FUNCTION public.crm_upsert_boutique_product_atomic(
  p_sku text,
  p_name text,
  p_subtitle text,
  p_category text,
  p_sku_type text,
  p_format_volume text,
  p_retail_price numeric,
  p_badge text DEFAULT NULL,
  p_track_inventory boolean DEFAULT true,
  p_is_active boolean DEFAULT true
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
  v_clean_sku TEXT := lower(regexp_replace(btrim(COALESCE(p_sku, '')), '[^a-zA-Z0-9_-]', '-', 'g'));
  v_product public.boutique_products;
BEGIN
  v_staff := boutique_private.require_staff(NULL, true);
  IF v_clean_sku = '' THEN RAISE EXCEPTION 'INVALID_SKU'; END IF;
  IF btrim(COALESCE(p_name, '')) = '' THEN RAISE EXCEPTION 'PRODUCT_NAME_REQUIRED'; END IF;
  IF p_sku_type NOT IN ('retail', 'kit', 'voucher') THEN RAISE EXCEPTION 'INVALID_SKU_TYPE'; END IF;
  IF p_retail_price IS NULL OR p_retail_price < 0 THEN RAISE EXCEPTION 'INVALID_PRICE'; END IF;

  INSERT INTO public.boutique_products (
    sku, name, subtitle, category, sku_type, format_volume, retail_price,
    badge, track_inventory, is_active, updated_at
  ) VALUES (
    v_clean_sku, btrim(p_name), btrim(COALESCE(p_subtitle, '')), btrim(COALESCE(p_category, 'Oils')),
    p_sku_type, btrim(COALESCE(p_format_volume, '')), p_retail_price,
    NULLIF(btrim(COALESCE(p_badge, '')), ''),
    CASE WHEN p_sku_type = 'voucher' THEN false ELSE COALESCE(p_track_inventory, true) END,
    COALESCE(p_is_active, true), now()
  )
  ON CONFLICT (sku) DO UPDATE SET
    name = EXCLUDED.name,
    subtitle = EXCLUDED.subtitle,
    category = EXCLUDED.category,
    sku_type = EXCLUDED.sku_type,
    format_volume = EXCLUDED.format_volume,
    retail_price = EXCLUDED.retail_price,
    badge = EXCLUDED.badge,
    track_inventory = CASE WHEN EXCLUDED.sku_type = 'voucher' THEN false ELSE EXCLUDED.track_inventory END,
    is_active = EXCLUDED.is_active,
    updated_at = now()
  RETURNING * INTO v_product;

  IF v_product.track_inventory THEN
    INSERT INTO public.boutique_branch_inventory (
      branch_id, product_id, sku, is_assigned, is_available, stock_on_hand, on_hand, reserved
    )
    SELECT b.id, v_product.id, v_product.sku, true, true, 0, 0, 0
    FROM public.branches b
    WHERE b.is_active = true
    ON CONFLICT (branch_id, product_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('ok', true, 'product', to_jsonb(v_product), 'actor_id', v_staff.id);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_upsert_boutique_product_atomic(text, text, text, text, text, text, numeric, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_upsert_boutique_product_atomic(text, text, text, text, text, text, numeric, text, boolean, boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.crm_adjust_boutique_stock_atomic(
  p_branch_id uuid,
  p_sku text,
  p_delta integer,
  p_movement_type text DEFAULT 'adjustment',
  p_reason text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_is_available boolean DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
  v_product public.boutique_products;
  v_inv public.boutique_branch_inventory;
  v_existing public.boutique_stock_movements;
  v_next_on_hand INTEGER;
BEGIN
  v_staff := boutique_private.require_staff(p_branch_id, false);
  IF p_movement_type NOT IN ('opening_count', 'restock', 'adjustment') THEN
    RAISE EXCEPTION 'INVALID_MOVEMENT_TYPE';
  END IF;

  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    PERFORM pg_advisory_xact_lock(hashtext('stk_adj_' || p_idempotency_key));
    SELECT * INTO v_existing FROM public.boutique_stock_movements WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true, 'is_idempotent_replay', true,
        'on_hand', v_existing.balance_on_hand, 'reserved', v_existing.balance_reserved,
        'available', v_existing.balance_on_hand - v_existing.balance_reserved
      );
    END IF;
  END IF;

  SELECT * INTO v_product FROM public.boutique_products WHERE sku = p_sku;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCT_NOT_FOUND'; END IF;
  IF v_product.track_inventory IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'NON_INVENTORY_SKU: Voucher SKUs do not carry physical branch stock.';
  END IF;

  PERFORM boutique_private.release_expired_orders(p_branch_id);

  INSERT INTO public.boutique_branch_inventory (
    branch_id, product_id, sku, is_assigned, is_available, stock_on_hand, on_hand, reserved
  )
  VALUES (p_branch_id, v_product.id, p_sku, COALESCE(p_is_available, true), COALESCE(p_is_available, true), 0, 0, 0)
  ON CONFLICT (branch_id, product_id) DO NOTHING;

  SELECT * INTO v_inv
  FROM public.boutique_branch_inventory
  WHERE branch_id = p_branch_id AND product_id = v_product.id
  FOR UPDATE;

  v_next_on_hand := v_inv.on_hand + COALESCE(p_delta, 0);
  IF v_next_on_hand < 0 THEN RAISE EXCEPTION 'NEGATIVE_STOCK_PROHIBITED: Resulting stock would be below 0.'; END IF;
  IF v_next_on_hand < v_inv.reserved THEN
    RAISE EXCEPTION 'RESERVED_STOCK_CONFLICT: Cannot reduce stock (%) below active reserved holds (%).', v_next_on_hand, v_inv.reserved;
  END IF;

  UPDATE public.boutique_branch_inventory
  SET on_hand = v_next_on_hand,
      is_available = COALESCE(p_is_available, is_available),
      updated_at = now()
  WHERE id = v_inv.id
  RETURNING * INTO v_inv;

  IF COALESCE(p_delta, 0) <> 0 THEN
    INSERT INTO public.boutique_stock_movements (
      branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
      balance_on_hand, balance_reserved, reason, idempotency_key, created_by
    ) VALUES (
      p_branch_id, v_product.id, p_sku, p_movement_type, p_delta, 0,
      v_inv.on_hand, v_inv.reserved, NULLIF(btrim(COALESCE(p_reason, '')), ''),
      NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''), v_staff.id
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'is_idempotent_replay', false,
    'branch_id', p_branch_id, 'sku', p_sku, 'is_available', v_inv.is_available,
    'on_hand', v_inv.on_hand, 'reserved', v_inv.reserved, 'available', v_inv.on_hand - v_inv.reserved
  );
END;
$$;
REVOKE ALL ON FUNCTION public.crm_adjust_boutique_stock_atomic(uuid, text, integer, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_adjust_boutique_stock_atomic(uuid, text, integer, text, text, text, boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.crm_transfer_boutique_stock_atomic(
  p_from_branch_id uuid,
  p_to_branch_id uuid,
  p_sku text,
  p_quantity integer,
  p_reason text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
  v_product public.boutique_products;
  v_first_branch UUID := LEAST(p_from_branch_id, p_to_branch_id);
  v_second_branch UUID := GREATEST(p_from_branch_id, p_to_branch_id);
  v_from_inv public.boutique_branch_inventory;
  v_to_inv public.boutique_branch_inventory;
BEGIN
  v_staff := boutique_private.require_staff(p_from_branch_id, false);
  IF v_staff.system_role NOT IN ('owner', 'manager', 'assistant_manager', 'store_manager') THEN
    RAISE EXCEPTION 'TRANSFER_ROLE_UNAUTHORIZED';
  END IF;
  IF p_from_branch_id = p_to_branch_id THEN RAISE EXCEPTION 'SAME_BRANCH_TRANSFER'; END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN RAISE EXCEPTION 'INVALID_TRANSFER_QUANTITY'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_to_branch_id AND is_active = true) THEN
    RAISE EXCEPTION 'TARGET_BRANCH_UNAVAILABLE';
  END IF;

  SELECT * INTO v_product FROM public.boutique_products WHERE sku = p_sku;
  IF NOT FOUND OR v_product.track_inventory IS DISTINCT FROM true THEN RAISE EXCEPTION 'INVALID_TRANSFER_SKU'; END IF;

  PERFORM boutique_private.release_expired_orders(p_from_branch_id);

  INSERT INTO public.boutique_branch_inventory (
    branch_id, product_id, sku, is_assigned, is_available, stock_on_hand, on_hand, reserved
  )
  VALUES
    (p_from_branch_id, v_product.id, p_sku, true, true, 0, 0, 0),
    (p_to_branch_id, v_product.id, p_sku, true, true, 0, 0, 0)
  ON CONFLICT (branch_id, product_id) DO NOTHING;

  PERFORM 1 FROM public.boutique_branch_inventory WHERE branch_id = v_first_branch AND product_id = v_product.id FOR UPDATE;
  PERFORM 1 FROM public.boutique_branch_inventory WHERE branch_id = v_second_branch AND product_id = v_product.id FOR UPDATE;

  SELECT * INTO v_from_inv FROM public.boutique_branch_inventory WHERE branch_id = p_from_branch_id AND product_id = v_product.id;
  IF (v_from_inv.on_hand - v_from_inv.reserved) < p_quantity THEN
    RAISE EXCEPTION 'INSUFFICIENT_AVAILABLE_STOCK: Only % available to transfer.',
      GREATEST(0, v_from_inv.on_hand - v_from_inv.reserved);
  END IF;

  UPDATE public.boutique_branch_inventory SET on_hand = on_hand - p_quantity, updated_at = now()
  WHERE id = v_from_inv.id RETURNING * INTO v_from_inv;

  UPDATE public.boutique_branch_inventory SET on_hand = on_hand + p_quantity, updated_at = now()
  WHERE branch_id = p_to_branch_id AND product_id = v_product.id RETURNING * INTO v_to_inv;

  INSERT INTO public.boutique_stock_movements (
    branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
    balance_on_hand, balance_reserved, reason, idempotency_key, created_by
  ) VALUES (
    p_from_branch_id, v_product.id, p_sku, 'transfer_out', -p_quantity, 0,
    v_from_inv.on_hand, v_from_inv.reserved, COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Branch transfer out'),
    CASE WHEN p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN p_idempotency_key || ':out' ELSE NULL END,
    v_staff.id
  ), (
    p_to_branch_id, v_product.id, p_sku, 'transfer_in', p_quantity, 0,
    v_to_inv.on_hand, v_to_inv.reserved, COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Branch transfer in'),
    CASE WHEN p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN p_idempotency_key || ':in' ELSE NULL END,
    v_staff.id
  );

  RETURN jsonb_build_object('ok', true, 'from_on_hand', v_from_inv.on_hand, 'to_on_hand', v_to_inv.on_hand);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_transfer_boutique_stock_atomic(uuid, uuid, text, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_transfer_boutique_stock_atomic(uuid, uuid, text, integer, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.crm_cancel_boutique_order_atomic(
  p_order_id uuid,
  p_reason text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ord public.boutique_orders;
  v_staff public.staff;
  v_item RECORD;
  v_inv public.boutique_branch_inventory;
BEGIN
  SELECT * INTO v_ord FROM public.boutique_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND'; END IF;
  v_staff := boutique_private.require_staff(v_ord.branch_id, false);

  IF v_ord.status IN ('cancelled', 'expired') THEN
    RETURN jsonb_build_object('ok', true, 'is_idempotent_replay', true, 'status', v_ord.status);
  END IF;
  IF v_ord.payment_status = 'paid' OR v_ord.status = 'completed' THEN
    RAISE EXCEPTION 'ORDER_ALREADY_PAID: Use refund flow for settled orders.';
  END IF;

  FOR v_item IN
    SELECT COALESCE(sku, sku_snapshot) AS item_sku,
           MAX(product_id) AS item_product_id,
           SUM(quantity)::integer AS qty
    FROM public.boutique_order_items
    WHERE boutique_order_id = v_ord.id AND track_inventory = true
    GROUP BY COALESCE(sku, sku_snapshot)
    ORDER BY COALESCE(sku, sku_snapshot)
  LOOP
    SELECT * INTO v_inv
    FROM public.boutique_branch_inventory
    WHERE branch_id = v_ord.branch_id AND sku = v_item.item_sku
    FOR UPDATE;

    IF FOUND AND v_inv.reserved > 0 THEN
      DECLARE v_rel INTEGER := LEAST(v_item.qty, v_inv.reserved);
      BEGIN
        UPDATE public.boutique_branch_inventory
        SET reserved = reserved - v_rel, updated_at = now()
        WHERE id = v_inv.id RETURNING * INTO v_inv;

        INSERT INTO public.boutique_stock_movements (
          branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
          balance_on_hand, balance_reserved, boutique_order_id, reason, created_by
        ) VALUES (
          v_ord.branch_id, v_inv.product_id, v_item.item_sku, 'online_release', 0, -v_rel,
          v_inv.on_hand, v_inv.reserved, v_ord.id,
          COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Order cancelled by CRM staff'),
          v_staff.id
        );
      END;
    END IF;
  END LOOP;

  UPDATE public.boutique_orders
  SET status = 'cancelled',
      cancelled_by = v_staff.id,
      cancelled_at = now(),
      cancellation_reason = NULLIF(btrim(COALESCE(p_reason, '')), ''),
      updated_at = now()
  WHERE id = v_ord.id;

  RETURN jsonb_build_object('ok', true, 'is_idempotent_replay', false, 'status', 'cancelled');
END;
$$;
REVOKE ALL ON FUNCTION public.crm_cancel_boutique_order_atomic(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_cancel_boutique_order_atomic(uuid, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.crm_mark_boutique_order_ready_atomic(p_order_id uuid)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ord public.boutique_orders;
  v_staff public.staff;
BEGIN
  SELECT * INTO v_ord FROM public.boutique_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND'; END IF;
  v_staff := boutique_private.require_staff(v_ord.branch_id, false);
  IF v_ord.status IN ('cancelled', 'expired', 'completed') THEN RAISE EXCEPTION 'INVALID_STATUS_TRANSITION'; END IF;

  UPDATE public.boutique_orders SET status = 'ready_for_pickup', updated_at = now() WHERE id = v_ord.id;
  RETURN jsonb_build_object('ok', true, 'status', 'ready_for_pickup', 'actor_id', v_staff.id);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_mark_boutique_order_ready_atomic(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_mark_boutique_order_ready_atomic(uuid) TO authenticated, service_role;

-- ─── 11. STANDALONE RETAIL POS & ONLINE PICKUP SETTLEMENT RPC ─────────────────
CREATE OR REPLACE FUNCTION public.crm_post_retail_sale_atomic(
  p_branch_id uuid,
  p_idempotency_key text,
  p_payments jsonb DEFAULT '[]'::jsonb,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_boutique_order_id uuid DEFAULT NULL,
  p_customer_name text DEFAULT NULL,
  p_customer_phone text DEFAULT NULL,
  p_voucher_code text DEFAULT NULL,
  p_business_date date DEFAULT NULL,
  p_external_reference text DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
  v_existing public.boutique_orders;
  v_ord public.boutique_orders;
  v_ord_id UUID;
  v_ord_num TEXT;
  v_item RECORD;
  v_req JSONB;
  v_sku TEXT;
  v_qty INTEGER;
  v_opt TEXT;
  v_product public.boutique_products;
  v_inv public.boutique_branch_inventory;
  v_unit_price NUMERIC(10,2);
  v_line_total NUMERIC(10,2);
  v_subtotal NUMERIC(10,2) := 0;
  v_voucher public.boutique_gift_vouchers;
  v_voucher_applied NUMERIC(10,2) := 0;
  v_net_due NUMERIC(10,2) := 0;
  v_tx_result JSONB := NULL;
  v_tx_id UUID := NULL;
  v_items_out JSONB := '[]'::jsonb;
  v_has_vouchers BOOLEAN := false;
  v_has_physical BOOLEAN := false;
  v_tx_type TEXT := 'retail_sale';
  v_clean_name TEXT := COALESCE(NULLIF(btrim(COALESCE(p_customer_name, '')), ''), 'Walk-in Guest');
  v_clean_phone TEXT := NULLIF(btrim(COALESCE(p_customer_phone, '')), '');
  v_norm_phone TEXT := NULLIF(regexp_replace(COALESCE(p_customer_phone, ''), '\D', '', 'g'), '');
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('idem_retail_' || p_idempotency_key));
  v_staff := boutique_private.require_staff(p_branch_id, false);

  SELECT * INTO v_existing FROM public.boutique_orders WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'is_idempotent_replay', true,
      'boutique_order_id', v_existing.id, 'order_number', v_existing.order_number,
      'transaction_id', v_existing.financial_transaction_id, 'branch_id', v_existing.branch_id,
      'total_amount', v_existing.total_amount, 'voucher_discount_amount', v_existing.voucher_discount_amount,
      'customer_name', v_existing.customer_name, 'customer_phone', v_existing.customer_phone
    );
  END IF;

  PERFORM boutique_private.release_expired_orders(p_branch_id);

  IF p_boutique_order_id IS NOT NULL THEN
    SELECT * INTO v_ord FROM public.boutique_orders WHERE id = p_boutique_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'BOUTIQUE_ORDER_NOT_FOUND'; END IF;
    IF v_ord.branch_id IS DISTINCT FROM p_branch_id THEN RAISE EXCEPTION 'BRANCH_UNAUTHORIZED'; END IF;
    IF v_ord.payment_status = 'paid' THEN RAISE EXCEPTION 'BOUTIQUE_ORDER_ALREADY_PAID: Online order % is already paid.', v_ord.order_number; END IF;
    IF v_ord.status IN ('cancelled', 'expired', 'completed') THEN RAISE EXCEPTION 'BOUTIQUE_ORDER_NOT_PAYABLE'; END IF;

    v_ord_id := v_ord.id;
    v_ord_num := v_ord.order_number;
    v_subtotal := GREATEST(v_ord.subtotal_amount, v_ord.subtotal);
    v_clean_name := COALESCE(NULLIF(btrim(COALESCE(p_customer_name, '')), ''), v_ord.customer_name, 'Walk-in Guest');
    v_clean_phone := COALESCE(v_clean_phone, v_ord.customer_phone);

    FOR v_item IN
      SELECT COALESCE(sku, sku_snapshot) AS item_sku,
             COALESCE(product_name, product_name_snapshot) AS item_name,
             sku_type, option_key, MAX(product_id) AS item_product_id,
             SUM(quantity)::integer AS qty, MAX(unit_price) AS unit_price,
             SUM(line_total) AS line_total, bool_and(track_inventory) AS track_inventory
      FROM public.boutique_order_items
      WHERE boutique_order_id = v_ord.id
      GROUP BY COALESCE(sku, sku_snapshot), COALESCE(product_name, product_name_snapshot), sku_type, option_key
      ORDER BY COALESCE(sku, sku_snapshot)
    LOOP
      IF v_item.sku_type = 'voucher' THEN v_has_vouchers := true; ELSE v_has_physical := true; END IF;
      IF v_item.track_inventory THEN
        SELECT * INTO v_inv
        FROM public.boutique_branch_inventory
        WHERE branch_id = p_branch_id AND sku = v_item.item_sku
        FOR UPDATE;

        IF NOT FOUND OR v_inv.on_hand < v_item.qty OR v_inv.reserved < v_item.qty THEN
          RAISE EXCEPTION 'STOCK_MISMATCH: Insufficient reserved/on-hand stock for %.', v_item.item_name;
        END IF;

        UPDATE public.boutique_branch_inventory
        SET on_hand = on_hand - v_item.qty, reserved = reserved - v_item.qty, updated_at = now()
        WHERE id = v_inv.id RETURNING * INTO v_inv;

        INSERT INTO public.boutique_stock_movements (
          branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
          balance_on_hand, balance_reserved, boutique_order_id, reason, created_by
        ) VALUES (
          p_branch_id, v_inv.product_id, v_item.item_sku, 'sale_deduction', -v_item.qty, -v_item.qty,
          v_inv.on_hand, v_inv.reserved, v_ord.id, 'Online pickup settled at reception', v_staff.id
        );
      END IF;

      v_items_out := v_items_out || jsonb_build_object(
        'sku', v_item.item_sku, 'product_name', v_item.item_name, 'quantity', v_item.qty,
        'unit_price', v_item.unit_price, 'line_total', v_item.line_total
      );
    END LOOP;
  ELSE
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
      RAISE EXCEPTION 'ITEMS_REQUIRED';
    END IF;

    v_ord_num := boutique_private.generate_order_number();
    INSERT INTO public.boutique_orders (
      order_number, branch_id, source, customer_name, customer_phone, normalized_phone,
      customer_notes, status, payment_status, subtotal, subtotal_amount,
      discount_amount, voucher_discount_amount, total_amount, amount_paid,
      idempotency_key, created_by
    ) VALUES (
      v_ord_num, p_branch_id, 'crm_pos', v_clean_name, v_clean_phone, v_norm_phone,
      NULLIF(btrim(COALESCE(p_notes, '')), ''), 'completed', 'paid', 0, 0,
      0, 0, 0, 0, p_idempotency_key, v_staff.id
    ) RETURNING id INTO v_ord_id;

    FOR v_req IN
      SELECT value FROM jsonb_array_elements(p_items) AS value
      ORDER BY COALESCE(value->>'sku', ''), COALESCE(value->>'option_key', '')
    LOOP
      v_sku := btrim(COALESCE(v_req->>'sku', ''));
      v_qty := COALESCE((v_req->>'quantity')::integer, 0);
      v_opt := NULLIF(btrim(COALESCE(v_req->>'option_key', '')), '');
      IF v_sku = '' OR v_qty <= 0 THEN RAISE EXCEPTION 'INVALID_ITEM_QUANTITY'; END IF;

      SELECT * INTO v_product FROM public.boutique_products WHERE sku = v_sku;
      IF NOT FOUND OR v_product.is_active IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'PRODUCT_UNAVAILABLE: %', v_sku;
      END IF;

      IF v_product.sku_type = 'voucher' THEN
        v_has_vouchers := true;
        v_unit_price := boutique_private.resolve_gift_option_price(COALESCE(v_opt, ''));
        IF v_unit_price IS NULL THEN RAISE EXCEPTION 'INVALID_GIFT_OPTION'; END IF;
      ELSE
        v_has_physical := true;
        v_unit_price := v_product.retail_price;
      END IF;

      IF v_product.track_inventory THEN
        SELECT * INTO v_inv
        FROM public.boutique_branch_inventory
        WHERE branch_id = p_branch_id AND product_id = v_product.id
        FOR UPDATE;

        IF NOT FOUND OR v_inv.is_available IS DISTINCT FROM true THEN
          RAISE EXCEPTION 'BRANCH_PRODUCT_UNAVAILABLE: % is unavailable at this branch.', v_product.name;
        END IF;

        IF (v_inv.on_hand - v_inv.reserved) < v_qty THEN
          RAISE EXCEPTION 'INSUFFICIENT_STOCK: Only % available of % (reserved holds protected).',
            GREATEST(0, v_inv.on_hand - v_inv.reserved), v_product.name;
        END IF;

        UPDATE public.boutique_branch_inventory
        SET on_hand = on_hand - v_qty, updated_at = now()
        WHERE id = v_inv.id RETURNING * INTO v_inv;

        INSERT INTO public.boutique_stock_movements (
          branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
          balance_on_hand, balance_reserved, boutique_order_id, reason, created_by
        ) VALUES (
          p_branch_id, v_product.id, v_sku, 'sale_deduction', -v_qty, 0,
          v_inv.on_hand, v_inv.reserved, v_ord_id, 'Standalone reception retail sale', v_staff.id
        );
      END IF;

      v_line_total := v_unit_price * v_qty;
      v_subtotal := v_subtotal + v_line_total;

      INSERT INTO public.boutique_order_items (
        boutique_order_id, product_id, sku_snapshot, product_name_snapshot,
        sku, product_name, sku_type, option_key, quantity, unit_price, line_total, track_inventory
      ) VALUES (
        v_ord_id, v_product.id, v_sku, v_product.name,
        v_sku, v_product.name, v_product.sku_type, v_opt, v_qty, v_unit_price, v_line_total, v_product.track_inventory
      );

      v_items_out := v_items_out || jsonb_build_object(
        'sku', v_sku, 'product_name', v_product.name, 'quantity', v_qty,
        'unit_price', v_unit_price, 'line_total', v_line_total
      );
    END LOOP;
  END IF;

  IF p_voucher_code IS NOT NULL AND btrim(p_voucher_code) <> '' THEN
    SELECT * INTO v_voucher
    FROM public.boutique_gift_vouchers
    WHERE voucher_code = upper(btrim(p_voucher_code))
    FOR UPDATE;

    IF NOT FOUND OR v_voucher.status NOT IN ('active', 'partially_redeemed') OR v_voucher.remaining_balance <= 0 THEN
      RAISE EXCEPTION 'INVALID_VOUCHER: Voucher is not active or has zero remaining balance.';
    END IF;
    IF v_voucher.expires_at IS NOT NULL AND v_voucher.expires_at < now() THEN RAISE EXCEPTION 'VOUCHER_EXPIRED'; END IF;

    v_voucher_applied := LEAST(v_subtotal, v_voucher.remaining_balance);
    UPDATE public.boutique_gift_vouchers
    SET remaining_balance = remaining_balance - v_voucher_applied,
        status = CASE WHEN remaining_balance - v_voucher_applied = 0 THEN 'redeemed' ELSE 'partially_redeemed' END,
        redeemed_at = now(),
        redeemed_by = v_staff.id
    WHERE id = v_voucher.id;

    INSERT INTO public.boutique_voucher_redemptions (
      voucher_id, branch_id, boutique_order_id, redeemed_amount,
      balance_after, idempotency_key, redeemed_by
    ) VALUES (
      v_voucher.id, p_branch_id, v_ord_id, v_voucher_applied,
      v_voucher.remaining_balance - v_voucher_applied, p_idempotency_key || ':voucher', v_staff.id
    );
  END IF;

  v_net_due := GREATEST(0, v_subtotal - v_voucher_applied);
  v_tx_type := CASE WHEN v_has_vouchers AND NOT v_has_physical THEN 'voucher_sale' ELSE 'retail_sale' END;

  IF v_net_due > 0 THEN
    v_tx_result := boutique_private.validate_and_post_payment(
      p_branch_id, v_staff.id, v_tx_type, 'retail_sale', v_ord_id::text, v_net_due,
      p_idempotency_key, p_payments, p_business_date,
      COALESCE(p_external_reference, v_ord_num),
      COALESCE(p_notes, 'Boutique retail sale (' || v_clean_name || ')')
    );
    v_tx_id := (v_tx_result->>'transaction_id')::uuid;

    UPDATE public.boutique_stock_movements
    SET financial_transaction_id = v_tx_id
    WHERE boutique_order_id = v_ord_id
      AND movement_type = 'sale_deduction'
      AND financial_transaction_id IS NULL;
  END IF;

  UPDATE public.boutique_orders
  SET status = 'completed',
      payment_status = 'paid',
      customer_name = v_clean_name,
      customer_phone = v_clean_phone,
      subtotal = v_subtotal,
      subtotal_amount = v_subtotal,
      discount_amount = v_voucher_applied,
      voucher_discount_amount = v_voucher_applied,
      total_amount = v_net_due,
      amount_paid = v_net_due,
      paid_at = now(),
      completed_at = now(),
      financial_transaction_id = v_tx_id,
      fulfilled_by = v_staff.id,
      fulfilled_at = now(),
      updated_at = now()
  WHERE id = v_ord_id;

  RETURN jsonb_build_object(
    'ok', true, 'is_idempotent_replay', false,
    'boutique_order_id', v_ord_id, 'order_number', v_ord_num, 'transaction_id', v_tx_id,
    'branch_id', p_branch_id,
    'business_date', COALESCE(v_tx_result->>'business_date', to_char(COALESCE(p_business_date, (now() AT TIME ZONE 'Asia/Manila')::date), 'YYYY-MM-DD')),
    'subtotal_amount', v_subtotal, 'voucher_discount_amount', v_voucher_applied,
    'total_amount', v_net_due, 'customer_name', v_clean_name, 'customer_phone', v_clean_phone,
    'items', v_items_out, 'movements', COALESCE(v_tx_result->'movements', '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.crm_post_retail_sale_atomic(uuid, text, jsonb, jsonb, uuid, text, text, text, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_post_retail_sale_atomic(uuid, text, jsonb, jsonb, uuid, text, text, text, date, text, text) TO authenticated, service_role;

-- ─── 12. STANDALONE RETAIL REFUND & STOCK RESTORATION RPC ──────────────────────
CREATE OR REPLACE FUNCTION public.crm_refund_boutique_order_atomic(
  p_order_id uuid,
  p_idempotency_key text,
  p_reason text DEFAULT NULL,
  p_business_date date DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ord public.boutique_orders;
  v_staff public.staff;
  v_orig_tx public.financial_transactions;
  v_mov RECORD;
  v_item RECORD;
  v_red RECORD;
  v_voucher public.boutique_gift_vouchers;
  v_inv public.boutique_branch_inventory;
  v_refund_tx_id UUID;
  v_bdate DATE := COALESCE(p_business_date, (now() AT TIME ZONE 'Asia/Manila')::date);
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED'; END IF;
  SELECT * INTO v_ord FROM public.boutique_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND'; END IF;

  v_staff := boutique_private.require_staff(v_ord.branch_id, false);
  IF v_staff.system_role NOT IN ('owner', 'manager', 'assistant_manager', 'store_manager') THEN
    RAISE EXCEPTION 'REFUND_ROLE_UNAUTHORIZED';
  END IF;
  IF v_ord.payment_status = 'refunded' THEN
    RETURN jsonb_build_object('ok', true, 'is_idempotent_replay', true, 'refund_transaction_id', v_ord.refund_transaction_id);
  END IF;
  IF v_ord.payment_status <> 'paid' THEN RAISE EXCEPTION 'ORDER_NOT_PAID'; END IF;
  IF v_ord.booking_order_id IS NOT NULL THEN RAISE EXCEPTION 'COMBINED_ORDER_REQUIRES_ORDER_REVIEW'; END IF;

  FOR v_red IN
    SELECT id, voucher_id, redeemed_amount
    FROM public.boutique_voucher_redemptions
    WHERE boutique_order_id = v_ord.id
    ORDER BY redeemed_at DESC, id
    FOR UPDATE
  LOOP
    SELECT * INTO v_voucher
    FROM public.boutique_gift_vouchers
    WHERE id = v_red.voucher_id
    FOR UPDATE;

    IF FOUND THEN
      UPDATE public.boutique_gift_vouchers
      SET remaining_balance = LEAST(
            COALESCE(initial_amount, initial_value),
            remaining_balance + v_red.redeemed_amount
          ),
          status = CASE
            WHEN remaining_balance + v_red.redeemed_amount >= COALESCE(initial_amount, initial_value) THEN 'active'
            ELSE 'partially_redeemed'
          END
      WHERE id = v_voucher.id;
    END IF;

    DELETE FROM public.boutique_voucher_redemptions WHERE id = v_red.id;
  END LOOP;

  FOR v_item IN
    SELECT COALESCE(sku, sku_snapshot) AS item_sku, SUM(quantity)::integer AS qty
    FROM public.boutique_order_items
    WHERE boutique_order_id = v_ord.id AND track_inventory = true
    GROUP BY COALESCE(sku, sku_snapshot)
    ORDER BY COALESCE(sku, sku_snapshot)
  LOOP
    SELECT * INTO v_inv
    FROM public.boutique_branch_inventory
    WHERE branch_id = v_ord.branch_id AND sku = v_item.item_sku
    FOR UPDATE;

    UPDATE public.boutique_branch_inventory
    SET on_hand = on_hand + v_item.qty, updated_at = now()
    WHERE id = v_inv.id RETURNING * INTO v_inv;

    INSERT INTO public.boutique_stock_movements (
      branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
      balance_on_hand, balance_reserved, boutique_order_id, reason, created_by
    ) VALUES (
      v_ord.branch_id, v_inv.product_id, v_item.item_sku, 'refund_restore', v_item.qty, 0,
      v_inv.on_hand, v_inv.reserved, v_ord.id,
      COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Retail order refund stock restoration'),
      v_staff.id
    );
  END LOOP;

  IF v_ord.financial_transaction_id IS NOT NULL THEN
    SELECT * INTO v_orig_tx FROM public.financial_transactions WHERE id = v_ord.financial_transaction_id;
    INSERT INTO public.financial_transactions (
      branch_id, transaction_type, business_date, occurred_at, recorded_at, recorded_by,
      currency, status, idempotency_key, source_type, source_id,
      reversal_of_transaction_id, external_reference, notes
    ) VALUES (
      v_ord.branch_id, 'customer_refund', v_bdate, now(), now(), v_staff.id,
      'PHP', 'posted', p_idempotency_key, 'retail_sale', v_ord.id::text,
      v_orig_tx.id, v_ord.order_number,
      'Refund: ' || COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), v_ord.order_number)
    ) RETURNING id INTO v_refund_tx_id;

    FOR v_mov IN
      SELECT * FROM public.financial_account_movements WHERE transaction_id = v_orig_tx.id
    LOOP
      IF v_mov.payment_method = 'cash' THEN
        PERFORM 1 FROM public.cash_sessions cs
        WHERE cs.branch_id = v_ord.branch_id
          AND cs.cash_drawer_account_id = v_mov.financial_account_id
          AND cs.status = 'open'
        FOR SHARE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'CASH_SESSION_REQUIRED: Open the cash drawer before refunding cash.';
        END IF;
      END IF;

      INSERT INTO public.financial_account_movements (
        transaction_id, financial_account_id, amount, payment_method, external_reference
      ) VALUES (
        v_refund_tx_id, v_mov.financial_account_id, -ABS(v_mov.amount), v_mov.payment_method, v_mov.external_reference
      );
    END LOOP;
  END IF;

  UPDATE public.boutique_orders
  SET payment_status = 'refunded', status = 'cancelled',
      refunded_by = v_staff.id, refunded_at = now(),
      refund_reason = NULLIF(btrim(COALESCE(p_reason, '')), ''),
      refund_transaction_id = v_refund_tx_id, updated_at = now()
  WHERE id = v_ord.id;

  RETURN jsonb_build_object('ok', true, 'is_idempotent_replay', false, 'refund_transaction_id', v_refund_tx_id);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_refund_boutique_order_atomic(uuid, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_refund_boutique_order_atomic(uuid, text, text, date) TO authenticated, service_role;

-- ─── 13. COMBINED SPA + BOUTIQUE ATOMIC CHECKOUT RPC ───────────────────────────
CREATE OR REPLACE FUNCTION public.post_order_payment_with_boutique_atomic(
  p_order_id uuid,
  p_idempotency_key text,
  p_payments jsonb,
  p_retail_items jsonb DEFAULT '[]'::jsonb,
  p_attached_boutique_order_id uuid DEFAULT NULL,
  p_discount_selections jsonb DEFAULT NULL,
  p_discount_quote_version text DEFAULT NULL,
  p_business_date date DEFAULT NULL,
  p_external_reference text DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
  v_order public.booking_orders;
  v_customer public.customers;
  v_existing_tx public.financial_transactions;
  v_attached public.boutique_orders;
  v_pos_order_id UUID;
  v_pos_order_num TEXT;
  v_item RECORD;
  v_req JSONB;
  v_sku TEXT;
  v_qty INTEGER;
  v_product public.boutique_products;
  v_inv public.boutique_branch_inventory;
  v_line_total NUMERIC(10,2);
  v_pos_subtotal NUMERIC(10,2) := 0;
  v_seq INTEGER;
  v_quote JSONB;
  v_line JSONB;
  v_result JSONB;
  v_items_snapshot JSONB;
  v_discount_items JSONB;
  v_receipt JSONB;
  v_saved_audit public.order_discount_audits;
  v_tx_id UUID;
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('idem_cf4_' || p_idempotency_key));

  SELECT * INTO v_order FROM public.booking_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND'; END IF;

  v_staff := boutique_private.require_staff(v_order.branch_id, false);
  IF v_staff.system_role NOT IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm') THEN
    RAISE EXCEPTION 'PAYMENT_ROLE_UNAUTHORIZED';
  END IF;

  SELECT * INTO v_existing_tx FROM public.financial_transactions WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    v_result := public.post_order_payment_atomic(
      p_order_id, p_idempotency_key, p_payments, NULL, p_business_date, p_external_reference, p_notes
    );
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'description', description, 'amount', amount, 'charge_type', charge_type
    ) ORDER BY sequence NULLS LAST, id), '[]'::jsonb)
    INTO v_items_snapshot FROM public.order_payable_items WHERE order_id = p_order_id;
    SELECT * INTO v_saved_audit FROM public.order_discount_audits WHERE idempotency_key = p_idempotency_key;
    IF FOUND AND v_saved_audit.committed_receipt IS NOT NULL THEN
      RETURN v_saved_audit.committed_receipt || jsonb_build_object('payable_items', v_items_snapshot, 'is_idempotent_replay', true);
    END IF;
    RETURN v_result || jsonb_build_object('payable_items', v_items_snapshot);
  END IF;

  PERFORM boutique_private.release_expired_orders(v_order.branch_id);

  PERFORM 1 FROM public.bookings WHERE order_id = p_order_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.order_payable_items WHERE order_id = p_order_id ORDER BY id FOR UPDATE;

  IF NOT EXISTS (SELECT 1 FROM public.bookings WHERE order_id = p_order_id AND status NOT IN ('cancelled', 'no_show', 'expired')) THEN
    RAISE EXCEPTION 'ORDER_NOT_PAYABLE';
  END IF;

  -- Evaluate discounts BEFORE materializing unmaterialized order_payable_items so quote_order_discounts
  -- sees the exact same item list and computes the exact same version hash as the pre-payment quote.
  IF p_discount_selections IS NOT NULL AND jsonb_typeof(p_discount_selections) = 'array' AND jsonb_array_length(p_discount_selections) > 0 THEN
    v_quote := public.quote_order_discounts(p_order_id, p_discount_selections);
    IF p_discount_quote_version IS NOT NULL AND (v_quote->>'version') IS DISTINCT FROM p_discount_quote_version THEN
      RAISE EXCEPTION 'STALE_DISCOUNT_QUOTE';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.order_payable_items WHERE order_id = p_order_id) THEN
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      )
      SELECT p_order_id, (x->>'bookingId')::uuid, x->>'itemType', x->>'description',
             (x->>'amount')::numeric, 'PHP', ordinality::integer,
             CASE WHEN x->>'bookingId' IS NULL THEN 'booking_order' ELSE 'booking' END,
             (x->>'bookingId')::uuid, v_staff.id
      FROM jsonb_array_elements(v_quote->'items') WITH ORDINALITY AS q(x, ordinality);
    END IF;
    FOR v_line IN SELECT * FROM jsonb_array_elements(v_quote->'discounts')
    LOOP
      SELECT COALESCE(MAX(sequence), 0) + 1 INTO v_seq FROM public.order_payable_items WHERE order_id = p_order_id;
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      ) VALUES (
        p_order_id, (v_line->>'bookingId')::uuid, 'discount',
        (CASE v_line->>'category' WHEN 'senior' THEN 'Senior Citizen 20%' WHEN 'pwd' THEN 'PWD 20%' ELSE 'VIP 10%' END)
        || ' — ' || (v_line->>'recipientName'),
        -(v_line->>'amount')::numeric, 'PHP', v_seq,
        'attested_service_discount', (v_line->>'bookingId')::uuid, v_staff.id
      );
    END LOOP;
  ELSIF NOT EXISTS (SELECT 1 FROM public.order_payable_items WHERE order_id = p_order_id) THEN
    IF EXISTS (
      SELECT 1 FROM public.bookings
      WHERE order_id = p_order_id
        AND status NOT IN ('cancelled', 'no_show', 'expired')
        AND COALESCE((metadata->>'price_paid') ~ '^[0-9]+([.][0-9]{1,2})?$', false) = false
    ) THEN
      RAISE EXCEPTION 'BOOKING_PRICE_SNAPSHOT_REQUIRED';
    END IF;

    INSERT INTO public.order_payable_items (
      order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
    )
    SELECT p_order_id, b.id, 'service', COALESCE(s.name, 'Spa Service'),
           (b.metadata->>'price_paid')::numeric, 'PHP',
           ROW_NUMBER() OVER (ORDER BY b.id)::integer, 'booking', b.id, v_staff.id
    FROM public.bookings b
    LEFT JOIN public.services s ON s.id = b.service_id
    WHERE b.order_id = p_order_id
      AND b.status NOT IN ('cancelled', 'no_show', 'expired')
      AND (b.metadata->>'price_paid')::numeric > 0;

    IF COALESCE((v_order.metadata->>'home_service_fee')::numeric, 0) > 0 THEN
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      ) VALUES (
        p_order_id, NULL, 'home_service_fee', 'Home Service travel',
        (v_order.metadata->>'home_service_fee')::numeric, 'PHP',
        (SELECT COALESCE(MAX(sequence), 0) + 1 FROM public.order_payable_items WHERE order_id = p_order_id),
        'booking_order', p_order_id, v_staff.id
      );
    END IF;
  END IF;

  SELECT * INTO v_customer FROM public.customers WHERE id = v_order.organizer_customer_id;

  IF p_attached_boutique_order_id IS NOT NULL THEN
    SELECT * INTO v_attached FROM public.boutique_orders WHERE id = p_attached_boutique_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'BOUTIQUE_ORDER_NOT_FOUND'; END IF;
    IF v_attached.branch_id IS DISTINCT FROM v_order.branch_id THEN RAISE EXCEPTION 'BRANCH_UNAUTHORIZED'; END IF;
    IF v_attached.payment_status = 'paid' THEN RAISE EXCEPTION 'BOUTIQUE_ORDER_ALREADY_PAID'; END IF;
    IF v_attached.status IN ('cancelled', 'expired', 'completed') THEN RAISE EXCEPTION 'BOUTIQUE_ORDER_NOT_PAYABLE'; END IF;
    IF v_attached.booking_order_id IS NOT NULL AND v_attached.booking_order_id IS DISTINCT FROM p_order_id THEN
      RAISE EXCEPTION 'BOUTIQUE_ORDER_ALREADY_ATTACHED';
    END IF;

    FOR v_item IN
      SELECT COALESCE(sku, sku_snapshot) AS item_sku,
             COALESCE(product_name, product_name_snapshot) AS item_name,
             quantity, line_total, track_inventory
      FROM public.boutique_order_items
      WHERE boutique_order_id = v_attached.id
      ORDER BY COALESCE(sku, sku_snapshot), id
    LOOP
      IF v_item.track_inventory THEN
        SELECT * INTO v_inv
        FROM public.boutique_branch_inventory
        WHERE branch_id = v_order.branch_id AND sku = v_item.item_sku
        FOR UPDATE;

        IF NOT FOUND OR v_inv.on_hand < v_item.quantity OR v_inv.reserved < v_item.quantity THEN
          RAISE EXCEPTION 'STOCK_MISMATCH: Reserved inventory missing for %.', v_item.item_name;
        END IF;

        UPDATE public.boutique_branch_inventory
        SET on_hand = on_hand - v_item.quantity, reserved = reserved - v_item.quantity, updated_at = now()
        WHERE id = v_inv.id RETURNING * INTO v_inv;

        INSERT INTO public.boutique_stock_movements (
          branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
          balance_on_hand, balance_reserved, boutique_order_id, booking_order_id, reason, created_by
        ) VALUES (
          v_order.branch_id, v_inv.product_id, v_item.item_sku, 'sale_deduction', -v_item.quantity, -v_item.quantity,
          v_inv.on_hand, v_inv.reserved, v_attached.id, p_order_id,
          'Attached online boutique pickup settled in spa checkout', v_staff.id
        );
      END IF;

      SELECT COALESCE(MAX(sequence), 0) + 1 INTO v_seq FROM public.order_payable_items WHERE order_id = p_order_id;
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      ) VALUES (
        p_order_id, NULL, 'retail_product',
        v_item.item_name || ' × ' || v_item.quantity || ' (' || v_attached.order_number || ')',
        v_item.line_total, 'PHP', v_seq, 'retail_sale', v_attached.id, v_staff.id
      );
    END LOOP;

    UPDATE public.boutique_orders
    SET booking_order_id = p_order_id, status = 'completed', payment_status = 'paid',
        amount_paid = GREATEST(total_amount, subtotal_amount, subtotal),
        paid_at = now(), completed_at = now(), fulfilled_by = v_staff.id, fulfilled_at = now(), updated_at = now()
    WHERE id = v_attached.id;
  END IF;

  IF p_retail_items IS NOT NULL AND jsonb_typeof(p_retail_items) = 'array' AND jsonb_array_length(p_retail_items) > 0 THEN
    v_pos_order_num := boutique_private.generate_order_number();
    INSERT INTO public.boutique_orders (
      order_number, branch_id, source, customer_id, customer_name, customer_phone,
      status, payment_status, subtotal, subtotal_amount, discount_amount, voucher_discount_amount,
      total_amount, amount_paid, booking_order_id, idempotency_key, created_by, paid_at, completed_at, fulfilled_by, fulfilled_at
    ) VALUES (
      v_pos_order_num, v_order.branch_id, 'combined_checkout', v_order.organizer_customer_id,
      COALESCE(v_customer.full_name, 'Guest'), v_customer.phone,
      'completed', 'paid', 0, 0, 0, 0, 0, 0,
      p_order_id, p_idempotency_key || ':combined_retail', v_staff.id, now(), now(), v_staff.id, now()
    ) RETURNING id INTO v_pos_order_id;

    FOR v_req IN
      SELECT value FROM jsonb_array_elements(p_retail_items) AS value
      ORDER BY COALESCE(value->>'sku', '')
    LOOP
      v_sku := btrim(COALESCE(v_req->>'sku', ''));
      v_qty := COALESCE((v_req->>'quantity')::integer, 0);
      IF v_sku = '' OR v_qty <= 0 THEN RAISE EXCEPTION 'INVALID_ITEM_QUANTITY'; END IF;

      SELECT * INTO v_product FROM public.boutique_products WHERE sku = v_sku;
      IF NOT FOUND OR v_product.is_active IS DISTINCT FROM true THEN RAISE EXCEPTION 'PRODUCT_UNAVAILABLE: %', v_sku; END IF;
      IF v_product.sku_type = 'voucher' OR v_product.track_inventory IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'USE_GIFT_VOUCHER_ISSUANCE';
      END IF;

      SELECT * INTO v_inv
      FROM public.boutique_branch_inventory
      WHERE branch_id = v_order.branch_id AND product_id = v_product.id
      FOR UPDATE;

      IF NOT FOUND OR v_inv.is_available IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'BRANCH_PRODUCT_UNAVAILABLE: % is unavailable at this branch.', v_product.name;
      END IF;
      IF (v_inv.on_hand - v_inv.reserved) < v_qty THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Only % available of %.', GREATEST(0, v_inv.on_hand - v_inv.reserved), v_product.name;
      END IF;

      UPDATE public.boutique_branch_inventory SET on_hand = on_hand - v_qty, updated_at = now()
      WHERE id = v_inv.id RETURNING * INTO v_inv;

      v_line_total := v_product.retail_price * v_qty;
      v_pos_subtotal := v_pos_subtotal + v_line_total;

      INSERT INTO public.boutique_order_items (
        boutique_order_id, product_id, sku_snapshot, product_name_snapshot,
        sku, product_name, sku_type, quantity, unit_price, line_total, track_inventory
      ) VALUES (
        v_pos_order_id, v_product.id, v_sku, v_product.name,
        v_sku, v_product.name, v_product.sku_type, v_qty, v_product.retail_price, v_line_total, true
      );

      INSERT INTO public.boutique_stock_movements (
        branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
        balance_on_hand, balance_reserved, boutique_order_id, booking_order_id, reason, created_by
      ) VALUES (
        v_order.branch_id, v_product.id, v_sku, 'sale_deduction', -v_qty, 0,
        v_inv.on_hand, v_inv.reserved, v_pos_order_id, p_order_id,
        'Boutique add-on during spa checkout', v_staff.id
      );

      SELECT COALESCE(MAX(sequence), 0) + 1 INTO v_seq FROM public.order_payable_items WHERE order_id = p_order_id;
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      ) VALUES (
        p_order_id, NULL, 'retail_product', v_product.name || ' × ' || v_qty,
        v_line_total, 'PHP', v_seq, 'retail_sale', v_pos_order_id, v_staff.id
      );
    END LOOP;

    UPDATE public.boutique_orders
    SET subtotal = v_pos_subtotal, subtotal_amount = v_pos_subtotal,
        total_amount = v_pos_subtotal, amount_paid = v_pos_subtotal, updated_at = now()
    WHERE id = v_pos_order_id;
  END IF;

  v_result := public.post_order_payment_atomic(
    p_order_id, p_idempotency_key, p_payments, NULL, p_business_date, p_external_reference, p_notes
  );
  v_tx_id := (v_result->>'transaction_id')::uuid;

  IF p_attached_boutique_order_id IS NOT NULL THEN
    UPDATE public.boutique_orders SET financial_transaction_id = v_tx_id WHERE id = p_attached_boutique_order_id;
    UPDATE public.boutique_stock_movements SET financial_transaction_id = v_tx_id
    WHERE boutique_order_id = p_attached_boutique_order_id AND financial_transaction_id IS NULL;
  END IF;

  IF v_pos_order_id IS NOT NULL THEN
    UPDATE public.boutique_orders SET financial_transaction_id = v_tx_id WHERE id = v_pos_order_id;
    UPDATE public.boutique_stock_movements SET financial_transaction_id = v_tx_id
    WHERE boutique_order_id = v_pos_order_id AND financial_transaction_id IS NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', id, 'description', description, 'amount', amount, 'charge_type', charge_type
  ) ORDER BY sequence NULLS LAST, id), '[]'::jsonb),
  COALESCE(jsonb_agg(jsonb_build_object(
    'description', description, 'amount', amount
  ) ORDER BY sequence NULLS LAST, id), '[]'::jsonb)
  INTO v_items_snapshot, v_discount_items FROM public.order_payable_items WHERE order_id = p_order_id;

  IF v_quote IS NOT NULL THEN
    v_receipt := v_result || jsonb_build_object(
      'discount_receipt',
      jsonb_build_object(
        'items', v_discount_items,
        'discounts', v_quote->'discounts',
        'subtotal', v_quote->'subtotal',
        'discountAmount', v_quote->'discountAmount',
        'alreadyPaid', v_quote->'alreadyPaid'
      )
    );
    INSERT INTO public.order_discount_audits (
      order_id, branch_id, actor_staff_id, idempotency_key, quote_version,
      selections, calculation, payment_transaction_id, committed_receipt
    ) VALUES (
      p_order_id, v_order.branch_id, v_staff.id, p_idempotency_key,
      COALESCE(p_discount_quote_version, v_quote->>'version'),
      v_quote->'selections', v_quote, v_tx_id,
      v_receipt
    );
    RETURN v_receipt || jsonb_build_object('payable_items', v_items_snapshot);
  END IF;

  RETURN v_result || jsonb_build_object('payable_items', v_items_snapshot);
END;
$$;
REVOKE ALL ON FUNCTION public.post_order_payment_with_boutique_atomic(uuid, text, jsonb, jsonb, uuid, jsonb, text, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_order_payment_with_boutique_atomic(uuid, text, jsonb, jsonb, uuid, jsonb, text, date, text, text) TO authenticated, service_role;

-- ─── 14. GIFT VOUCHER ISSUANCE & REDEMPTION RPCs ─────────────────────────────
CREATE OR REPLACE FUNCTION public.crm_issue_gift_voucher_atomic(
  p_branch_id uuid,
  p_option_key text,
  p_recipient_name text DEFAULT NULL,
  p_purchaser_name text DEFAULT NULL,
  p_payments jsonb DEFAULT '[]'::jsonb,
  p_idempotency_key text DEFAULT NULL,
  p_business_date date DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
  v_existing public.boutique_gift_vouchers;
  v_amount NUMERIC(10,2);
  v_format TEXT;
  v_code TEXT;
  v_voucher_id UUID;
  v_tx_result JSONB;
  v_tx_id UUID;
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('idem_gc_' || p_idempotency_key));
  v_staff := boutique_private.require_staff(p_branch_id, false);

  SELECT * INTO v_existing FROM public.boutique_gift_vouchers WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'is_idempotent_replay', true,
      'voucher_id', v_existing.id, 'voucher_code', v_existing.voucher_code,
      'initial_amount', COALESCE(v_existing.initial_amount, v_existing.initial_value),
      'transaction_id', v_existing.issuance_transaction_id
    );
  END IF;

  v_amount := boutique_private.resolve_gift_option_price(p_option_key);
  IF v_amount IS NULL THEN RAISE EXCEPTION 'INVALID_GIFT_OPTION'; END IF;
  SELECT COALESCE(delivery_format, CASE WHEN p_option_key LIKE '%physical%' THEN 'Physical In-Spa Card' ELSE 'Virtual E-Card' END)
  INTO v_format
  FROM public.boutique_gift_denominations
  WHERE option_key = p_option_key;
  v_format := COALESCE(v_format, CASE WHEN p_option_key LIKE '%physical%' THEN 'Physical In-Spa Card' ELSE 'Virtual E-Card' END);
  v_code := 'CWL-GC-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  INSERT INTO public.boutique_gift_vouchers (
    voucher_code, option_key, delivery_format, branch_id, recipient_name, purchaser_name,
    initial_value, initial_amount, remaining_balance, status, idempotency_key, issued_by, notes
  ) VALUES (
    v_code, p_option_key, v_format, p_branch_id,
    NULLIF(btrim(COALESCE(p_recipient_name, '')), ''),
    NULLIF(btrim(COALESCE(p_purchaser_name, '')), ''),
    v_amount, v_amount, v_amount, 'active', p_idempotency_key, v_staff.id,
    NULLIF(btrim(COALESCE(p_notes, '')), '')
  ) RETURNING id INTO v_voucher_id;

  v_tx_result := boutique_private.validate_and_post_payment(
    p_branch_id, v_staff.id, 'voucher_sale', 'retail_sale', v_voucher_id::text, v_amount,
    p_idempotency_key, p_payments, p_business_date, v_code,
    COALESCE(NULLIF(btrim(COALESCE(p_notes, '')), ''), 'Gift Certificate Sale: ' || v_code)
  );
  v_tx_id := (v_tx_result->>'transaction_id')::uuid;

  UPDATE public.boutique_gift_vouchers SET issuance_transaction_id = v_tx_id WHERE id = v_voucher_id;

  RETURN jsonb_build_object(
    'ok', true, 'is_idempotent_replay', false,
    'voucher_id', v_voucher_id, 'voucher_code', v_code,
    'initial_amount', v_amount, 'delivery_format', v_format,
    'transaction_id', v_tx_id, 'movements', v_tx_result->'movements'
  );
END;
$$;
REVOKE ALL ON FUNCTION public.crm_issue_gift_voucher_atomic(uuid, text, text, text, jsonb, text, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_issue_gift_voucher_atomic(uuid, text, text, text, jsonb, text, date, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.crm_redeem_gift_voucher_atomic(
  p_branch_id uuid,
  p_voucher_code text,
  p_redeem_amount numeric,
  p_idempotency_key text,
  p_booking_order_id uuid DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
  v_existing public.boutique_voucher_redemptions;
  v_voucher public.boutique_gift_vouchers;
  v_next_balance NUMERIC(10,2);
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED'; END IF;
  v_staff := boutique_private.require_staff(p_branch_id, false);

  SELECT * INTO v_existing FROM public.boutique_voucher_redemptions WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'is_idempotent_replay', true,
      'deducted_amount', v_existing.redeemed_amount, 'remaining_balance', v_existing.balance_after
    );
  END IF;

  IF p_redeem_amount IS NULL OR p_redeem_amount <= 0 THEN RAISE EXCEPTION 'INVALID_REDEEM_AMOUNT'; END IF;

  SELECT * INTO v_voucher
  FROM public.boutique_gift_vouchers
  WHERE voucher_code = upper(btrim(COALESCE(p_voucher_code, '')))
  FOR UPDATE;

  IF NOT FOUND OR v_voucher.status NOT IN ('active', 'partially_redeemed') THEN RAISE EXCEPTION 'VOUCHER_UNAVAILABLE'; END IF;
  IF v_voucher.expires_at IS NOT NULL AND v_voucher.expires_at < now() THEN RAISE EXCEPTION 'VOUCHER_EXPIRED'; END IF;
  IF v_voucher.remaining_balance < p_redeem_amount THEN
    RAISE EXCEPTION 'INSUFFICIENT_VOUCHER_BALANCE: Remaining balance is ₱%.', v_voucher.remaining_balance;
  END IF;

  v_next_balance := v_voucher.remaining_balance - p_redeem_amount;
  UPDATE public.boutique_gift_vouchers
  SET remaining_balance = v_next_balance,
      status = CASE WHEN v_next_balance = 0 THEN 'redeemed' ELSE 'partially_redeemed' END,
      redeemed_at = now(), redeemed_by = v_staff.id
  WHERE id = v_voucher.id;

  INSERT INTO public.boutique_voucher_redemptions (
    voucher_id, branch_id, booking_order_id, redeemed_amount,
    balance_after, idempotency_key, redeemed_by
  ) VALUES (
    v_voucher.id, p_branch_id, p_booking_order_id, p_redeem_amount,
    v_next_balance, p_idempotency_key, v_staff.id
  );

  RETURN jsonb_build_object(
    'ok', true, 'is_idempotent_replay', false,
    'voucher_code', v_voucher.voucher_code,
    'deducted_amount', p_redeem_amount, 'remaining_balance', v_next_balance
  );
END;
$$;
REVOKE ALL ON FUNCTION public.crm_redeem_gift_voucher_atomic(uuid, text, numeric, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_redeem_gift_voucher_atomic(uuid, text, numeric, text, uuid) TO authenticated, service_role;

-- ─── 15. EXPIRY SWEEP RPC ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.boutique_release_expired_orders(p_branch_id uuid DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    v_staff := boutique_private.require_staff(p_branch_id, false);
    RETURN boutique_private.release_expired_orders(CASE WHEN v_staff.system_role = 'owner' THEN p_branch_id ELSE v_staff.branch_id END);
  END IF;
  RETURN boutique_private.release_expired_orders(p_branch_id);
END;
$$;
REVOKE ALL ON FUNCTION public.boutique_release_expired_orders(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.boutique_release_expired_orders(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
