/**
 * routes/webhook.js
 *
 * POST /api/webhook/incoming-fund
 * ────────────────────────────────
 * Endpoint ini dipanggil oleh sistem eksternal (misal: Make.com, Zapier)
 * ketika ada dana masuk yang terdeteksi dari mutasi rekening / notifikasi email.
 *
 * Sistem eksternal mengirim `final_amount` yang masuk, lalu backend
 * mencocokkannya dengan transaksi PENDING, dan mengubah statusnya menjadi PAID.
 *
 * Keamanan:
 * - Wajib menyertakan header `x-webhook-secret` yang sesuai dengan
 *   env variable WEBHOOK_SECRET.
 * - Jika secret tidak cocok → 401 Unauthorized.
 *
 * Request Body (JSON):
 * {
 *   "final_amount": 50123    // Nominal yang diterima persis (sudah termasuk unique code)
 * }
 */

'use strict';

const express = require('express');
const router = express.Router();
const db = require('../db');

// ─── Middleware: Validasi Webhook Secret ─────────────────────────────────────

function validateWebhookSecret(req, res, next) {
  const incomingSecret = req.headers['x-webhook-secret'];
  const expectedSecret = process.env.WEBHOOK_SECRET;

  if (!expectedSecret) {
    console.error('[Webhook] WEBHOOK_SECRET belum diset di environment!');
    return res.status(500).json({ success: false, error: 'Server configuration error.' });
  }

  // Constant-time comparison untuk mencegah timing attack
  const crypto = require('crypto');
  const incomingBuf = Buffer.from(incomingSecret || '', 'utf8');
  const expectedBuf = Buffer.from(expectedSecret, 'utf8');

  if (
    incomingBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(incomingBuf, expectedBuf)
  ) {
    console.warn('[Webhook] Percobaan akses dengan secret yang salah!', {
      ip: req.ip,
      timestamp: new Date().toISOString(),
    });
    return res.status(401).json({ success: false, error: 'Unauthorized: secret tidak valid.' });
  }

  next();
}

// ─── Route Handler ────────────────────────────────────────────────────────────

/**
 * POST /api/webhook/incoming-fund
 *
 * Proses:
 * 1. Validasi secret header (middleware)
 * 2. Validasi body: final_amount harus ada dan berupa integer positif
 * 3. Cari transaksi PENDING dengan final_amount yang cocok
 * 4. Update status menjadi PAID
 * 5. Kembalikan detail transaksi yang berhasil di-mark PAID
 */
/**
 * @swagger
 * /api/webhook/incoming-fund:
 *   post:
 *     summary: Konfirmasi pembayaran masuk (dipanggil sistem eksternal)
 *     description: |
 *       Endpoint ini dipanggil oleh sistem otomasi eksternal (Make.com, Zapier, dll)
 *       ketika mendeteksi dana masuk dari mutasi rekening atau notifikasi email.
 *
 *       Sistem akan mencari transaksi PENDING dengan `final_amount` yang cocok
 *       dan mengubah statusnya menjadi `PAID`.
 *
 *       **Keamanan:** Wajib menyertakan header `x-webhook-secret`.
 *     tags:
 *       - Webhook
 *     security:
 *       - WebhookSecret: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [final_amount]
 *             properties:
 *               final_amount:
 *                 type: integer
 *                 example: 50123
 *                 description: Nominal yang diterima persis (sudah termasuk unique code)
 *     responses:
 *       200:
 *         description: Pembayaran berhasil dikonfirmasi, status diubah ke PAID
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
 *                       example: PAID
 *                     final_amount:
 *                       type: integer
 *                       example: 50123
 *                     paid_at:
 *                       type: string
 *                       format: date-time
 *       401:
 *         description: x-webhook-secret tidak valid atau tidak disertakan
 *       404:
 *         description: Tidak ada transaksi PENDING dengan final_amount tersebut
 */
router.post('/incoming-fund', validateWebhookSecret, async (req, res) => {
  const { final_amount } = req.body;

  // ── 1. Validasi input ──────────────────────────────────────────────────────
  const parsedAmount = parseInt(final_amount, 10);
  if (!final_amount || isNaN(parsedAmount) || parsedAmount <= 0) {
    return res.status(400).json({
      success: false,
      error: 'Field final_amount wajib diisi dan harus berupa angka bulat positif.',
    });
  }

  // ── 2. Cari dan update transaksi PENDING yang cocok ───────────────────────
  // Menggunakan UPDATE ... RETURNING untuk atomicity (satu query, thread-safe)
  const { rows } = await db.query(
    `UPDATE transactions
        SET status = 'PAID'
      WHERE final_amount = $1
        AND status = 'PENDING'
     RETURNING id, client_app_id, user_id, base_amount, unique_code,
               final_amount, status, created_at`,
    [parsedAmount]
  );

  // ── 3. Tidak ada transaksi yang cocok ─────────────────────────────────────
  if (rows.length === 0) {
    // Ini bisa terjadi jika:
    // - Nominalnya salah ketik
    // - Transaksi sudah EXPIRED sebelum dana masuk (edge case)
    // - Dana masuk bukan dari sistem ini
    console.warn('[Webhook] Tidak ada transaksi PENDING untuk final_amount:', parsedAmount);
    return res.status(404).json({
      success: false,
      error: `Tidak ditemukan transaksi PENDING dengan nominal Rp ${parsedAmount.toLocaleString('id-ID')}.`,
      hint: 'Kemungkinan transaksi sudah EXPIRED, atau nominalnya tidak cocok.',
    });
  }

  const paidTransaction = rows[0];

  // ── 4. Log dan response sukses ─────────────────────────────────────────────
  console.log('[Webhook] Transaksi berhasil di-mark PAID:', {
    id: paidTransaction.id,
    client_app_id: paidTransaction.client_app_id,
    user_id: paidTransaction.user_id,
    final_amount: paidTransaction.final_amount,
  });

  return res.status(200).json({
    success: true,
    message: 'Pembayaran berhasil dikonfirmasi.',
    data: {
      transaction_id: paidTransaction.id,
      client_app_id: paidTransaction.client_app_id,
      user_id: paidTransaction.user_id,
      base_amount: paidTransaction.base_amount,
      unique_code: paidTransaction.unique_code,
      final_amount: paidTransaction.final_amount,
      status: paidTransaction.status,
      created_at: paidTransaction.created_at,
      paid_at: new Date().toISOString(),
    },
  });
});

module.exports = router;
