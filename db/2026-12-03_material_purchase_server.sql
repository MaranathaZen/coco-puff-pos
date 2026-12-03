-- ============================================================================
-- 2026-12-03  Harga rata-rata bahan dari pembelian dihitung SERVER (tepat sekali)
--
-- Kasus Telur Malang 3 Des: pembelian salah ketik (Rp24.500/gr, +Rp735 jt) di-void
-- 09.53 (trigger rollback_purchase_stock mengurangi total di server dgn benar), lalu
-- pembelian ulang 09.57 dari perangkat gudang yang salinannya masih memuat Rp735 jt:
-- app menghitung total di perangkat lalu MENIMPA materials -> salah lagi (avg Rp629/gr).
-- Sekarang: app mengirim "tambahkan pembelian qty x harga", server menambah total &
-- menghitung avg atomik, tepat sekali (material_cost_ops). Void tetap lewat trigger lama.
-- Pasif sampai app versi baru memanggilnya. Idempoten.
-- ============================================================================

CREATE TABLE IF NOT EXISTS material_cost_ops (
  op_id       text PRIMARY KEY,          -- id antrian sync perangkat
  material_id text NOT NULL,
  qty         numeric NOT NULL,
  unit_cost   numeric NOT NULL,
  ref_id      text,                      -- id pembelian
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE material_cost_ops ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='material_cost_ops' AND policyname='read_all') THEN
    CREATE POLICY read_all ON material_cost_ops FOR SELECT USING (true);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION record_material_purchase(
  p_op_id text, p_material_id text, p_qty numeric, p_unit_cost numeric, p_ref_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result jsonb;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 OR p_unit_cost IS NULL OR p_unit_cost <= 0 THEN
    SELECT to_jsonb(m) INTO result FROM materials m WHERE id = p_material_id;
    RETURN result;
  END IF;
  -- Tepat sekali: dikirim ulang -> jangan tambahkan lagi
  INSERT INTO material_cost_ops (op_id, material_id, qty, unit_cost, ref_id)
  VALUES (p_op_id, p_material_id, p_qty, p_unit_cost, p_ref_id)
  ON CONFLICT (op_id) DO NOTHING;
  IF FOUND THEN
    UPDATE materials SET
      total_qty_purchased  = COALESCE(total_qty_purchased, 0) + p_qty,
      total_cost_purchased = COALESCE(total_cost_purchased, 0) + p_qty * p_unit_cost,
      avg_cost  = (COALESCE(total_cost_purchased, 0) + p_qty * p_unit_cost) / (COALESCE(total_qty_purchased, 0) + p_qty),
      unit_cost = (COALESCE(total_cost_purchased, 0) + p_qty * p_unit_cost) / (COALESCE(total_qty_purchased, 0) + p_qty),
      updated_at = now()
    WHERE id = p_material_id;
  END IF;
  SELECT to_jsonb(m) INTO result FROM materials m WHERE id = p_material_id;
  RETURN result;
END $$;
