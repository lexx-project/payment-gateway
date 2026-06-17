-- ============================================================
-- Migration: 001_create_transactions.sql
-- Payment Gateway - Tabel utama transaksi QRIS Statis
-- ============================================================

CREATE TABLE IF NOT EXISTS transactions (
  id            UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  client_app_id VARCHAR(100)  NOT NULL,
  user_id       VARCHAR(100)  NOT NULL,
  base_amount   INTEGER       NOT NULL CHECK (base_amount > 0),
  unique_code   INTEGER       NOT NULL CHECK (unique_code BETWEEN 1 AND 999),
  final_amount  INTEGER       NOT NULL,
  status        VARCHAR(10)   NOT NULL DEFAULT 'PENDING'
                  CHECK (status IN ('PENDING', 'PAID', 'EXPIRED', 'FAILED')),
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  -- Invariant: final_amount harus selalu base_amount + unique_code
  CONSTRAINT chk_final_amount CHECK (final_amount = base_amount + unique_code)
);

-- ============================================================
-- INDEX untuk optimasi query kritis
-- ============================================================

-- 1. Cek apakah final_amount tertentu sedang PENDING
--    Dipakai: validasi unique nominal saat checkout
CREATE INDEX IF NOT EXISTS idx_transactions_final_amount_status
  ON transactions (final_amount, status);

-- 2. Cek apakah user_id tertentu sudah punya transaksi PENDING
--    Dipakai: anti-spam / rate-limiting per user
CREATE INDEX IF NOT EXISTS idx_transactions_user_id_status
  ON transactions (user_id, status);

-- 3. Cek apakah client_app_id tertentu sudah punya transaksi PENDING
--    Dipakai: anti-spam / rate-limiting per aplikasi client
CREATE INDEX IF NOT EXISTS idx_transactions_client_app_id_status
  ON transactions (client_app_id, status);

-- 4. Cleanup job: cari PENDING yang sudah kadaluarsa (> 10 menit)
--    Dipakai: GET /api/internal/cleanup (dipanggil external cron)
--    Partial index hanya untuk baris PENDING agar lebih efisien
CREATE INDEX IF NOT EXISTS idx_transactions_pending_created_at
  ON transactions (created_at)
  WHERE status = 'PENDING';
