'use strict';

const crypto = require('crypto');

const ALLOWED_ROLES = new Set(['student', 'teacher']);
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function normalizeRole(role) {
  const r = String(role || '').trim().toLowerCase();
  return ALLOWED_ROLES.has(r) ? r : null;
}

function randomChunk(len) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

function generateAccessCodeString(role) {
  const validRole = normalizeRole(role);
  if (!validRole) {
    throw new Error('Only STUDENT and TEACHER access codes are allowed.');
  }
  const prefix = validRole === 'teacher' ? 'ATT' : 'ATS';
  return `${prefix}-${randomChunk(4)}-${randomChunk(4)}`;
}

function inferRoleFromCode(code, docData) {
  if (docData && typeof docData.role === 'string') {
    const r = normalizeRole(docData.role);
    if (r) return r;
  }
  const upper = String(code || '').trim().toUpperCase();
  if (upper.startsWith('ATT')) return 'teacher';
  if (upper.startsWith('ATS')) return 'student';
  return null;
}

function parseExpiryMs(expiresAt) {
  if (!expiresAt) return null;
  if (typeof expiresAt.toDate === 'function') return expiresAt.toDate().getTime();
  if (typeof expiresAt.seconds === 'number') return expiresAt.seconds * 1000;
  if (typeof expiresAt._seconds === 'number') return expiresAt._seconds * 1000;
  const parsed = Date.parse(String(expiresAt));
  return Number.isNaN(parsed) ? null : parsed;
}

function computeCodeStatus(docData, nowMs = Date.now()) {
  if (!docData || typeof docData !== 'object') return 'active';
  if (docData.revoked === true || docData.status === 'revoked') return 'revoked';

  const maxUses = Number.isFinite(Number(docData.maxUses)) && Number(docData.maxUses) > 0
    ? Number(docData.maxUses)
    : 1;
  const usedCount = Number.isFinite(Number(docData.usedCount))
    ? Number(docData.usedCount)
    : (docData.used === true ? 1 : 0);

  if (docData.used === true && usedCount >= maxUses) return 'used';
  if (usedCount >= maxUses) return 'used';

  const expMs = parseExpiryMs(docData.expiresAt);
  if (expMs !== null && expMs <= nowMs) return 'expired';

  return 'active';
}

module.exports = {
  ALLOWED_ROLES,
  normalizeRole,
  generateAccessCodeString,
  inferRoleFromCode,
  parseExpiryMs,
  computeCodeStatus
};
