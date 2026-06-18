/**
 * routes/internal.js
 *
 * GET /api/internal/cleanup
 * ──────────────────────────
 * Endpoint khusus yang di-hit oleh external cron job (cron-job.org, dsb.)
 * setiap beberapa menit sekali untuk mengubah transaksi PENDING yang sudah
 * melewati grace period (default: 10 menit) menjadi EXPIRED.
 *
 * Ini adalah solusi untuk keterbatasan Vercel (serverless) yang tidak
 * mendukung background process atau cron job internal.
 *
 * Keamanan:
 * - Diamankan dengan header `x-internal-secret` agar tidak bisa di-hit sembarangan.
 * - Jika secret tidak diset, endpoint masih berfungsi tapi akan log peringatan.
 *
 * Konfigurasi cron-job.org:
 * - URL: https://your-domain.vercel.app/api/internal/cleanup
 * - Method: GET
 * - Header: x-internal-secret: <nilai INTERNAL_CLEANUP_SECRET>
 * - Interval: setiap 5 menit
 */

'use strict';

const express = require('express');
const router = express.Router();
const db = require('../db');
const crypto = require('crypto');

// ─── Middleware: Validasi Internal Secret (opsional tapi sangat dianjurkan) ──

function validateInternalSecret(req, res, next) {
  const incomingSecret = req.headers['x-internal-secret'];
  const expectedSecret = process.env.INTERNAL_CLEANUP_SECRET;

  // Jika secret tidak dikonfigurasi, bypass (dengan peringatan)
  if (!expectedSecret) {
    console.warn(
      '[Cleanup] INTERNAL_CLEANUP_SECRET belum diset. ' +
      'Endpoint bisa diakses tanpa autentikasi!'
    );
    return next();
  }

  const incomingBuf = Buffer.from(incomingSecret || '', 'utf8');
  const expectedBuf = Buffer.from(expectedSecret, 'utf8');

  if (
    incomingBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(incomingBuf, expectedBuf)
  ) {
    console.warn('[Cleanup] Percobaan akses tidak sah!', {
      ip: req.ip,
      timestamp: new Date().toISOString(),
    });
    return res.status(401).json({ success: false, error: 'Unauthorized.' });
  }

  next();
}

// ─── Route Handler ────────────────────────────────────────────────────────────

/**
 * GET /api/internal/cleanup
 *
 * Menjalankan UPDATE untuk mengubah status PENDING → EXPIRED
 * bagi transaksi yang usianya sudah melebihi TRANSACTION_EXPIRY_MINUTES menit.
 *
 * Menggunakan interval PostgreSQL agar perhitungan waktu terjadi di DB
 * (menghindari clock skew antara server app dan server DB).
 */
/**
 * @swagger
 * /api/internal/cleanup:
 *   get:
 *     summary: Expire transaksi PENDING yang kadaluarsa (untuk external cron)
 *     description: |
 *       Endpoint ini di-hit secara berkala oleh external cron service (cron-job.org)
 *       untuk mengubah status transaksi PENDING yang sudah melewati grace period
 *       menjadi EXPIRED.
 *
 *       **Interval yang disarankan:** Setiap 5 menit.
 *
 *       **Grace Period:** Dikonfigurasi via env `TRANSACTION_EXPIRY_MINUTES` (default: 10 menit).
 *
 *       **Keamanan:** Wajib menyertakan header `x-internal-secret`.
 *
 *       **Setup cron-job.org:**
 *       - URL: `https://your-domain.vercel.app/api/internal/cleanup`
 *       - Method: GET
 *       - Header: `x-internal-secret: <INTERNAL_CLEANUP_SECRET>`
 *     tags:
 *       - Internal
 *     security:
 *       - InternalSecret: []
 *     responses:
 *       200:
 *         description: Cleanup berhasil dijalankan
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: Cleanup selesai. 3 transaksi di-expire.
 *                 expired_count:
 *                   type: integer
 *                   example: 3
 *                 expired_transactions:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                         format: uuid
 *                       user_id:
 *                         type: string
 *                       client_app_id:
 *                         type: string
 *                       final_amount:
 *                         type: integer
 *                       created_at:
 *                         type: string
 *                         format: date-time
 *                 executed_at:
 *                   type: string
 *                   format: date-time
 *                 expiry_threshold_minutes:
 *                   type: integer
 *                   example: 10
 *       401:
 *         description: x-internal-secret tidak valid atau tidak disertakan
 */
router.get('/cleanup', validateInternalSecret, async (req, res) => {
  const expiryMinutes = parseInt(process.env.TRANSACTION_EXPIRY_MINUTES || '10', 10);

  const { rows, rowCount } = await db.query(
    `UPDATE transactions
        SET status = 'EXPIRED'
      WHERE status = 'PENDING'
        AND created_at < NOW() - ($1 || ' minutes')::INTERVAL
     RETURNING id, user_id, client_app_id, final_amount, created_at`,
    [expiryMinutes]
  );

  const expiredCount = rowCount ?? rows.length;

  if (expiredCount > 0) {
    console.log(`[Cleanup] ${expiredCount} transaksi di-expire:`, rows.map((r) => r.id));
  } else {
    console.log('[Cleanup] Tidak ada transaksi yang perlu di-expire.');
  }

  return res.status(200).json({
    success: true,
    message: `Cleanup selesai. ${expiredCount} transaksi di-expire.`,
    expired_count: expiredCount,
    expired_transactions: rows.map((r) => ({
      id: r.id,
      user_id: r.user_id,
      client_app_id: r.client_app_id,
      final_amount: r.final_amount,
      created_at: r.created_at,
    })),
    executed_at: new Date().toISOString(),
    expiry_threshold_minutes: expiryMinutes,
  });
});

module.exports = router;
