'use strict';

const crypto = require('crypto');
const { getAdminAuth, getAdminDb, getFieldValue } = require('./firebase-admin');

function setJsonHeaders(res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
}

function sendJson(res, statusCode, payload) {
  setJsonHeaders(res);
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

function parseJsonBody(req) {
  if (!req || req.body == null) return {};
  if (typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch (_) {
      return null;
    }
  }
  return null;
}

function extractBearerToken(req) {
  const header = (req && req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  if (typeof header !== 'string') return '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function timingSafeEmailEqual(a, b) {
  const normA = String(a || '').trim().toLowerCase();
  const normB = String(b || '').trim().toLowerCase();
  if (!normA || !normB) return false;
  const hashA = crypto.createHash('sha256').update(normA).digest();
  const hashB = crypto.createHash('sha256').update(normB).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isAuthorizedSuperAdmin(decodedToken) {
  if (!decodedToken || typeof decodedToken !== 'object') return false;
  if (decodedToken.email_verified !== true) return false;
  const configuredEmail = (process.env.SUPER_ADMIN_EMAIL || '').trim();
  if (!configuredEmail) return false;
  return timingSafeEmailEqual(decodedToken.email, configuredEmail);
}

async function verifyRequestUser(req) {
  const token = extractBearerToken(req);
  if (!token) {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'MISSING_TOKEN',
      message: 'Authentication token is required.'
    };
  }

  let auth;
  try {
    auth = getAdminAuth();
  } catch (initErr) {
    return {
      ok: false,
      httpStatus: 503,
      errorCode: 'ADMIN_INIT_FAILED',
      message: sanitizeErrorMessage(initErr && initErr.message ? initErr.message : 'Firebase Admin initialization failed.')
    };
  }

  try {
    const decoded = await auth.verifyIdToken(token);
    if (!decoded || !decoded.uid) {
      return {
        ok: false,
        httpStatus: 401,
        errorCode: 'INVALID_TOKEN',
        message: 'Invalid authentication token.'
      };
    }
    return {
      ok: true,
      decoded,
      isSuperAdmin: isAuthorizedSuperAdmin(decoded)
    };
  } catch (err) {
    const code = (err && err.code) || '';
    const isExpired = /expired/i.test(code) || /expired/i.test(String(err && err.message));
    return {
      ok: false,
      httpStatus: 401,
      errorCode: isExpired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
      message: isExpired ? 'Session expired. Please sign in again.' : 'Authentication verification failed.'
    };
  }
}

function sanitizeErrorMessage(msg) {
  return String(msg || 'Unexpected server error')
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .slice(0, 280);
}

async function writeAuditLog(entry) {
  try {
    const db = getAdminDb();
    const FieldValue = getFieldValue();
    await db.collection('audit_logs').add({
      actorUid: String(entry.actorUid || 'unknown'),
      actorEmail: String(entry.actorEmail || 'unknown'),
      action: String(entry.action || 'UNKNOWN_ACTION'),
      targetType: String(entry.targetType || 'system'),
      targetId: String(entry.targetId || ''),
      result: String(entry.result || 'success'),
      metadata: entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {},
      timestamp: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString()
    });
  } catch (_) {
    // Audit logging must never crash the primary response
  }
}

async function writeErrorLog(entry) {
  try {
    const db = getAdminDb();
    const FieldValue = getFieldValue();
    await db.collection('error_logs').add({
      module: String(entry.module || 'api'),
      category: String(entry.category || 'SERVER_ERROR'),
      httpStatus: Number(entry.httpStatus) || 500,
      message: sanitizeErrorMessage(entry.message),
      timestamp: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString()
    });
  } catch (_) {
    // Error logging must never crash the primary response
  }
}

async function requireSuperAdmin(req, res, contextModule) {
  const verified = await verifyRequestUser(req);
  if (!verified.ok) {
    sendJson(res, verified.httpStatus, {
      error: verified.errorCode,
      message: verified.message
    });
    return null;
  }

  const { decoded, isSuperAdmin } = verified;
  if (!decoded.email || decoded.email_verified !== true) {
    await writeAuditLog({
      actorUid: decoded.uid,
      actorEmail: decoded.email || 'unverified',
      action: 'SUPER_ADMIN_ACCESS_DENIED',
      targetType: contextModule || 'admin_api',
      targetId: req.url || '',
      result: 'denied',
      metadata: { reason: 'EMAIL_NOT_VERIFIED' }
    });
    sendJson(res, 403, {
      error: 'EMAIL_NOT_VERIFIED',
      message: 'A verified Google email is required for Super Admin access.'
    });
    return null;
  }

  if (!isSuperAdmin) {
    await writeAuditLog({
      actorUid: decoded.uid,
      actorEmail: decoded.email,
      action: 'SUPER_ADMIN_ACCESS_DENIED',
      targetType: contextModule || 'admin_api',
      targetId: req.url || '',
      result: 'denied',
      metadata: { reason: 'UNAUTHORIZED_EMAIL' }
    });
    sendJson(res, 403, {
      error: 'FORBIDDEN',
      message: 'You are not authorized to access Super Admin resources.'
    });
    return null;
  }

  return decoded;
}

function toIsoDate(ts) {
  if (!ts) return null;
  if (typeof ts === 'string') return ts;
  if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
  if (typeof ts._seconds === 'number') return new Date(ts._seconds * 1000).toISOString();
  if (typeof ts.seconds === 'number') return new Date(ts.seconds * 1000).toISOString();
  if (ts instanceof Date) return ts.toISOString();
  return null;
}

module.exports = {
  setJsonHeaders,
  sendJson,
  parseJsonBody,
  extractBearerToken,
  timingSafeEmailEqual,
  isAuthorizedSuperAdmin,
  verifyRequestUser,
  requireSuperAdmin,
  writeAuditLog,
  writeErrorLog,
  sanitizeErrorMessage,
  toIsoDate
};
