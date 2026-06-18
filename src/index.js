/**
 * index.js - Entry point utama Payment Gateway
 *
 * Menyatukan semua route, middleware, dan API documentation.
 * Siap untuk dijalankan di Vercel (serverless) maupun server biasa.
 */

'use strict';

require('dotenv').config();

const express      = require('express');
const cors         = require('cors');
const swaggerJsdoc = require('swagger-jsdoc');

const app = express();

// ─── OpenAPI / Swagger Spec ───────────────────────────────────────────────────

const swaggerOptions = {
  definition: {
    openapi: '3.0.0',
    info: {
      title:       'Custom QRIS Payment Gateway API',
      version:     '1.0.0',
      description: `
API untuk sistem Custom Payment Gateway berbasis QRIS Statis dengan Unique Nominal.

**Alur Pembayaran:**
1. Client hit \`POST /api/checkout\` → terima \`transaction_id\` & \`final_amount\`
2. Tampilkan QRIS / nominal ke user, mulai polling tiap 5 detik
3. User transfer QRIS dengan nominal **persis** \`final_amount\`
4. Sistem eksternal (Make.com) hit \`POST /api/webhook/incoming-fund\`
5. Polling client menerima \`status: PAID\` → selesai
      `.trim(),
      contact: { name: 'Payment Gateway Admin' },
    },
    servers: [
      { url: 'http://localhost:3000', description: 'Development' },
      { url: 'https://your-app.vercel.app', description: 'Production (Vercel)' },
    ],
    components: {
      securitySchemes: {
        WebhookSecret: {
          type:        'apiKey',
          in:          'header',
          name:        'x-webhook-secret',
          description: 'Secret key untuk autentikasi webhook (env: WEBHOOK_SECRET)',
        },
        InternalSecret: {
          type:        'apiKey',
          in:          'header',
          name:        'x-internal-secret',
          description: 'Secret key untuk endpoint internal cron (env: INTERNAL_CLEANUP_SECRET)',
        },
      },
    },
  },
  apis: ['./src/routes/*.js'], // Scan semua file route untuk JSDoc annotations
};

const openapiSpec = swaggerJsdoc(swaggerOptions);

// ─── Middleware Global ────────────────────────────────────────────────────────

app.use(cors());
app.use(express.json());

// ─── API Documentation (Scalar) ───────────────────────────────────────────────

app.get('/openapi.json', (req, res) => res.json(openapiSpec));

app.use('/docs', async (req, res, next) => {
  try {
    const { apiReference } = await import('@scalar/express-api-reference');
    const scalarMiddleware = apiReference({
      spec: {
        content: openapiSpec,
      },
      theme: 'kepler',
      layout: 'modern',
      metaData: {
        title: 'Payment Gateway Docs',
      },
    });
    return scalarMiddleware(req, res, next);
  } catch (err) {
    next(err);
  }
});

// ─── Routes ───────────────────────────────────────────────────────────────────

app.use('/api', require('./routes/payment'));
app.use('/api/webhook', require('./routes/webhook'));
app.use('/api/internal', require('./routes/internal'));

// ─── Health Check ─────────────────────────────────────────────────────────────

app.get('/', (req, res) => {
  res.json({
    service: 'Custom QRIS Payment Gateway',
    version: '1.0.0',
    status:  'running',
    timestamp: new Date().toISOString(),
    docs: '/docs',
    endpoints: {
      checkout:     'POST /api/checkout',
      poll_status:  'GET  /api/payment-status/:id',
      webhook:      'POST /api/webhook/incoming-fund',
      cleanup_cron: 'GET  /api/internal/cleanup',
    },
  });
});

// ─── Global Error Handler ─────────────────────────────────────────────────────

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[Error]', err.message, err.stack);
  res.status(500).json({
    success: false,
    error: 'Internal Server Error. Silakan coba beberapa saat lagi.',
  });
});

// ─── Start Server ─────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`✅ Payment Gateway berjalan di http://localhost:${PORT}`);
    console.log(`   Docs        : http://localhost:${PORT}/docs`);
    console.log(`   Environment : ${process.env.NODE_ENV || 'development'}`);
  });
}

module.exports = app;
