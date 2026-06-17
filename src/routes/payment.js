/**
 * routes/payment.js
 *
 * POST /api/checkout
 * ─────────────────
 * Endpoint untuk client app menginisiasi pembayaran baru.
 *
 * Alur:
 * 1. Validasi input (client_app_id, user_id, base_amount)
 * 2. Anti-spam: tolak jika user/client sudah punya transaksi PENDING
 * 3. Generate unique_code (1-999) dan validasi final_amount belum terpakai
 * 4. Simpan transaksi ke DB dengan status PENDING
 * 5. Kembalikan detail transaksi ke client
 */

'use strict';

const express = require('express');
const router = express.Router();
const db = require('../db');

// ─── Helper: Generate unique code yang belum dipakai ────────────────────────

/**
 * Menghasilkan unique_code (1-999) sedemikian sehingga
 * (base_amount + unique_code) belum ada di tabel sebagai transaksi PENDING.
 *
 * Menggunakan retry loop dengan batas maksimal percobaan untuk mencegah
 * infinite loop jika kebetulan semua 999 slot terpakai.
 *
 * @param {number} baseAmount
 * @returns {Promise<{uniqueCode: number, finalAmount: number}>}
 * @throws {Error} jika tidak menemukan slot kosong setelah MAX_RETRIES
 */
async function generateUniqueFinalAmount(baseAmount) {
  const MAX_RETRIES = 20;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const uniqueCode = Math.floor(Math.random() * 999) + 1; // 1 - 999
    const finalAmount = baseAmount + uniqueCode;

    // Cek apakah final_amount ini sudah ada sebagai PENDING (parameterized query)
    const { rows } = await db.query(
      `SELECT 1
         FROM transactions
        WHERE final_amount = $1
          AND status = 'PENDING'
        LIMIT 1`,
      [finalAmount]
    );

    if (rows.length === 0) {
      // Slot kosong ditemukan!
      return { uniqueCode, finalAmount };
    }
  }

  throw new Error(
    'Gagal menemukan unique nominal yang tersedia setelah beberapa percobaan. Coba lagi nanti.'
  );
}

// ─── Route Handler ────────────────────────────────────────────────────────────

/**
 * POST /api/checkout
 *
 * Request Body (JSON):
 * {
 *   "client_app_id": "app_toko_baju",   // required
 *   "user_id":       "user_123",         // required
 *   "base_amount":   50000               // required, integer > 0
 * }
 */
router.post('/checkout', async (req, res) => {
  const { client_app_id, user_id, base_amount } = req.body;

  // ── 1. Validasi input ──────────────────────────────────────────────────────
  if (!client_app_id || !user_id || base_amount === undefined) {
    return res.status(400).json({
      success: false,
      error: 'Field client_app_id, user_id, dan base_amount wajib diisi.',
    });
  }

  const parsedAmount = parseInt(base_amount, 10);
  if (isNaN(parsedAmount) || parsedAmount <= 0) {
    return res.status(400).json({
      success: false,
      error: 'base_amount harus berupa angka bulat positif.',
    });
  }

  // ── 2. Anti-Spam: cek transaksi PENDING yang sudah ada ────────────────────
  const { rows: existingRows } = await db.query(
    `SELECT id, final_amount, created_at
       FROM transactions
      WHERE (user_id = $1 OR client_app_id = $2)
        AND status = 'PENDING'
      LIMIT 1`,
    [user_id, client_app_id]
  );

  if (existingRows.length > 0) {
    const existing = existingRows[0];
    return res.status(400).json({
      success: false,
      error:
        'Terdapat transaksi PENDING yang belum selesai. ' +
        'Selesaikan atau tunggu hingga transaksi sebelumnya kadaluarsa.',
      existing_transaction: {
        id: existing.id,
        final_amount: existing.final_amount,
        created_at: existing.created_at,
      },
    });
  }

  // ── 3. Generate unique code & final amount ─────────────────────────────────
  let uniqueCode, finalAmount;
  try {
    ({ uniqueCode, finalAmount } = await generateUniqueFinalAmount(parsedAmount));
  } catch (genErr) {
    console.error('[Checkout] Generate unique code error:', genErr.message);
    return res.status(503).json({
      success: false,
      error: genErr.message,
    });
  }

  // ── 4. Simpan transaksi ke DB ──────────────────────────────────────────────
  const expiryMinutes = parseInt(process.env.TRANSACTION_EXPIRY_MINUTES || '10', 10);

  const insertResult = await db.query(
    `INSERT INTO transactions
       (client_app_id, user_id, base_amount, unique_code, final_amount, status)
     VALUES ($1, $2, $3, $4, $5, 'PENDING')
     RETURNING id, client_app_id, user_id, base_amount, unique_code, final_amount,
               status, created_at`,
    [client_app_id, user_id, parsedAmount, uniqueCode, finalAmount]
  );

  const transaction = insertResult.rows[0];

  // ── 5. Response ke client ──────────────────────────────────────────────────
  return res.status(201).json({
    success: true,
    message: 'Transaksi berhasil dibuat. Segera lakukan pembayaran.',
    data: {
      transaction_id: transaction.id,
      client_app_id: transaction.client_app_id,
      user_id: transaction.user_id,
      base_amount: transaction.base_amount,
      unique_code: transaction.unique_code,
      final_amount: transaction.final_amount,
      status: transaction.status,
      created_at: transaction.created_at,
      // Beri tahu client berapa lama window pembayaran (untuk UI timer)
      payment_window_seconds: 5 * 60, // 5 menit untuk UI client
      expires_at: new Date(
        new Date(transaction.created_at).getTime() + expiryMinutes * 60 * 1000
      ).toISOString(),
      instructions: {
        qris_note:
          `Scan QRIS dan transfer tepat Rp ${finalAmount.toLocaleString('id-ID')}. ` +
          `Nominal unik ini digunakan untuk mengidentifikasi pembayaran Anda secara otomatis.`,
      },
    },
  });
});

// ─── Route Handler ────────────────────────────────────────────────────────────

/**
 * GET /api/payment-status/:id
 *
 * Endpoint polling untuk frontend — di-hit setiap ~5 detik untuk mengecek
 * apakah status transaksi sudah berubah menjadi PAID.
 *
 * URL Param:
 *   :id  — transaction_id (UUID) yang didapat dari response POST /api/checkout
 *
 * Response 200:
 * {
 *   "success": true,
 *   "data": { "id", "status", "final_amount", "created_at" }
 * }
 *
 * Response 404:
 *   Transaksi tidak ditemukan.
 *
 * Response 400:
 *   Format :id bukan UUID yang valid.
 */
router.get('/payment-status/:id', async (req, res) => {
  const { id } = req.params;

  // ── Validasi format UUID ───────────────────────────────────────────────────
  // Mencegah query tidak perlu ke DB jika format jelas salah
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_REGEX.test(id)) {
    return res.status(400).json({
      success: false,
      error: 'Format transaction_id tidak valid. Harus berupa UUID.',
    });
  }

  // ── Query ke DB (parameterized) ────────────────────────────────────────────
  const { rows } = await db.query(
    `SELECT id, status, final_amount, created_at
       FROM transactions
      WHERE id = $1
      LIMIT 1`,
    [id]
  );

  // ── 404 jika tidak ditemukan ───────────────────────────────────────────────
  if (rows.length === 0) {
    return res.status(404).json({
      success: false,
      error: `Transaksi dengan id "${id}" tidak ditemukan.`,
    });
  }

  const trx = rows[0];

  // ── 200 OK ─────────────────────────────────────────────────────────────────
  return res.status(200).json({
    success: true,
    data: {
      id:           trx.id,
      status:       trx.status,
      final_amount: trx.final_amount,
      created_at:   trx.created_at,
    },
  });
});

module.exports = router;

