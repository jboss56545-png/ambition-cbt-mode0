'use strict';

function loadDeps() {
  try {
    return {
      ok: true,
      fb: require('../lib/firebase-admin'),
      authLib: require('../lib/admin-auth'),
      codesLib: require('../lib/access-codes')
    };
  } catch (err) {
    return {
      ok: false,
      message: 'Backend module load failed: ' + String(err && err.message ? err.message : 'Missing lib file').slice(0, 180)
    };
  }
}

function fallbackJson(res, status, payload) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.statusCode = status;
  res.end(JSON.stringify(payload));
}

function resolveAction(req) {
  if (req.query && req.query.action) return String(req.query.action).toLowerCase();
  const url = String(req.url || '');
  const m = url.match(/\/api\/auth\/([a-z0-9_-]+)/i);
  if (m && m[1]) return m[1].toLowerCase();
  const q = url.match(/[?&]action=([a-z0-9_-]+)/i);
  if (q && q[1]) return q[1].toLowerCase();
  return 'verify';
}

async function handleVerify(req, res, deps) {
  const { getAdminDb, getFieldValue } = deps.fb;
  const { sendJson, parseJsonBody, verifyRequestUser, writeAuditLog, writeErrorLog, toIsoDate } = deps.authLib;
  const { normalizeRole } = deps.codesLib;

  const verified = await verifyRequestUser(req);
  if (!verified.ok) {
    return sendJson(res, verified.httpStatus, {
      error: verified.errorCode,
      message: verified.message
    });
  }

  const { decoded, isSuperAdmin } = verified;
  const body = parseJsonBody(req) || {};

  if (isSuperAdmin) {
    if (body.event === 'login') {
      await writeAuditLog({
        actorUid: decoded.uid,
        actorEmail: decoded.email,
        action: 'SUPER_ADMIN_LOGIN',
        targetType: 'auth',
        targetId: decoded.uid,
        result: 'success',
        metadata: { provider: decoded.firebase?.sign_in_provider || 'google.com' }
      });
    }

    return sendJson(res, 200, {
      ok: true,
      isSuperAdmin: true,
      registered: true,
      redirectTo: '/super-admin',
      user: {
        uid: decoded.uid,
        email: decoded.email,
        name: decoded.name || 'Super Admin',
        picture: decoded.picture || null,
        emailVerified: true,
        role: 'super_admin',
        status: 'active'
      }
    });
  }

  try {
    const db = getAdminDb();
    const FieldValue = getFieldValue();
    const userRef = db.collection('users').doc(decoded.uid);
    const snap = await userRef.get();

    if (!snap.exists) {
      return sendJson(res, 200, {
        ok: true,
        isSuperAdmin: false,
        registered: false,
        redirectTo: null,
        user: {
          uid: decoded.uid,
          email: decoded.email || '',
          name: decoded.name || '',
          picture: decoded.picture || null,
          emailVerified: Boolean(decoded.email_verified)
        }
      });
    }

    const data = snap.data() || {};
    const status = data.status === 'inactive' ? 'inactive' : 'active';
    const role = normalizeRole(data.role) || 'student';

    if (status === 'inactive') {
      return sendJson(res, 403, {
        ok: false,
        isSuperAdmin: false,
        registered: true,
        error: 'ACCOUNT_INACTIVE',
        message: 'Your account has been deactivated by an administrator. Please contact your institute.'
      });
    }

    if (body.event === 'login') {
      await userRef.set({
        lastLogin: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString()
      }, { merge: true }).catch(() => {});
    }

    return sendJson(res, 200, {
      ok: true,
      isSuperAdmin: false,
      registered: true,
      redirectTo: '/',
      user: {
        uid: decoded.uid,
        email: data.email || decoded.email || '',
        name: data.name || decoded.name || 'User',
        picture: decoded.picture || null,
        emailVerified: Boolean(decoded.email_verified),
        role,
        status,
        instituteId: data.instituteId || null,
        instituteName: data.instituteName || null,
        lastLogin: toIsoDate(data.lastLogin)
      }
    });
  } catch (err) {
    await writeErrorLog({
      module: 'api/auth/verify',
      category: 'AUTH_VERIFY_ERROR',
      httpStatus: 500,
      message: err && err.message ? err.message : 'Failed to verify user profile'
    });
    return sendJson(res, 500, {
      error: 'VERIFY_FAILED',
      message: 'Could not verify your account right now. Please try again.'
    });
  }
}

async function handleRedeemCode(req, res, deps) {
  const { getAdminDb, getFieldValue } = deps.fb;
  const { sendJson, parseJsonBody, verifyRequestUser, writeAuditLog, writeErrorLog } = deps.authLib;
  const { normalizeRole, inferRoleFromCode, computeCodeStatus, parseExpiryMs } = deps.codesLib;

  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'POST only' });
  }

  const verified = await verifyRequestUser(req);
  if (!verified.ok) {
    return sendJson(res, verified.httpStatus, {
      error: verified.errorCode,
      message: verified.message
    });
  }

  const { decoded, isSuperAdmin } = verified;
  if (isSuperAdmin) {
    return sendJson(res, 400, {
      error: 'SUPER_ADMIN_NO_CODE',
      message: 'Super Admin accounts do not use access codes. Redirecting to Super Admin dashboard.'
    });
  }

  const body = parseJsonBody(req);
  if (!body) {
    return sendJson(res, 400, { error: 'INVALID_JSON', message: 'Invalid request payload.' });
  }

  const code = String(body.code || '').trim().toUpperCase();
  const fullName = String(body.name || decoded.name || '').trim();
  const requestedRole = body.role ? normalizeRole(body.role) : null;

  if (!code || code.length < 4 || code.length > 64) {
    return sendJson(res, 400, { error: 'INVALID_CODE', message: 'Please enter a valid access code.' });
  }
  if (!fullName || fullName.length < 2 || fullName.length > 80) {
    return sendJson(res, 400, { error: 'INVALID_NAME', message: 'Please enter your full name (2 to 80 characters).' });
  }
  if (body.role && !requestedRole) {
    return sendJson(res, 400, { error: 'INVALID_ROLE', message: 'Only Student and Teacher roles are allowed.' });
  }

  try {
    const db = getAdminDb();
    const FieldValue = getFieldValue();

    const settingsSnap = await db.collection('platform_settings').doc('global').get().catch(() => null);
    if (settingsSnap && settingsSnap.exists && settingsSnap.data().allowNewRegistrations === false) {
      return sendJson(res, 403, {
        error: 'REGISTRATIONS_PAUSED',
        message: 'New account registrations are temporarily paused by the administrator.'
      });
    }

    const codeRef = db.collection('access_codes').doc(code);
    const userRef = db.collection('users').doc(decoded.uid);

    const txResult = await db.runTransaction(async (tx) => {
      const [codeSnap, userSnap] = await Promise.all([tx.get(codeRef), tx.get(userRef)]);

      if (!codeSnap.exists) {
        const err = new Error('Invalid Access Code. Please check with your institute.');
        err.statusCode = 404;
        err.code = 'CODE_NOT_FOUND';
        throw err;
      }

      const codeData = codeSnap.data() || {};
      const resolvedRole = inferRoleFromCode(code, codeData);
      if (!resolvedRole) {
        const err = new Error('Invalid Access Code format. Only Student (ATS) and Teacher (ATT) codes are supported.');
        err.statusCode = 400;
        err.code = 'INVALID_CODE_ROLE';
        throw err;
      }

      if (requestedRole && resolvedRole !== requestedRole) {
        const err = new Error(`This is a ${resolvedRole.toUpperCase()} code, but you selected ${requestedRole.toUpperCase()}.`);
        err.statusCode = 400;
        err.code = 'ROLE_MISMATCH';
        throw err;
      }

      const status = computeCodeStatus(codeData, Date.now());
      if (status === 'revoked') {
        const err = new Error('This access code has been revoked by an administrator.');
        err.statusCode = 400;
        err.code = 'CODE_REVOKED';
        throw err;
      }
      if (status === 'expired') {
        const err = new Error('This access code has expired.');
        err.statusCode = 400;
        err.code = 'CODE_EXPIRED';
        throw err;
      }
      if (status === 'used') {
        const err = new Error('This access code has already reached its usage limit.');
        err.statusCode = 409;
        err.code = 'CODE_ALREADY_USED';
        throw err;
      }

      const redemptions = Array.isArray(codeData.redemptions) ? codeData.redemptions.slice() : [];
      if (redemptions.some(r => r && r.uid === decoded.uid)) {
        const err = new Error('You have already redeemed this access code.');
        err.statusCode = 409;
        err.code = 'DUPLICATE_REDEMPTION';
        throw err;
      }

      let instituteId = codeData.instituteId || null;
      let instituteName = codeData.instituteName || null;

      if (instituteId) {
        const instSnap = await tx.get(db.collection('institutes').doc(instituteId));
        if (instSnap.exists) {
          const instData = instSnap.data() || {};
          if (instData.status === 'inactive') {
            const err = new Error('The institute linked to this access code is currently inactive.');
            err.statusCode = 403;
            err.code = 'INSTITUTE_INACTIVE';
            throw err;
          }
          const validUntilMs = parseExpiryMs(instData.validUntil);
          if (validUntilMs !== null && validUntilMs <= Date.now()) {
            const err = new Error('The institute subscription for this access code has expired.');
            err.statusCode = 403;
            err.code = 'INSTITUTE_EXPIRED';
            throw err;
          }
          instituteName = instData.name || instituteName;
        }
      }

      const maxUses = Number.isFinite(Number(codeData.maxUses)) && Number(codeData.maxUses) > 0
        ? Number(codeData.maxUses)
        : 1;
      const prevUsedCount = Number.isFinite(Number(codeData.usedCount))
        ? Number(codeData.usedCount)
        : (codeData.used === true ? 1 : 0);
      const nextUsedCount = prevUsedCount + 1;
      const nowIso = new Date().toISOString();
      const serverTs = FieldValue ? FieldValue.serverTimestamp() : nowIso;

      redemptions.push({
        uid: decoded.uid,
        email: decoded.email || '',
        name: fullName,
        redeemedAt: nowIso
      });

      tx.update(codeRef, {
        role: resolvedRole,
        usedCount: nextUsedCount,
        maxUses,
        used: nextUsedCount >= maxUses,
        status: nextUsedCount >= maxUses ? 'used' : 'active',
        usedByEmail: decoded.email || '',
        usedByUid: decoded.uid,
        lastRedeemedAt: serverTs,
        redemptions
      });

      const existingUser = userSnap.exists ? (userSnap.data() || {}) : {};
      const userPayload = {
        name: fullName,
        email: decoded.email || existingUser.email || '',
        role: resolvedRole,
        status: 'active',
        accessCode: code,
        instituteId: instituteId || existingUser.instituteId || null,
        instituteName: instituteName || existingUser.instituteName || null,
        course: codeData.course || existingUser.course || null,
        lastLogin: serverTs,
        updatedAt: serverTs
      };
      if (!existingUser.createdAt) {
        userPayload.createdAt = serverTs;
      }

      tx.set(userRef, userPayload, { merge: true });

      return {
        uid: decoded.uid,
        name: fullName,
        email: userPayload.email,
        role: resolvedRole,
        status: 'active',
        instituteId: userPayload.instituteId,
        instituteName: userPayload.instituteName,
        course: userPayload.course,
        accessCode: code
      };
    });

    await writeAuditLog({
      actorUid: decoded.uid,
      actorEmail: decoded.email || '',
      action: 'ACCESS_CODE_REDEEMED',
      targetType: 'access_codes',
      targetId: code,
      result: 'success',
      metadata: { role: txResult.role, instituteId: txResult.instituteId }
    });

    return sendJson(res, 200, {
      ok: true,
      user: txResult
    });
  } catch (err) {
    const status = err && err.statusCode ? err.statusCode : 500;
    if (status >= 500) {
      await writeErrorLog({
        module: 'api/auth/redeem-code',
        category: 'CODE_REDEMPTION_ERROR',
        httpStatus: status,
        message: err && err.message ? err.message : 'Code redemption failed'
      });
    }
    return sendJson(res, status, {
      error: (err && err.code) || 'REDEMPTION_FAILED',
      message: (err && err.message) || 'Could not redeem access code.'
    });
  }
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  const deps = loadDeps();
  if (!deps.ok) {
    return fallbackJson(res, 500, {
      error: 'MODULE_LOAD_ERROR',
      message: deps.message
    });
  }

  try {
    const action = resolveAction(req);
    if (action === 'verify') {
      return await handleVerify(req, res, deps);
    }
    if (action === 'redeem-code' || action === 'redeem') {
      return await handleRedeemCode(req, res, deps);
    }

    return deps.authLib.sendJson(res, 404, { error: 'UNKNOWN_AUTH_ACTION', message: 'Unknown authentication endpoint.' });
  } catch (err) {
    return fallbackJson(res, 500, {
      error: 'AUTH_RUNTIME_ERROR',
      message: 'Auth runtime error: ' + String(err && err.message ? err.message : 'Unknown error').slice(0, 180)
    });
  }
};

module.exports.config = { maxDuration: 30 };