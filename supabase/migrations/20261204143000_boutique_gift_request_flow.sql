-- Dedicated Public Gift Certificate Request -> CRM Issuance Flow
-- Separates non-stock Gift Certificates from the physical pickup shopping cart.

-- 1. Reject voucher SKUs inside physical pickup cart RPC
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
  v_branch public.branches;
  v_existing public.boutique_orders;
  v_order_id UUID;
  v_order_number TEXT;
  v_reserved_until TIMESTAMPTZ := now() + make_interval(hours => GREATEST(1, LEAST(168, COALESCE(p_hold_hours, 48))));
  v_clean_name TEXT := btrim(COALESCE(p_customer_name, ''));
  v_clean_phone TEXT := btrim(COALESCE(p_customer_phone, ''));
  v_norm_phone TEXT := regexp_replace(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
  v_req JSONB;
  v_sku TEXT;
  v_qty INTEGER;
  v_option_key TEXT;
  v_product public.boutique_products;
  v_inv public.boutique_branch_inventory;
  v_unit_price NUMERIC(10,2);
  v_line_total NUMERIC(10,2);
  v_subtotal NUMERIC(10,2) := 0;
  v_items_out JSONB := '[]'::jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED';
  END IF;
  IF v_clean_name = '' THEN RAISE EXCEPTION 'CUSTOMER_NAME_REQUIRED'; END IF;
  IF length(v_norm_phone) < 7 THEN RAISE EXCEPTION 'CUSTOMER_PHONE_REQUIRED'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'ITEMS_REQUIRED';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('pub_btq_' || p_idempotency_key));

  SELECT * INTO v_existing FROM public.boutique_orders WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'is_idempotent_replay', true,
      'order_id', v_existing.id,
      'order_number', v_existing.order_number,
      'branch_id', v_existing.branch_id,
      'status', v_existing.status,
      'payment_status', v_existing.payment_status,
      'total_amount', v_existing.total_amount,
      'reserved_until', v_existing.reserved_until
    );
  END IF;

  SELECT * INTO v_branch FROM public.branches WHERE id = p_branch_id AND is_active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'BRANCH_UNAVAILABLE'; END IF;

  PERFORM boutique_private.release_expired_orders(p_branch_id);

  v_order_number := boutique_private.generate_order_number();
  INSERT INTO public.boutique_orders (
    order_number, branch_id, source, customer_name, customer_phone, normalized_phone,
    customer_notes, status, payment_status, subtotal, subtotal_amount,
    discount_amount, voucher_discount_amount, total_amount, amount_paid,
    reserved_until, idempotency_key
  ) VALUES (
    v_order_number, p_branch_id, 'online_pickup', v_clean_name, v_clean_phone, v_norm_phone,
    NULLIF(btrim(COALESCE(p_notes, '')), ''), 'pending_pickup', 'unpaid', 0, 0, 0, 0, 0, 0,
    v_reserved_until, p_idempotency_key
  ) RETURNING id INTO v_order_id;

  FOR v_req IN
    SELECT value FROM jsonb_array_elements(p_items) AS value
    ORDER BY COALESCE(value->>'sku', ''), COALESCE(value->>'option_key', '')
  LOOP
    v_sku := btrim(COALESCE(v_req->>'sku', ''));
    v_qty := COALESCE((v_req->>'quantity')::integer, 0);
    v_option_key := NULLIF(btrim(COALESCE(v_req->>'option_key', '')), '');
    IF v_sku = '' OR v_qty <= 0 OR v_qty > 50 THEN RAISE EXCEPTION 'INVALID_ITEM_QUANTITY'; END IF;

    SELECT * INTO v_product FROM public.boutique_products WHERE sku = v_sku;
    IF NOT FOUND OR v_product.is_active IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'PRODUCT_UNAVAILABLE: %', v_sku;
    END IF;

    IF v_product.sku_type = 'voucher' THEN
      RAISE EXCEPTION 'USE_GIFT_REQUEST_FLOW: Gift Certificates use the direct Gift Certificate request form.';
    END IF;

    v_unit_price := v_product.retail_price;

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

-- 2. Dedicated public Gift Certificate request RPC (non-stock, direct to CRM)
CREATE OR REPLACE FUNCTION public.public_create_gift_certificate_request_atomic(
  p_branch_id uuid,
  p_option_key text,
  p_purchaser_name text,
  p_purchaser_phone text,
  p_recipient_name text DEFAULT NULL,
  p_gift_message text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch public.branches;
  v_product public.boutique_products;
  v_denom public.boutique_gift_denominations;
  v_existing public.boutique_orders;
  v_order_id UUID;
  v_order_number TEXT;
  v_clean_buyer TEXT := btrim(COALESCE(p_purchaser_name, ''));
  v_clean_phone TEXT := btrim(COALESCE(p_purchaser_phone, ''));
  v_norm_phone TEXT := regexp_replace(COALESCE(p_purchaser_phone, ''), '[^0-9]', '', 'g');
  v_clean_recipient TEXT := NULLIF(btrim(COALESCE(p_recipient_name, '')), '');
  v_clean_msg TEXT := NULLIF(btrim(COALESCE(p_gift_message, '')), '');
  v_amount NUMERIC(10,2);
  v_format TEXT;
  v_combined_notes TEXT;
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED';
  END IF;
  IF v_clean_buyer = '' THEN RAISE EXCEPTION 'CUSTOMER_NAME_REQUIRED'; END IF;
  IF length(v_norm_phone) < 7 THEN RAISE EXCEPTION 'CUSTOMER_PHONE_REQUIRED'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('pub_gft_' || p_idempotency_key));

  SELECT * INTO v_existing FROM public.boutique_orders WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    SELECT b.* INTO v_branch FROM public.branches b WHERE b.id = v_existing.branch_id;
    RETURN jsonb_build_object(
      'ok', true,
      'is_idempotent_replay', true,
      'request_id', v_existing.id,
      'request_number', v_existing.order_number,
      'branch_id', v_existing.branch_id,
      'branch_name', COALESCE(v_branch.name, ''),
      'amount', v_existing.total_amount,
      'status', v_existing.status
    );
  END IF;

  SELECT * INTO v_branch FROM public.branches WHERE id = p_branch_id AND is_active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'BRANCH_UNAVAILABLE'; END IF;

  SELECT * INTO v_product FROM public.boutique_products WHERE sku = 'gift-certificate' AND is_active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'GIFT_PRODUCT_UNAVAILABLE'; END IF;

  v_amount := boutique_private.resolve_gift_option_price(COALESCE(p_option_key, ''));
  IF v_amount IS NULL THEN RAISE EXCEPTION 'INVALID_GIFT_OPTION'; END IF;

  SELECT * INTO v_denom FROM public.boutique_gift_denominations WHERE option_key = p_option_key;
  v_format := COALESCE(v_denom.delivery_format, CASE WHEN p_option_key LIKE '%physical%' THEN 'Physical In-Spa Card' ELSE 'Virtual E-Card' END);

  v_combined_notes := concat_ws(
    ' | ',
    CASE WHEN v_clean_recipient IS NOT NULL THEN 'Recipient: ' || v_clean_recipient END,
    CASE WHEN v_clean_msg IS NOT NULL THEN 'Note: ' || v_clean_msg END
  );

  v_order_number := replace(boutique_private.generate_order_number(), 'CRD-BTQ-', 'CRD-GFT-');

  INSERT INTO public.boutique_orders (
    order_number, branch_id, source, customer_name, customer_phone, normalized_phone,
    customer_notes, status, payment_status, subtotal, subtotal_amount,
    discount_amount, voucher_discount_amount, total_amount, amount_paid,
    reserved_until, idempotency_key
  ) VALUES (
    v_order_number, p_branch_id, 'public_gift_request', v_clean_buyer, v_clean_phone, v_norm_phone,
    NULLIF(v_combined_notes, ''), 'pending_issuance', 'unpaid', v_amount, v_amount, 0, 0, v_amount, 0,
    NULL, p_idempotency_key
  ) RETURNING id INTO v_order_id;

  INSERT INTO public.boutique_order_items (
    boutique_order_id, product_id, sku_snapshot, product_name_snapshot,
    sku, product_name, sku_type, option_key, quantity, unit_price, line_total, track_inventory
  ) VALUES (
    v_order_id, v_product.id, v_product.sku, v_product.name,
    v_product.sku, v_product.name, 'voucher', p_option_key, 1, v_amount, v_amount, false
  );

  RETURN jsonb_build_object(
    'ok', true,
    'is_idempotent_replay', false,
    'request_id', v_order_id,
    'request_number', v_order_number,
    'branch_id', p_branch_id,
    'branch_name', v_branch.name,
    'option_key', p_option_key,
    'format', v_format,
    'amount', v_amount,
    'purchaser_name', v_clean_buyer,
    'purchaser_phone', v_clean_phone,
    'recipient_name', v_clean_recipient,
    'status', 'pending_issuance'
  );
END;
$$;
REVOKE ALL ON FUNCTION public.public_create_gift_certificate_request_atomic(uuid, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_create_gift_certificate_request_atomic(uuid, text, text, text, text, text, text) TO service_role;

-- 3. Update crm_issue_gift_voucher_atomic to optionally mark a Gift Certificate request fulfilled
DROP FUNCTION IF EXISTS public.crm_issue_gift_voucher_atomic(uuid, text, text, text, jsonb, text, date, text);
CREATE OR REPLACE FUNCTION public.crm_issue_gift_voucher_atomic(
  p_branch_id uuid,
  p_option_key text,
  p_recipient_name text DEFAULT NULL,
  p_purchaser_name text DEFAULT NULL,
  p_payments jsonb DEFAULT '[]'::jsonb,
  p_idempotency_key text DEFAULT NULL,
  p_business_date date DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_request_order_id uuid DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
  v_existing public.boutique_gift_vouchers;
  v_req_order public.boutique_orders;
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
      'delivery_format', v_existing.delivery_format,
      'transaction_id', v_existing.issuance_transaction_id
    );
  END IF;

  IF p_request_order_id IS NOT NULL THEN
    SELECT * INTO v_req_order FROM public.boutique_orders WHERE id = p_request_order_id FOR UPDATE;
    IF NOT FOUND OR v_req_order.source <> 'public_gift_request' THEN
      RAISE EXCEPTION 'GIFT_REQUEST_NOT_FOUND';
    END IF;
    IF v_req_order.branch_id <> p_branch_id THEN
      RAISE EXCEPTION 'BRANCH_UNAUTHORIZED';
    END IF;
    IF v_req_order.status = 'cancelled' THEN
      RAISE EXCEPTION 'GIFT_REQUEST_CANCELLED';
    END IF;
    IF v_req_order.payment_status = 'paid' OR v_req_order.status = 'completed' THEN
      RAISE EXCEPTION 'GIFT_REQUEST_ALREADY_FULFILLED';
    END IF;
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

  IF p_request_order_id IS NOT NULL THEN
    UPDATE public.boutique_orders
    SET status = 'completed',
        payment_status = 'paid',
        payment_reference = v_code,
        subtotal = v_amount,
        subtotal_amount = v_amount,
        total_amount = v_amount,
        amount_paid = v_amount,
        paid_at = now(),
        completed_at = now(),
        financial_transaction_id = v_tx_id,
        fulfilled_by = v_staff.id,
        fulfilled_at = now(),
        updated_at = now()
    WHERE id = p_request_order_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'is_idempotent_replay', false,
    'voucher_id', v_voucher_id, 'voucher_code', v_code,
    'initial_amount', v_amount, 'delivery_format', v_format,
    'transaction_id', v_tx_id, 'movements', v_tx_result->'movements',
    'request_order_id', p_request_order_id
  );
END;
$$;
REVOKE ALL ON FUNCTION public.crm_issue_gift_voucher_atomic(uuid, text, text, text, jsonb, text, date, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_issue_gift_voucher_atomic(uuid, text, text, text, jsonb, text, date, text, uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
