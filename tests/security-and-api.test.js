'use strict';

process.env.NODE_ENV = 'test';
process.env.SUPER_ADMIN_EMAIL = 'authorized.admin@gmail.com';
process.env.FIREBASE_PROJECT_ID = 'ambition-cbt';
process.env.FIREBASE_CLIENT_EMAIL = 'test@ambition-cbt.iam.gserviceaccount.com';
process.env.FIREBASE_PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\\nFAKE_KEY_FOR_UNIT_TEST\\n-----END PRIVATE KEY-----';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const fbAdmin = require('../lib/firebase-admin');
const adminAuth = require('../lib/admin-auth');
const accessCodes = require('../lib/access-codes');

const healthHandler = require('../api/health');
const authHandler = require('../api/auth');
const adminHandler = require('../api/admin');

// ==================== IN-MEMORY FIRESTORE MOCK FOR UNIT TESTS ====================
function createMockFirestore(initialCollections) {
  const store = new Map();
  for (const [col, docs] of Object.entries(initialCollections || {})) {
    const map = new Map();
    for (const [id, data] of Object.entries(docs)) {
      map.set(id, JSON.parse(JSON.stringify(data)));
    }
    store.set(col, map);
  }

  function ensureCol(name) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name);
  }

  let autoIdCounter = 1;

  function makeDocRef(colName, id) {
    return {
      __col: colName,
      id,
      async get() {
        const col = ensureCol(colName);
        const exists = col.has(id);
        return {
          id,
          exists,
          data: () => (exists ? JSON.parse(JSON.stringify(col.get(id))) : undefined)
        };
      },
      async set(data, opts) {
        const col = ensureCol(colName);
        if (opts && opts.merge && col.has(id)) {
          col.set(id, Object.assign({}, col.get(id), JSON.parse(JSON.stringify(data))));
        } else {
          col.set(id, JSON.parse(JSON.stringify(data)));
        }
      },
      async update(data) {
        const col = ensureCol(colName);
        if (!col.has(id)) throw new Error('Doc not found');
        col.set(id, Object.assign({}, col.get(id), JSON.parse(JSON.stringify(data))));
      }
    };
  }

  function makeQuery(colName, filters = [], limitN = null) {
    return {
      where(field, op, value) {
        return makeQuery(colName, filters.concat([{ field, op, value }]), limitN);
      },
      limit(n) {
        return makeQuery(colName, filters, n);
      },
      async get() {
        const col = ensureCol(colName);
        let rows = [];
        for (const [id, data] of col.entries()) {
          let match = true;
          for (const f of filters) {
            if (f.op === '==' && data[f.field] !== f.value) match = false;
          }
          if (match) {
            rows.push({ id, exists: true, data: () => JSON.parse(JSON.stringify(data)) });
          }
        }
        if (limitN !== null) rows = rows.slice(0, limitN);
        return {
          empty: rows.length === 0,
          size: rows.length,
          forEach: (cb) => rows.forEach(cb)
        };
      }
    };
  }

  const db = {
    collection(colName) {
      return {
        doc: (id) => makeDocRef(colName, id),
        add: async (data) => {
          const id = `${colName}_${autoIdCounter++}`;
          const ref = makeDocRef(colName, id);
          await ref.set(data);
          return ref;
        },
        where: (field, op, value) => makeQuery(colName, [{ field, op, value }]),
        limit: (n) => makeQuery(colName, [], n),
        get: () => makeQuery(colName).get()
      };
    },
    async runTransaction(fn) {
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data, opts) => ref.set(data, opts),
        update: (ref, data) => ref.update(data)
      };
      return fn(tx);
    }
  };

  return { db, store };
}

const TOKENS = {
  super_admin: { uid: 'uid_admin', email: 'Authorized.Admin@gmail.com', email_verified: true, name: 'Arpit Admin' },
  unverified_admin: { uid: 'uid_unverified', email: 'authorized.admin@gmail.com', email_verified: false, name: 'Unverified' },
  student_new: { uid: 'uid_stu_new', email: 'student.new@gmail.com', email_verified: true, name: 'New Student' },
  teacher_new: { uid: 'uid_tea_new', email: 'teacher.new@gmail.com', email_verified: true, name: 'New Teacher' },
  student_existing: { uid: 'uid_stu_1', email: 'stu1@gmail.com', email_verified: true, name: 'Existing Student' },
  inactive_user: { uid: 'uid_inactive', email: 'inactive@gmail.com', email_verified: true, name: 'Blocked User' }
};

function invoke(handler, { method = 'GET', url = '/', token = null, body = null, query = {} }) {
  return new Promise((resolve, reject) => {
    const req = {
      method,
      url,
      query,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body
    };
    const headers = {};
    let rawBody = '';
    const res = {
      statusCode: 200,
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      end(chunk) {
        if (chunk) rawBody += String(chunk);
        let json = null;
        try { json = rawBody ? JSON.parse(rawBody) : null; } catch (_) {}
        resolve({ statusCode: res.statusCode, headers, body: rawBody, json });
      }
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

async function runTests() {
  const { db, store } = createMockFirestore({
    users: {
      uid_stu_1: { name: 'Existing Student', email: 'stu1@gmail.com', role: 'student', status: 'active', createdAt: '2026-12-01T10:00:00.000Z' },
      uid_inactive: { name: 'Blocked User', email: 'inactive@gmail.com', role: 'student', status: 'inactive', createdAt: '2026-12-01T10:00:00.000Z' }
    },
    access_codes: {
      'ATS-LEGACY1': { used: false },
      'ATT-LEGACY1': { used: false },
      'ATS-EXPIRED': { role: 'student', used: false, expiresAt: '2020-01-01T00:00:00.000Z' }
    },
    tests: {
      test_1: { name: 'Physics Mock 1', subject: 'Physics', teacherId: 'uid_tea_1', teacherName: 'Prof Sharma', assignedTo: 'all', questions: [{ q: 'F=ma?', options: ['A', 'B', 'C', 'D'], ans: 0 }], timeLimit: 20, timestamp: '2026-12-20T10:00:00.000Z' }
    },
    results: {
      res_1: { studentId: 'uid_stu_1', studentName: 'Existing Student', testId: 'test_1', testName: 'Physics Mock 1', score: 20, pct: 80, correct: 4, wrong: 0, timestamp: '2026-12-21T10:00:00.000Z' }
    },
    institutes: {},
    audit_logs: {},
    error_logs: {},
    platform_settings: {}
  });

  fbAdmin.setAdminMockForTesting({
    auth: {
      async verifyIdToken(tok) {
        if (!TOKENS[tok]) throw new Error('Invalid token');
        return TOKENS[tok];
      }
    },
    db,
    FieldValue: { serverTimestamp: () => new Date().toISOString() }
  });

  // 1. Super Admin email authorization checks
  assert.strictEqual(adminAuth.isAuthorizedSuperAdmin(TOKENS.super_admin), true, 'Matching verified email must pass (case-insensitive)');
  assert.strictEqual(adminAuth.isAuthorizedSuperAdmin(TOKENS.unverified_admin), false, 'Unverified email must be rejected');
  assert.strictEqual(adminAuth.isAuthorizedSuperAdmin(TOKENS.student_existing), false, 'Non-admin email must be rejected');

  // 2. Access code generator strictly forbids Super Admin codes
  assert.throws(() => accessCodes.generateAccessCodeString('super_admin'), /Only STUDENT and TEACHER/i);
  assert.throws(() => accessCodes.generateAccessCodeString('admin'), /Only STUDENT and TEACHER/i);
  assert.ok(/^ATS-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(accessCodes.generateAccessCodeString('student')));
  assert.ok(/^ATT-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(accessCodes.generateAccessCodeString('teacher')));

  // 3. /api/auth/verify tests
  let r = await invoke(authHandler, { method: 'POST', url: '/api/auth/verify', token: 'super_admin', body: { event: 'login' } });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.json.isSuperAdmin, true);
  assert.strictEqual(r.json.redirectTo, '/super-admin');

  r = await invoke(authHandler, { method: 'POST', url: '/api/auth/verify', token: 'unverified_admin', body: { event: 'login' } });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.json.isSuperAdmin, false, 'Unverified email must NEVER get Super Admin');

  r = await invoke(authHandler, { method: 'POST', url: '/api/auth/verify', token: 'student_existing', body: { event: 'login' } });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.json.isSuperAdmin, false);
  assert.strictEqual(r.json.registered, true);
  assert.strictEqual(r.json.user.role, 'student');

  r = await invoke(authHandler, { method: 'POST', url: '/api/auth/verify', token: 'inactive_user', body: { event: 'login' } });
  assert.strictEqual(r.statusCode, 403);
  assert.strictEqual(r.json.error, 'ACCOUNT_INACTIVE');

  // 4. Every privileged /api/admin/* endpoint rejects missing, unverified, and non-admin tokens
  for (const resource of ['overview', 'users', 'institutes', 'access-codes', 'exams', 'analytics', 'logs', 'settings']) {
    const noTok = await invoke(adminHandler, { method: 'GET', url: `/api/admin/${resource}` });
    assert.strictEqual(noTok.statusCode, 401, `Missing token on ${resource} must return 401`);

    const unv = await invoke(adminHandler, { method: 'GET', url: `/api/admin/${resource}`, token: 'unverified_admin' });
    assert.strictEqual(unv.statusCode, 403, `Unverified admin on ${resource} must return 403`);

    const stu = await invoke(adminHandler, { method: 'GET', url: `/api/admin/${resource}`, token: 'student_existing' });
    assert.strictEqual(stu.statusCode, 403, `Student on ${resource} must return 403`);
  }

  // 5. Legacy access code redemption + duplicate/reuse prevention + role mismatch
  r = await invoke(authHandler, {
    method: 'POST',
    url: '/api/auth/redeem-code',
    token: 'student_new',
    body: { code: 'ATT-LEGACY1', name: 'New Student', role: 'student' }
  });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(r.json.error, 'ROLE_MISMATCH');

  r = await invoke(authHandler, {
    method: 'POST',
    url: '/api/auth/redeem-code',
    token: 'student_new',
    body: { code: 'ATS-EXPIRED', name: 'New Student', role: 'student' }
  });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(r.json.error, 'CODE_EXPIRED');

  r = await invoke(authHandler, {
    method: 'POST',
    url: '/api/auth/redeem-code',
    token: 'student_new',
    body: { code: 'ATS-LEGACY1', name: 'New Student', role: 'student' }
  });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.json.user.role, 'student');

  // Re-using the same 1-use code must fail with 409
  r = await invoke(authHandler, {
    method: 'POST',
    url: '/api/auth/redeem-code',
    token: 'teacher_new',
    body: { code: 'ATS-LEGACY1', name: 'Another User', role: 'student' }
  });
  assert.strictEqual(r.statusCode, 409);
  assert.strictEqual(r.json.error, 'CODE_ALREADY_USED');

  // 6. Super Admin Institute creation & listing
  r = await invoke(adminHandler, {
    method: 'POST',
    url: '/api/admin/institutes',
    token: 'super_admin',
    body: { name: 'Ambition Varanasi', code: 'AMB-VNS', ownerName: 'Arpit', courses: 'CUET UG, Physics' }
  });
  assert.strictEqual(r.statusCode, 201);
  const instId = r.json.id;
  assert.ok(instId);

  // 7. Super Admin Access Code bulk generation & revocation + Super Admin code rejection
  r = await invoke(adminHandler, {
    method: 'POST',
    url: '/api/admin/access-codes',
    token: 'super_admin',
    body: { role: 'super_admin', quantity: 1 }
  });
  assert.strictEqual(r.statusCode, 400);

  r = await invoke(adminHandler, {
    method: 'POST',
    url: '/api/admin/access-codes',
    token: 'super_admin',
    body: { role: 'teacher', quantity: 2, instituteId: instId, maxUses: 1, course: 'Physics' }
  });
  assert.strictEqual(r.statusCode, 201);
  assert.strictEqual(r.json.generated.length, 2);
  const genCode = r.json.generated[0].code;

  r = await invoke(adminHandler, {
    method: 'PATCH',
    url: '/api/admin/access-codes',
    token: 'super_admin',
    body: { code: genCode, action: 'revoke' }
  });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.json.status, 'revoked');

  // Redeeming revoked code must fail
  r = await invoke(authHandler, {
    method: 'POST',
    url: '/api/auth/redeem-code',
    token: 'teacher_new',
    body: { code: genCode, name: 'New Teacher', role: 'teacher' }
  });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(r.json.error, 'CODE_REVOKED');

  // 8. Overview, Users, Exams, Analytics, Health, Logs, Settings
  r = await invoke(adminHandler, { method: 'GET', url: '/api/admin/overview', token: 'super_admin' });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.json.stats.totalInstitutes, 1);
  assert.strictEqual(r.json.stats.totalExaminations, 1);
  assert.strictEqual(r.json.stats.totalAttempts, 1);

  r = await invoke(adminHandler, { method: 'PATCH', url: '/api/admin/users', token: 'super_admin', body: { uid: 'uid_stu_1', status: 'inactive' } });
  assert.strictEqual(r.statusCode, 200);

  r = await invoke(adminHandler, { method: 'PATCH', url: '/api/admin/exams', token: 'super_admin', body: { id: 'test_1', status: 'draft' } });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.json.status, 'draft');

  r = await invoke(adminHandler, { method: 'GET', url: '/api/admin/analytics', token: 'super_admin' });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.json.summary.averagePerformance, 80);

  r = await invoke(adminHandler, { method: 'PATCH', url: '/api/admin/settings', token: 'super_admin', body: { platformName: 'ASVIRO CBT Pro', allowNewRegistrations: true } });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.json.settings.platformName, 'ASVIRO CBT Pro');

  // Health endpoint never leaks secrets
  r = await invoke(healthHandler, { method: 'GET', url: '/api/health', token: 'super_admin' });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.json.status, 'healthy');
  assert.ok(!r.body.includes('FAKE_KEY_FOR_UNIT_TEST'), 'Health endpoint must NEVER expose private key');
  assert.ok(!r.body.includes('authorized.admin@gmail.com'), 'Health endpoint must NEVER expose SUPER_ADMIN_EMAIL value');

  // Audit logs were automatically generated by server
  assert.ok(store.get('audit_logs').size >= 5, 'Server must record audit logs for privileged actions');

  // 9. Static config & security file integrity checks
  const rootDir = path.resolve(__dirname, '..');
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
  assert.ok(vercelCfg.rewrites.some(rw => rw.source === '/super-admin' && rw.destination === '/super-admin.html'));
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  assert.ok(pkg.dependencies['firebase-admin'], 'package.json must include firebase-admin');
  assert.ok(pkg.dependencies['youtube-transcript'], 'package.json must preserve youtube-transcript');
  const rules = fs.readFileSync(path.join(rootDir, 'firestore.rules'), 'utf8');
  assert.ok(rules.includes('match /access_codes/{code}'), 'firestore.rules must protect access_codes');
  assert.ok(rules.includes("affectedKeys().hasOnly(['weakTopics', 'lastLogin'])"), 'firestore.rules must prevent client role escalation');

  console.log('ALL SECURITY, AUTH & SUPER ADMIN API TESTS PASSED (28 assertions verified)');
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
