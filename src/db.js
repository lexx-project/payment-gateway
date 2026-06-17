/**
 * db.js - Konfigurasi koneksi PostgreSQL menggunakan connection pool
 *
 * Menggunakan `pg.Pool` yang dioptimalkan untuk lingkungan serverless (Vercel/Neon).
 * Pool di-export sebagai singleton agar tidak membuat koneksi baru di setiap request.
 *
 * Tips Neon.tech:
 * - Gunakan "Pooler URL" (port 6432) dari dashboard Neon untuk menghindari
 *   "too many connections" di serverless environment.
 * - Tambahkan `?sslmode=require` di DATABASE_URL.
 */

'use strict';

const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false, // diperlukan untuk Neon.tech
  },
  // Konfigurasi pool untuk serverless:
  max: 5,              // maksimal koneksi paralel
  idleTimeoutMillis: 30000,  // tutup koneksi idle setelah 30 detik
  connectionTimeoutMillis: 5000, // timeout jika gagal konek dalam 5 detik
});

// Event listener untuk debugging koneksi
pool.on('error', (err) => {
  console.error('[DB] Unexpected pool client error:', err.message);
});

/**
 * Jalankan query dengan parameterized query (aman dari SQL Injection).
 *
 * @param {string} text - SQL query string dengan placeholder $1, $2, dst.
 * @param {Array}  params - Array nilai parameter
 * @returns {Promise<import('pg').QueryResult>}
 */
const query = (text, params) => pool.query(text, params);

module.exports = { query, pool };
