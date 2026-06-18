/**
 * routes/payment.js
 *
 * POST /api/checkout          — Buat transaksi baru (anti-spam + unique nominal)
 * GET  /api/payment-status/:id — Polling status transaksi untuk frontend
 */

'use strict';

const express = require('express');
const router  = express.Router();
const db      = require('../db');

// ─── Helper: Calculate QRIS CRC (CCITT-FALSE) ────────────────────────────────

function calculateQRISCRC(str) {
    let crc = 0xFFFF;
    for (let i = 0; i < str.length; i++) {
        crc ^= str.charCodeAt(i) << 8;
        for (let j = 0; j < 8; j++) {
            if ((crc & 0x8000) !== 0) {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc = crc << 1;
            }
        }
    }
    return (crc & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
}

// ─── Helper: Generate Dynamic QRIS ───────────────────────────────────────────

/**
 * Memanipulasi string QRIS Statis (EMVCo) menjadi QRIS Dinamis dengan amount tertentu.
 *
 * Alur:
 * 1. Paksa ubah Tag 01 menjadi Dinamis
 * 2. Buang 4 karakter terakhir (CRC lama, setelah tag "6304")
 * 3. Buang Tag 54 (Transaction Amount) jika sudah ada
 * 4. Sisipkan Tag 54 baru sebelum Tag 58 (Country Code) atau Tag 63 (CRC)
 * 5. Append "6304", hitung CRC16-CCITT via fungsi native, kembalikan string lengkap
 *
 * @param {string} staticQris - String QRIS statis asli (dari env QRIS_STRING_ASLI)
 * @param {number} amount     - Final amount (sudah termasuk unique code)
 * @returns {string} String QRIS dinamis dengan CRC valid
 */
function generateDynamicQRIS(staticQris, amount) {
  // Ubah Indikator Statis menjadi Dinamis
  staticQris = staticQris.replace('010211', '010212');

  // Parse root TLV
  const tags = [];
  let i = 0;
  while (i < staticQris.length) {
    if (i + 4 > staticQris.length) break;
    const tag = staticQris.substring(i, i + 2);
    const len = parseInt(staticQris.substring(i + 2, i + 4), 10);
    if (isNaN(len)) break;
    const val = staticQris.substring(i + 4, i + 4 + len);
    tags.push({ tag, len, val });
    i += 4 + len;
  }

  // Filter out Tag 54 (Transaction Amount) and Tag 63 (CRC)
  const filteredTags = tags.filter(t => t.tag !== '54' && t.tag !== '63');

  // Buat Tag 54 baru
  const amountStr = String(amount);
  const newTag54 = {
    tag: '54',
    len: amountStr.length,
    val: amountStr
  };

  // Cari posisi untuk menyisipkan Tag 54 (sebelum Tag 58)
  let insertIndex = filteredTags.findIndex(t => parseInt(t.tag, 10) >= 58);
  if (insertIndex === -1) {
    filteredTags.push(newTag54);
  } else {
    filteredTags.splice(insertIndex, 0, newTag54);
  }

  // Rekonstruksi string tanpa CRC
  let reconstructed = '';
  for (const t of filteredTags) {
    const lenStr = String(t.len).padStart(2, '0');
    reconstructed += t.tag + lenStr + t.val;
  }

  // Append Tag 63 (CRC) "6304"
  const payload = reconstructed + '6304';
  const checksum = calculateQRISCRC(payload);

  return payload + checksum;
}

// ─── Helper: Generate unique code yang belum dipakai ─────────────────────────

/**
 * Menghasilkan unique_code (1-999) sedemikian sehingga
 * (base_amount + unique_code) belum ada di tabel sebagai transaksi PENDING.
 *
 * @param {number} baseAmount
 * @returns {Promise<{uniqueCode: number, finalAmount: number}>}
 * @throws {Error} jika tidak menemukan slot kosong setelah MAX_RETRIES
 */
async function generateUniqueFinalAmount(baseAmount) {
  const MAX_RETRIES = 20;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const uniqueCode  = Math.floor(Math.random() * 100) + 1; // range 1-100
    const finalAmount = baseAmount + uniqueCode;

    const { rows } = await db.query(
      `SELECT 1 FROM transactions
        WHERE final_amount = $1 AND status = 'PENDING' LIMIT 1`,
      [finalAmount]
    );

    if (rows.length === 0) return { uniqueCode, finalAmount };
  }

  throw new Error(
    'Gagal menemukan unique nominal yang tersedia setelah beberapa percobaan. Coba lagi nanti.'
  );
}

// ─── Routes ───────────────────────────────────────────────────────────────────

/**
 * @swagger
 * /api/checkout:
 *   post:
 *     summary: Buat transaksi pembayaran baru
 *     description: |
 *       Menginisiasi transaksi pembayaran QRIS baru dengan unique nominal.
 *       Sistem secara otomatis menambahkan angka unik (1-999) ke `base_amount`
 *       untuk menghasilkan `final_amount` yang unik dan bisa diidentifikasi.
 *
 *       **Anti-Spam:** Satu `user_id` atau `client_app_id` hanya boleh memiliki
 *       satu transaksi PENDING aktif pada satu waktu.
 *     tags:
 *       - Payment
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [client_app_id, user_id, base_amount]
 *             properties:
 *               client_app_id:
 *                 type: string
 *                 example: app-toko-baju
 *                 description: ID unik dari aplikasi client yang melakukan request
 *               user_id:
 *                 type: string
 *                 example: user-12345
 *                 description: ID unik user yang melakukan pembayaran
 *               base_amount:
 *                 type: integer
 *                 example: 50000
 *                 description: Harga asli (dalam Rupiah, tanpa unique code)
 *     responses:
 *       201:
 *         description: Transaksi berhasil dibuat
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 data:
 *                   type: object
 *                   properties:
 *                     transaction_id:
 *                       type: string
 *                       format: uuid
 *                     status:
 *                       type: string
 *                       example: PENDING
 *                     base_amount:
 *                       type: integer
 *                       example: 50000
 *                     unique_code:
 *                       type: integer
 *                       example: 123
 *                     final_amount:
 *                       type: integer
 *                       example: 50123
 *                       description: Nominal yang harus ditransfer (sudah termasuk unique code)
 *                     qris_string:
 *                       type: string
 *                       description: String QRIS dinamis siap scan (hanya ada jika QRIS_STRING_ASLI dikonfigurasi)
 *                     payment_window_seconds:
 *                       type: integer
 *                       example: 300
 *                     expires_at:
 *                       type: string
 *                       format: date-time
 *       400:
 *         description: Validasi gagal atau Anti-Spam terdeteksi
 *       503:
 *         description: Tidak bisa generate unique nominal (semua slot penuh)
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

  // ── 2. Anti-Spam ───────────────────────────────────────────────────────────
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
        id:           existing.id,
        final_amount: existing.final_amount,
        created_at:   existing.created_at,
      },
    });
  }

  // ── 3. Generate unique code & final amount ─────────────────────────────────
  let uniqueCode, finalAmount;
  try {
    ({ uniqueCode, finalAmount } = await generateUniqueFinalAmount(parsedAmount));
  } catch (genErr) {
    console.error('[Checkout] Generate unique code error:', genErr.message);
    return res.status(503).json({ success: false, error: genErr.message });
  }

  // ── 4. Generate QRIS Dinamis (sebelum INSERT, agar bisa di-return bersamaan) ─
  let qris_string = null;
  if (process.env.QRIS_STRING_ASLI) {
    try {
      qris_string = generateDynamicQRIS(process.env.QRIS_STRING_ASLI, finalAmount);
    } catch (qrisErr) {
      // Jangan gagalkan transaksi hanya karena QRIS generation error
      console.error('[Checkout] QRIS generation error:', qrisErr.message);
    }
  }

  // ── 5. Simpan transaksi ke DB ──────────────────────────────────────────────
  const expiryMinutes = parseInt(process.env.TRANSACTION_EXPIRY_MINUTES || '10', 10);

  const insertResult = await db.query(
    `INSERT INTO transactions
       (client_app_id, user_id, base_amount, unique_code, final_amount, status)
     VALUES ($1, $2, $3, $4, $5, 'PENDING')
     RETURNING id, client_app_id, user_id, base_amount, unique_code,
               final_amount, status, created_at`,
    [client_app_id, user_id, parsedAmount, uniqueCode, finalAmount]
  );

  const transaction = insertResult.rows[0];

  // ── 6. Response ────────────────────────────────────────────────────────────
  return res.status(201).json({
    success: true,
    message: 'Transaksi berhasil dibuat. Segera lakukan pembayaran.',
    data: {
      transaction_id:         transaction.id,
      client_app_id:          transaction.client_app_id,
      user_id:                transaction.user_id,
      base_amount:            transaction.base_amount,
      unique_code:            transaction.unique_code,
      final_amount:           transaction.final_amount,
      qris_string,                                        // null jika QRIS_STRING_ASLI belum diset
      status:                 transaction.status,
      created_at:             transaction.created_at,
      payment_window_seconds: 5 * 60,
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

/**
 * @swagger
 * /api/payment-status/{id}:
 *   get:
 *     summary: Cek status transaksi (untuk polling frontend)
 *     description: |
 *       Endpoint ringan yang di-hit frontend setiap ~5 detik untuk mengecek
 *       apakah status transaksi sudah berubah. Hentikan polling jika `status`
 *       adalah `PAID` atau `EXPIRED`.
 *     tags:
 *       - Payment
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: transaction_id yang didapat dari POST /api/checkout
 *         example: 434e5418-b0f1-4db2-960d-ea2f2cd834e8
 *     responses:
 *       200:
 *         description: Data status transaksi
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 data:
 *                   type: object
 *                   properties:
 *                     id:
 *                       type: string
 *                       format: uuid
 *                     status:
 *                       type: string
 *                       enum: [PENDING, PAID, EXPIRED, FAILED]
 *                       example: PENDING
 *                     final_amount:
 *                       type: integer
 *                       example: 50123
 *                     created_at:
 *                       type: string
 *                       format: date-time
 *       400:
 *         description: Format transaction_id bukan UUID yang valid
 *       404:
 *         description: Transaksi tidak ditemukan
 */
router.get('/payment-status/:id', async (req, res) => {
  const { id } = req.params;

  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_REGEX.test(id)) {
    return res.status(400).json({
      success: false,
      error: 'Format transaction_id tidak valid. Harus berupa UUID.',
    });
  }

  const { rows } = await db.query(
    `SELECT id, status, final_amount, created_at
       FROM transactions
      WHERE id = $1
      LIMIT 1`,
    [id]
  );

  if (rows.length === 0) {
    return res.status(404).json({
      success: false,
      error: `Transaksi dengan id "${id}" tidak ditemukan.`,
    });
  }

  const trx = rows[0];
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
