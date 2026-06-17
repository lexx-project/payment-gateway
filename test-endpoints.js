/**
 * test-endpoints.js
 * End-to-end testing untuk semua endpoint Payment Gateway
 * Jalankan dengan: node test-endpoints.js
 */

'use strict';

// ─── Config (sesuai .env) ─────────────────────────────────────────────────────
const BASE_URL             = 'http://localhost:3000';
const WEBHOOK_SECRET       = 'IniSangatRahasiaCuy';
const INTERNAL_SECRET      = 'IniJugaSangatRahasiaWoy';

// ─── Helper: Logging ───────────────────────────────────────────────────────────
const RESET  = '\x1b[0m';
const GREEN  = '\x1b[32m';
const RED    = '\x1b[31m';
const YELLOW = '\x1b[33m';
const CYAN   = '\x1b[36m';
const BOLD   = '\x1b[1m';
const DIM    = '\x1b[2m';

let passCount = 0;
let failCount = 0;

function logSection(title) {
  console.log(`\n${BOLD}${CYAN}${'═'.repeat(60)}${RESET}`);
  console.log(`${BOLD}${CYAN}  ${title}${RESET}`);
  console.log(`${BOLD}${CYAN}${'═'.repeat(60)}${RESET}`);
}

function logResult(label, passed, detail = '') {
  if (passed) {
    passCount++;
    console.log(`  ${GREEN}✅ PASS${RESET} ${label}`);
  } else {
    failCount++;
    console.log(`  ${RED}❌ FAIL${RESET} ${label}`);
  }
  if (detail) {
    console.log(`  ${DIM}     → ${detail}${RESET}`);
  }
}

function logResponse(res, body) {
  console.log(`  ${DIM}     Status: ${res.status} ${res.statusText}${RESET}`);
  console.log(`  ${DIM}     Body: ${JSON.stringify(body, null, 2).replace(/\n/g, '\n            ')}${RESET}`);
}

// ─── Helper: HTTP Request ──────────────────────────────────────────────────────
async function request(method, path, { body, headers = {} } = {}) {
  const url = `${BASE_URL}${path}`;
  const options = {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  };
  if (body) {
    options.body = JSON.stringify(body);
  }
  const res = await fetch(url, options);
  const json = await res.json().catch(() => ({}));
  return { res, body: json };
}

// ─── MAIN TEST RUNNER ──────────────────────────────────────────────────────────
async function runTests() {
  console.log(`\n${BOLD}🚀 Payment Gateway — Endpoint Test Suite${RESET}`);
  console.log(`${DIM}   Target: ${BASE_URL}${RESET}`);
  console.log(`${DIM}   Time  : ${new Date().toLocaleString('id-ID')}${RESET}`);

  let capturedFinalAmount = null;

  // ID unik per-run agar Anti-Spam tidak memblokir test berulang
  const RUN_ID      = Date.now();
  const TEST_USER   = `user-test-${RUN_ID}`;
  const TEST_APP    = `app-test-${RUN_ID}`;

  console.log(`\n  ${DIM}📋 Test identifiers untuk run ini:${RESET}`);
  console.log(`  ${DIM}   user_id       = ${TEST_USER}${RESET}`);
  console.log(`  ${DIM}   client_app_id = ${TEST_APP}${RESET}`);

  // ────────────────────────────────────────────────────────────────────────────
  // SKENARIO 0: Health Check
  // ────────────────────────────────────────────────────────────────────────────
  logSection('SKENARIO 0 — Health Check (GET /)');
  {
    const { res, body } = await request('GET', '/');
    logResponse(res, body);
    logResult(
      'Server berjalan dan merespons',
      res.status === 200 && body.status === 'running',
      `status: ${body.status}`
    );
  }

  // ────────────────────────────────────────────────────────────────────────────
  // SKENARIO 1: Checkout sukses
  // ────────────────────────────────────────────────────────────────────────────
  logSection('SKENARIO 1 — Checkout Sukses (POST /api/checkout)');
  {
    const { res, body } = await request('POST', '/api/checkout', {
      body: {
        client_app_id: TEST_APP,
        user_id:       TEST_USER,
        base_amount:   50000,
      },
    });
    logResponse(res, body);

    const ok = res.status === 201 && body.success === true && body.data?.final_amount > 50000;
    logResult('Status 201 dan transaksi dibuat',    res.status === 201,          `HTTP ${res.status}`);
    logResult('success === true',                   body.success === true,       `success: ${body.success}`);
    logResult('final_amount > base_amount (50000)', body.data?.final_amount > 50000, `final_amount: ${body.data?.final_amount}`);
    logResult('unique_code antara 1-999',
      body.data?.unique_code >= 1 && body.data?.unique_code <= 999,
      `unique_code: ${body.data?.unique_code}`
    );
    logResult('transaction_id ada (UUID)',
      typeof body.data?.transaction_id === 'string' && body.data?.transaction_id.length > 0,
      `id: ${body.data?.transaction_id}`
    );

    if (ok) {
      capturedFinalAmount = body.data.final_amount;
      console.log(`\n  ${YELLOW}📌 Captured final_amount = ${capturedFinalAmount} (akan dipakai di Skenario 3)${RESET}`);
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // SKENARIO 2: Anti-Spam — Tolak jika masih ada PENDING
  // ────────────────────────────────────────────────────────────────────────────
  logSection('SKENARIO 2 — Anti-Spam (POST /api/checkout — duplikat PENDING)');
  {
    const { res, body } = await request('POST', '/api/checkout', {
      body: {
        client_app_id: TEST_APP,   // sama persis dengan Skenario 1
        user_id:       TEST_USER,  // sama persis dengan Skenario 1
        base_amount:   50000,
      },
    });
    logResponse(res, body);

    logResult('Status 400 (request ditolak)',            res.status === 400,          `HTTP ${res.status}`);
    logResult('success === false',                       body.success === false,      `success: ${body.success}`);
    logResult('Response berisi existing_transaction',    !!body.existing_transaction, `existing: ${JSON.stringify(body.existing_transaction)}`);
  }

  // ────────────────────────────────────────────────────────────────────────────
  // SKENARIO 3: Webhook — Konfirmasi pembayaran masuk
  // ────────────────────────────────────────────────────────────────────────────
  logSection('SKENARIO 3 — Webhook Incoming Fund (POST /api/webhook/incoming-fund)');

  if (!capturedFinalAmount) {
    console.log(`  ${YELLOW}⚠️  Skenario 1 gagal; skip Skenario 3 (tidak ada final_amount)${RESET}`);
  } else {
    // 3a. Percobaan tanpa secret → harus 401
    console.log(`\n  ${DIM}[3a] Tanpa x-webhook-secret header — harus 401${RESET}`);
    {
      const { res, body } = await request('POST', '/api/webhook/incoming-fund', {
        body: { final_amount: capturedFinalAmount },
        // tanpa header secret
      });
      logResponse(res, body);
      logResult('Tanpa secret → 401 Unauthorized', res.status === 401, `HTTP ${res.status}`);
    }

    // 3b. Dengan secret yang benar → harus 200 & PAID
    console.log(`\n  ${DIM}[3b] Dengan x-webhook-secret yang benar — harus 200 PAID${RESET}`);
    {
      const { res, body } = await request('POST', '/api/webhook/incoming-fund', {
        body: { final_amount: capturedFinalAmount },
        headers: { 'x-webhook-secret': WEBHOOK_SECRET },
      });
      logResponse(res, body);

      logResult('Status 200 (pembayaran dikonfirmasi)',  res.status === 200,              `HTTP ${res.status}`);
      logResult('success === true',                      body.success === true,           `success: ${body.success}`);
      logResult('status === PAID',                       body.data?.status === 'PAID',    `status: ${body.data?.status}`);
      logResult('final_amount cocok',                    body.data?.final_amount === capturedFinalAmount,
        `expected: ${capturedFinalAmount}, got: ${body.data?.final_amount}`
      );
    }

    // 3c. Hit ulang dengan final_amount yang sama → harus 404 (sudah PAID, tidak ada PENDING)
    console.log(`\n  ${DIM}[3c] Webhook ulang dengan final_amount sama — harus 404 (tidak ada PENDING)${RESET}`);
    {
      const { res, body } = await request('POST', '/api/webhook/incoming-fund', {
        body: { final_amount: capturedFinalAmount },
        headers: { 'x-webhook-secret': WEBHOOK_SECRET },
      });
      logResponse(res, body);
      logResult('Hit ulang → 404 (tidak ada PENDING)', res.status === 404, `HTTP ${res.status}`);
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // SKENARIO 4: Cleanup — Expire transaksi PENDING lama
  // ────────────────────────────────────────────────────────────────────────────
  logSection('SKENARIO 4 — Internal Cleanup (GET /api/internal/cleanup)');

  // 4a. Tanpa secret → harus 401
  console.log(`\n  ${DIM}[4a] Tanpa x-internal-secret — harus 401${RESET}`);
  {
    const { res, body } = await request('GET', '/api/internal/cleanup');
    logResponse(res, body);
    logResult('Tanpa secret → 401 Unauthorized', res.status === 401, `HTTP ${res.status}`);
  }

  // 4b. Dengan secret yang benar → harus 200
  console.log(`\n  ${DIM}[4b] Dengan x-internal-secret yang benar — harus 200${RESET}`);
  {
    const { res, body } = await request('GET', '/api/internal/cleanup', {
      headers: { 'x-internal-secret': INTERNAL_SECRET },
    });
    logResponse(res, body);

    logResult('Status 200 (cleanup berhasil)',      res.status === 200,       `HTTP ${res.status}`);
    logResult('success === true',                   body.success === true,    `success: ${body.success}`);
    logResult('expired_count ada (number)',          typeof body.expired_count === 'number',
      `expired_count: ${body.expired_count}`
    );
    logResult('executed_at ada (timestamp)',         !!body.executed_at,      `executed_at: ${body.executed_at}`);
  }

  // ────────────────────────────────────────────────────────────────────────────
  // SKENARIO 5: Validasi Input — Field wajib tidak diisi
  // ────────────────────────────────────────────────────────────────────────────
  logSection('SKENARIO 5 — Validasi Input (POST /api/checkout — body kosong)');
  {
    const { res, body } = await request('POST', '/api/checkout', {
      body: { client_app_id: 'app-test' }, // user_id dan base_amount tidak ada
    });
    logResponse(res, body);
    logResult('Status 400 (validasi input gagal)', res.status === 400, `HTTP ${res.status}`);
    logResult('success === false',                 body.success === false, `success: ${body.success}`);
  }

  // ────────────────────────────────────────────────────────────────────────────
  // SUMMARY
  // ────────────────────────────────────────────────────────────────────────────
  console.log(`\n${BOLD}${'─'.repeat(60)}${RESET}`);
  console.log(`${BOLD}  HASIL: ${GREEN}${passCount} PASS${RESET} | ${RED}${failCount} FAIL${RESET}`);
  console.log(`${BOLD}${'─'.repeat(60)}${RESET}\n`);

  if (failCount === 0) {
    console.log(`${GREEN}${BOLD}  🎉 Semua test lulus! Payment Gateway siap digunakan.${RESET}\n`);
  } else {
    console.log(`${RED}${BOLD}  ⚠️  Ada ${failCount} test yang gagal. Cek log di atas.${RESET}\n`);
    process.exit(1);
  }
}

// ─── Run ───────────────────────────────────────────────────────────────────────
runTests().catch((err) => {
  console.error(`\n${RED}${BOLD}[FATAL] Test runner error:${RESET}`, err.message);
  console.error(err.stack);
  process.exit(1);
});
