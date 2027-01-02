'use strict';

const { getAdminDb, getInitStatus } = require('../lib/firebase-admin');
const { sendJson, verifyRequestUser, writeErrorLog, toIsoDate } = require('../lib/admin-auth');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== 'GET') {
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'GET only' });
  }

  const startedAt = Date.now();
  const initStatus = getInitStatus();

  let firestoreConnected = false;
  let firestoreLatencyMs = null;
  let recentErrorsCount = null;
  let recentErrors = [];

  const authCheck = await verifyRequestUser(req).catch(() => ({ ok: false, isSuperAdmin: false }));
  const isSuperAdmin = Boolean(authCheck && authCheck.ok && authCheck.isSuperAdmin);

  if (initStatus.initialized) {
    try {
      const db = getAdminDb();
      const t0 = Date.now();
      await db.collection('platform_settings').doc('global').get();
      firestoreLatencyMs = Date.now() - t0;
      firestoreConnected = true;

      if (isSuperAdmin) {
        const errSnap = await db.collection('error_logs').limit(50).get();
        const items = [];
        errSnap.forEach(doc => {
          const d = doc.data() || {};
          items.push({
            id: doc.id,
            module: d.module || 'api',
            category: d.category || 'ERROR',
            httpStatus: d.httpStatus || 500,
            message: d.message || '',
            timestamp: toIsoDate(d.timestamp)
          });
        });
        items.sort((a, b) => (Date.parse(b.timestamp || 0) || 0) - (Date.parse(a.timestamp || 0) || 0));
        recentErrorsCount = items.length;
        recentErrors = items.slice(0, 10);
      }
    } catch (err) {
      firestoreConnected = false;
      await writeErrorLog({
        module: 'api/health',
        category: 'FIRESTORE_CONNECTIVITY',
        httpStatus: 503,
        message: err && err.message ? err.message : 'Firestore connectivity check failed'
      });
    }
  }

  const healthy = initStatus.initialized && firestoreConnected;

  const payload = {
    status: healthy ? 'healthy' : 'degraded',
    timestamp: new Date().toISOString(),
    responseTimeMs: Date.now() - startedAt,
    services: {
      api: { status: 'operational' },
      firebaseAdmin: {
        status: initStatus.initialized ? 'initialized' : 'error',
        initialized: initStatus.initialized,
        error: initStatus.initialized ? null : initStatus.error
      },
      firestore: {
        status: firestoreConnected ? 'connected' : 'unavailable',
        connected: firestoreConnected,
        latencyMs: firestoreLatencyMs
      },
      authentication: {
        status: initStatus.env.superAdminEmailConfigured ? 'configured' : 'missing_super_admin_email',
        superAdminConfigured: initStatus.env.superAdminEmailConfigured,
        requestAuthenticated: Boolean(authCheck && authCheck.ok),
        isSuperAdmin
      },
      aiProviders: {
        geminiConfigured: initStatus.env.geminiKeyConfigured,
        groqConfigured: initStatus.env.groqKeyConfigured,
        supadataConfigured: initStatus.env.supadataKeyConfigured
      }
    },
    deployment: {
      platform: process.env.VERCEL ? 'vercel' : 'local',
      region: process.env.VERCEL_REGION || 'unknown',
      environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'production',
      commitSha: process.env.VERCEL_GIT_COMMIT_SHA ? process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7) : null
    }
  };

  if (isSuperAdmin) {
    payload.recentErrorsCount = recentErrorsCount;
    payload.recentErrors = recentErrors;
  }

  return sendJson(res, healthy ? 200 : 503, payload);
};

module.exports.config = { maxDuration: 30 };
