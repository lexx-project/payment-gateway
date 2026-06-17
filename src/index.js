/**
 * index.js - Entry point utama Payment Gateway
 *
 * Menyatukan semua route dan middleware.
 * Siap untuk dijalankan di Vercel (serverless) maupun server biasa.
 */

'use strict';

require('dotenv').config();

const express = require('express');
const cors    = require('cors');
const app     = express();

// ─── Middleware Global ────────────────────────────────────────────────────────

app.use(cors()); // Izinkan request dari client app
app.use(express.json()); // Parse body JSON

// ─── Error Handler untuk async routes ────────────────────────────────────────
// Membungkus async handler agar error langsung diteruskan ke error middleware
// tanpa perlu try-catch di setiap route.
function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}
// Pasang ke semua route secara global (Express 5 sudah built-in, ini untuk v4)
// Wrapper ini diaplikasikan per-route di file routes masing-masing.
// Untuk simplisitas, kita pasang global error middleware di bawah.

// ─── Routes ───────────────────────────────────────────────────────────────────

app.use('/api', require('./routes/payment'));
app.use('/api/webhook', require('./routes/webhook'));
app.use('/api/internal', require('./routes/internal'));

// ─── Health Check ─────────────────────────────────────────────────────────────

app.get('/', (req, res) => {
  res.json({
    service: 'Custom QRIS Payment Gateway',
    version: '1.0.0',
    status: 'running',
    timestamp: new Date().toISOString(),
    endpoints: {
      checkout:      'POST /api/checkout',
      webhook:       'POST /api/webhook/incoming-fund',
      cleanup_cron:  'GET  /api/internal/cleanup',
    },
  });
});

// ─── Global Error Handler ─────────────────────────────────────────────────────
// Menangkap error dari async route yang throw tanpa catch

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[Error]', err.message, err.stack);
  res.status(500).json({
    success: false,
    error: 'Internal Server Error. Silakan coba beberapa saat lagi.',
  });
});

// ─── Start Server ─────────────────────────────────────────────────────────────
// Di Vercel, `listen` tidak dipanggil (module di-export).
// Di lokal (development), server berjalan di PORT yang ditentukan.

const PORT = process.env.PORT || 3000;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`✅ Payment Gateway berjalan di http://localhost:${PORT}`);
    console.log(`   Environment: ${process.env.NODE_ENV || 'development'}`);
  });
}

// Export untuk Vercel serverless
module.exports = app;
