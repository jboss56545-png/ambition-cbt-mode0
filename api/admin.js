'use strict';

const { getAdminDb, getFieldValue } = require('../lib/firebase-admin');
const {
  sendJson,
  parseJsonBody,
  requireSuperAdmin,
  writeAuditLog,
  writeErrorLog,
  toIsoDate
} = require('../lib/admin-auth');
const {
  normalizeRole,
  generateAccessCodeString,
  inferRoleFromCode,
  computeCodeStatus
} = require('../lib/access-codes');

function resolveResource(req) {
  if (req.query && req.query.resource) return String(req.query.resource).toLowerCase();
  const url = String(req.url || '');
  const m = url.match(/\/api\/admin\/([a-z0-9_-]+)/i);
  if (m && m[1]) return m[1].toLowerCase();
  const q = url.match(/[?&]resource=([a-z0-9_-]+)/i);
  if (q && q[1]) return q[1].toLowerCase();
  return 'overview';
}

function getQueryParam(req, key) {
  if (req.query && req.query[key] !== undefined) return String(req.query[key]);
  const url = String(req.url || '');
  const qIdx = url.indexOf('?');
  if (qIdx === -1) return '';
  const params = new URLSearchParams(url.slice(qIdx + 1));
  return params.get(key) || '';
}

function monthKeyFromIso(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function buildLast6Months() {
  const now = new Date();
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const label = d.toLocaleString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
    months.push({ key, label });
  }
  return months;
}

function docList(snap) {
  const out = [];
  snap.forEach(doc => out.push({ id: doc.id, ...(doc.data() || {}) }));
  return out;
}

async function handleOverview(req, res) {
  const db = getAdminDb();
  const [usersSnap, instSnap, codesSnap, testsSnap, resultsSnap, auditSnap] = await Promise.all([
    db.collection('users').get(),
    db.collection('institutes').get(),
    db.collection('access_codes').get(),
    db.collection('tests').get(),
    db.collection('results').get(),
    db.collection('audit_logs').limit(50).get()
  ]);

  const users = docList(usersSnap);
  const institutes = docList(instSnap);
  const codes = docList(codesSnap);
  const tests = docList(testsSnap);
  const results = docList(resultsSnap);
  const audits = docList(auditSnap);

  let totalStudents = 0;
  let totalTeachers = 0;
  let activeUsers = 0;
  let inactiveUsers = 0;

  const months = buildLast6Months();
  const userGrowthMap = Object.fromEntries(months.map(m => [m.key, 0]));
  const instGrowthMap = Object.fromEntries(months.map(m => [m.key, 0]));
  const examActivityMap = Object.fromEntries(months.map(m => [m.key, 0]));
  const attemptActivityMap = Object.fromEntries(months.map(m => [m.key, 0]));

  const normalizedUsers = users.map(u => {
    const role = normalizeRole(u.role) || 'student';
    const status = u.status === 'inactive' ? 'inactive' : 'active';
    if (role === 'teacher') totalTeachers++;
    else totalStudents++;
    if (status === 'inactive') inactiveUsers++;
    else activeUsers++;

    const createdIso = toIsoDate(u.createdAt) || toIsoDate(u.lastLogin);
    const mk = monthKeyFromIso(createdIso);
    if (mk && userGrowthMap[mk] !== undefined) userGrowthMap[mk]++;

    return {
      uid: u.id,
      name: u.name || 'Unnamed User',
      email: u.email || '',
      role,
      status,
      instituteName: u.instituteName || null,
      createdAt: createdIso
    };
  });

  institutes.forEach(inst => {
    const mk = monthKeyFromIso(toIsoDate(inst.createdAt));
    if (mk && instGrowthMap[mk] !== undefined) instGrowthMap[mk]++;
  });

  let activeCodes = 0;
  let usedCodes = 0;
  let expiredCodes = 0;
  let revokedCodes = 0;
  const nowMs = Date.now();

  codes.forEach(c => {
    const st = computeCodeStatus(c, nowMs);
    if (st === 'active') activeCodes++;
    else if (st === 'used') usedCodes++;
    else if (st === 'expired') expiredCodes++;
    else if (st === 'revoked') revokedCodes++;
  });

  tests.forEach(t => {
    const mk = monthKeyFromIso(toIsoDate(t.timestamp || t.createdAt));
    if (mk && examActivityMap[mk] !== undefined) examActivityMap[mk]++;
  });

  results.forEach(r => {
    const mk = monthKeyFromIso(toIsoDate(r.timestamp));
    if (mk && attemptActivityMap[mk] !== undefined) attemptActivityMap[mk]++;
  });

  normalizedUsers.sort((a, b) => (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0));

  const recentActivities = audits.map(a => ({
    id: a.id,
    actorEmail: a.actorEmail || '',
    action: a.action || '',
    targetType: a.targetType || '',
    targetId: a.targetId || '',
    result: a.result || 'success',
    timestamp: toIsoDate(a.timestamp)
  })).sort((a, b) => (Date.parse(b.timestamp || 0) || 0) - (Date.parse(a.timestamp || 0) || 0)).slice(0, 10);

  return sendJson(res, 200, {
    stats: {
      totalStudents,
      totalTeachers,
      totalUsers: totalStudents + totalTeachers,
      activeUsers,
      inactiveUsers,
      totalInstitutes: institutes.length,
      activeAccessCodes: activeCodes,
      usedAccessCodes: usedCodes,
      expiredAccessCodes: expiredCodes,
      revokedAccessCodes: revokedCodes,
      totalAccessCodes: codes.length,
      totalExaminations: tests.length,
      totalAttempts: results.length
    },
    charts: {
      labels: months.map(m => m.label),
      userGrowth: months.map(m => userGrowthMap[m.key]),
      roleDistribution: { students: totalStudents, teachers: totalTeachers },
      instituteGrowth: months.map(m => instGrowthMap[m.key]),
      examinationActivity: months.map(m => examActivityMap[m.key]),
      accessCodeUsage: { active: activeCodes, used: usedCodes, expired: expiredCodes, revoked: revokedCodes },
      monthlyAttempts: months.map(m => attemptActivityMap[m.key])
    },
    recentRegistrations: normalizedUsers.slice(0, 8),
    recentActivities
  });
}

async function handleUsers(req, res, adminUser) {
  const db = getAdminDb();
  const FieldValue = getFieldValue();

  if (req.method === 'GET') {
    const uid = getQueryParam(req, 'uid').trim();
    if (uid) {
      const userSnap = await db.collection('users').doc(uid).get();
      if (!userSnap.exists) {
        return sendJson(res, 404, { error: 'USER_NOT_FOUND', message: 'User not found.' });
      }
      const u = userSnap.data() || {};
      const [resultsSnap, codesSnap] = await Promise.all([
        db.collection('results').where('studentId', '==', uid).get(),
        db.collection('access_codes').get()
      ]);

      const examHistory = docList(resultsSnap).map(r => ({
        id: r.id,
        testName: r.testName || 'Untitled Test',
        testId: r.testId || null,
        type: r.type || 'self',
        score: Number(r.score || 0),
        pct: Number(r.pct || 0),
        correct: Number(r.correct || 0),
        wrong: Number(r.wrong || 0),
        timestamp: toIsoDate(r.timestamp)
      })).sort((a, b) => (Date.parse(b.timestamp || 0) || 0) - (Date.parse(a.timestamp || 0) || 0));

      const codeHistory = docList(codesSnap).filter(c => {
        if (c.usedByUid === uid) return true;
        if (u.email && c.usedByEmail && c.usedByEmail.toLowerCase() === String(u.email).toLowerCase()) return true;
        if (u.accessCode && c.id === u.accessCode) return true;
        if (Array.isArray(c.redemptions) && c.redemptions.some(r => r && r.uid === uid)) return true;
        return false;
      }).map(c => ({
        code: c.id,
        role: inferRoleFromCode(c.id, c) || 'student',
        instituteName: c.instituteName || null,
        status: computeCodeStatus(c),
        redeemedAt: toIsoDate(c.lastRedeemedAt || c.createdAt)
      }));

      return sendJson(res, 200, {
        user: {
          uid,
          name: u.name || 'Unnamed User',
          email: u.email || '',
          role: normalizeRole(u.role) || 'student',
          status: u.status === 'inactive' ? 'inactive' : 'active',
          instituteId: u.instituteId || null,
          instituteName: u.instituteName || null,
          course: u.course || null,
          accessCode: u.accessCode || null,
          createdAt: toIsoDate(u.createdAt),
          lastLogin: toIsoDate(u.lastLogin)
        },
        examHistory,
        codeHistory
      });
    }

    const search = getQueryParam(req, 'search').trim().toLowerCase();
    const roleFilter = getQueryParam(req, 'role').trim().toLowerCase();
    const statusFilter = getQueryParam(req, 'status').trim().toLowerCase();
    const page = Math.max(1, parseInt(getQueryParam(req, 'page') || '1', 10) || 1);
    const pageSize = Math.min(50, Math.max(5, parseInt(getQueryParam(req, 'pageSize') || '15', 10) || 15));

    const snap = await db.collection('users').get();
    let list = docList(snap).map(u => ({
      uid: u.id,
      name: u.name || 'Unnamed User',
      email: u.email || '',
      role: normalizeRole(u.role) || 'student',
      status: u.status === 'inactive' ? 'inactive' : 'active',
      instituteId: u.instituteId || null,
      instituteName: u.instituteName || null,
      accessCode: u.accessCode || null,
      createdAt: toIsoDate(u.createdAt) || toIsoDate(u.lastLogin),
      lastLogin: toIsoDate(u.lastLogin)
    }));

    if (roleFilter === 'student' || roleFilter === 'teacher') {
      list = list.filter(u => u.role === roleFilter);
    }
    if (statusFilter === 'active' || statusFilter === 'inactive') {
      list = list.filter(u => u.status === statusFilter);
    }
    if (search) {
      list = list.filter(u =>
        u.name.toLowerCase().includes(search) ||
        u.email.toLowerCase().includes(search) ||
        u.uid.toLowerCase().includes(search) ||
        (u.instituteName || '').toLowerCase().includes(search)
      );
    }

    list.sort((a, b) => (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0));

    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const items = list.slice((safePage - 1) * pageSize, safePage * pageSize);

    return sendJson(res, 200, {
      items,
      pagination: { page: safePage, pageSize, total, totalPages }
    });
  }

  if (req.method === 'PATCH') {
    const body = parseJsonBody(req);
    if (!body || !body.uid) {
      return sendJson(res, 400, { error: 'BAD_REQUEST', message: 'User UID is required.' });
    }
    const uid = String(body.uid).trim();
    const userRef = db.collection('users').doc(uid);
    const snap = await userRef.get();
    if (!snap.exists) {
      return sendJson(res, 404, { error: 'USER_NOT_FOUND', message: 'User not found.' });
    }

    const updates = {
      updatedAt: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString()
    };

    if (body.status === 'active' || body.status === 'inactive') {
      updates.status = body.status;
    }
    if (typeof body.instituteId === 'string') {
      const instId = body.instituteId.trim();
      if (!instId) {
        updates.instituteId = null;
        updates.instituteName = null;
      } else {
        const instSnap = await db.collection('institutes').doc(instId).get();
        if (!instSnap.exists) {
          return sendJson(res, 404, { error: 'INSTITUTE_NOT_FOUND', message: 'Selected institute does not exist.' });
        }
        updates.instituteId = instId;
        updates.instituteName = instSnap.data().name || '';
      }
    }

    await userRef.set(updates, { merge: true });
    await writeAuditLog({
      actorUid: adminUser.uid,
      actorEmail: adminUser.email,
      action: updates.status ? `USER_${updates.status.toUpperCase()}` : 'USER_UPDATED',
      targetType: 'users',
      targetId: uid,
      result: 'success',
      metadata: { status: updates.status || null, instituteId: updates.instituteId !== undefined ? updates.instituteId : undefined }
    });

    return sendJson(res, 200, { ok: true, uid, updates: { status: updates.status, instituteId: updates.instituteId, instituteName: updates.instituteName } });
  }

  return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'GET or PATCH only.' });
}

async function handleInstitutes(req, res, adminUser) {
  const db = getAdminDb();
  const FieldValue = getFieldValue();

  if (req.method === 'GET') {
    const [instSnap, usersSnap, testsSnap] = await Promise.all([
      db.collection('institutes').get(),
      db.collection('users').get(),
      db.collection('tests').get()
    ]);

    const studentCounts = {};
    const teacherCounts = {};
    const examCounts = {};

    docList(usersSnap).forEach(u => {
      if (!u.instituteId) return;
      const role = normalizeRole(u.role) || 'student';
      if (role === 'teacher') teacherCounts[u.instituteId] = (teacherCounts[u.instituteId] || 0) + 1;
      else studentCounts[u.instituteId] = (studentCounts[u.instituteId] || 0) + 1;
    });

    docList(testsSnap).forEach(t => {
      if (!t.instituteId) return;
      examCounts[t.instituteId] = (examCounts[t.instituteId] || 0) + 1;
    });

    const items = docList(instSnap).map(inst => ({
      id: inst.id,
      name: inst.name || 'Unnamed Institute',
      code: inst.code || '',
      logoUrl: inst.logoUrl || '',
      ownerName: inst.ownerName || '',
      ownerEmail: inst.ownerEmail || '',
      contactPhone: inst.contactPhone || '',
      contactEmail: inst.contactEmail || '',
      courses: Array.isArray(inst.courses) ? inst.courses : [],
      validUntil: toIsoDate(inst.validUntil),
      status: inst.status === 'inactive' ? 'inactive' : 'active',
      branding: inst.branding || { accentColor: '#3b82f6', tagline: '' },
      studentCount: studentCounts[inst.id] || 0,
      teacherCount: teacherCounts[inst.id] || 0,
      examCount: examCounts[inst.id] || 0,
      createdAt: toIsoDate(inst.createdAt)
    })).sort((a, b) => (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0));

    return sendJson(res, 200, { items });
  }

  if (req.method === 'POST') {
    const body = parseJsonBody(req);
    if (!body) return sendJson(res, 400, { error: 'INVALID_JSON', message: 'Invalid request payload.' });

    const name = String(body.name || '').trim();
    const code = String(body.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!name || name.length < 2) {
      return sendJson(res, 400, { error: 'INVALID_NAME', message: 'Institute name is required.' });
    }
    if (!code || code.length < 2 || code.length > 24) {
      return sendJson(res, 400, { error: 'INVALID_CODE', message: 'Institute code (2–24 alphanumeric chars) is required.' });
    }

    const existing = await db.collection('institutes').where('code', '==', code).limit(1).get();
    if (!existing.empty) {
      return sendJson(res, 409, { error: 'DUPLICATE_CODE', message: `Institute code "${code}" already exists.` });
    }

    const courses = Array.isArray(body.courses)
      ? body.courses.map(c => String(c).trim()).filter(Boolean)
      : String(body.courses || '').split(',').map(c => c.trim()).filter(Boolean);

    const serverTs = FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString();
    const record = {
      name,
      code,
      logoUrl: String(body.logoUrl || '').trim().slice(0, 500),
      ownerName: String(body.ownerName || '').trim().slice(0, 120),
      ownerEmail: String(body.ownerEmail || '').trim().slice(0, 150),
      contactPhone: String(body.contactPhone || '').trim().slice(0, 40),
      contactEmail: String(body.contactEmail || '').trim().slice(0, 150),
      courses,
      validUntil: body.validUntil ? String(body.validUntil).trim() : null,
      status: 'active',
      branding: {
        accentColor: /^#[0-9a-fA-F]{6}$/.test(String(body.accentColor || '')) ? body.accentColor : '#3b82f6',
        tagline: String(body.tagline || '').trim().slice(0, 160)
      },
      createdAt: serverTs,
      updatedAt: serverTs
    };

    const ref = await db.collection('institutes').add(record);
    await writeAuditLog({
      actorUid: adminUser.uid,
      actorEmail: adminUser.email,
      action: 'INSTITUTE_CREATED',
      targetType: 'institutes',
      targetId: ref.id,
      result: 'success',
      metadata: { name, code }
    });

    return sendJson(res, 201, { ok: true, id: ref.id, institute: { id: ref.id, ...record } });
  }

  if (req.method === 'PATCH') {
    const body = parseJsonBody(req);
    if (!body || !body.id) {
      return sendJson(res, 400, { error: 'BAD_REQUEST', message: 'Institute ID is required.' });
    }
    const id = String(body.id).trim();
    const ref = db.collection('institutes').doc(id);
    const snap = await ref.get();
    if (!snap.exists) {
      return sendJson(res, 404, { error: 'INSTITUTE_NOT_FOUND', message: 'Institute not found.' });
    }

    const updates = {
      updatedAt: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString()
    };
    if (typeof body.name === 'string' && body.name.trim().length >= 2) updates.name = body.name.trim();
    if (typeof body.logoUrl === 'string') updates.logoUrl = body.logoUrl.trim().slice(0, 500);
    if (typeof body.ownerName === 'string') updates.ownerName = body.ownerName.trim().slice(0, 120);
    if (typeof body.ownerEmail === 'string') updates.ownerEmail = body.ownerEmail.trim().slice(0, 150);
    if (typeof body.contactPhone === 'string') updates.contactPhone = body.contactPhone.trim().slice(0, 40);
    if (typeof body.contactEmail === 'string') updates.contactEmail = body.contactEmail.trim().slice(0, 150);
    if (body.courses !== undefined) {
      updates.courses = Array.isArray(body.courses)
        ? body.courses.map(c => String(c).trim()).filter(Boolean)
        : String(body.courses || '').split(',').map(c => c.trim()).filter(Boolean);
    }
    if (body.validUntil !== undefined) updates.validUntil = body.validUntil ? String(body.validUntil).trim() : null;
    if (body.status === 'active' || body.status === 'inactive') updates.status = body.status;
    if (body.accentColor || body.tagline !== undefined) {
      const existingBranding = snap.data().branding || {};
      updates.branding = {
        accentColor: /^#[0-9a-fA-F]{6}$/.test(String(body.accentColor || '')) ? body.accentColor : (existingBranding.accentColor || '#3b82f6'),
        tagline: body.tagline !== undefined ? String(body.tagline).trim().slice(0, 160) : (existingBranding.tagline || '')
      };
    }

    await ref.set(updates, { merge: true });
    await writeAuditLog({
      actorUid: adminUser.uid,
      actorEmail: adminUser.email,
      action: updates.status ? `INSTITUTE_${updates.status.toUpperCase()}` : 'INSTITUTE_UPDATED',
      targetType: 'institutes',
      targetId: id,
      result: 'success',
      metadata: { name: updates.name || snap.data().name }
    });

    return sendJson(res, 200, { ok: true, id });
  }

  return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'GET, POST, or PATCH only.' });
}

async function handleAccessCodes(req, res, adminUser) {
  const db = getAdminDb();
  const FieldValue = getFieldValue();

  if (req.method === 'GET') {
    const search = getQueryParam(req, 'search').trim().toLowerCase();
    const statusFilter = getQueryParam(req, 'status').trim().toLowerCase();
    const roleFilter = getQueryParam(req, 'role').trim().toLowerCase();

    const snap = await db.collection('access_codes').get();
    const nowMs = Date.now();
    let items = docList(snap).map(c => {
      const role = inferRoleFromCode(c.id, c) || 'student';
      const status = computeCodeStatus(c, nowMs);
      const maxUses = Number.isFinite(Number(c.maxUses)) && Number(c.maxUses) > 0 ? Number(c.maxUses) : 1;
      const usedCount = Number.isFinite(Number(c.usedCount)) ? Number(c.usedCount) : (c.used === true ? 1 : 0);
      return {
        code: c.id,
        role,
        status,
        instituteId: c.instituteId || null,
        instituteName: c.instituteName || null,
        course: c.course || null,
        maxUses,
        usedCount,
        usedByEmail: c.usedByEmail || null,
        expiresAt: toIsoDate(c.expiresAt),
        createdAt: toIsoDate(c.createdAt),
        lastRedeemedAt: toIsoDate(c.lastRedeemedAt),
        redemptions: Array.isArray(c.redemptions) ? c.redemptions : []
      };
    });

    if (statusFilter && ['active', 'used', 'expired', 'revoked'].includes(statusFilter)) {
      items = items.filter(i => i.status === statusFilter);
    }
    if (roleFilter === 'student' || roleFilter === 'teacher') {
      items = items.filter(i => i.role === roleFilter);
    }
    if (search) {
      items = items.filter(i =>
        i.code.toLowerCase().includes(search) ||
        (i.instituteName || '').toLowerCase().includes(search) ||
        (i.course || '').toLowerCase().includes(search) ||
        (i.usedByEmail || '').toLowerCase().includes(search)
      );
    }

    items.sort((a, b) => (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0));
    return sendJson(res, 200, { items });
  }

  if (req.method === 'POST') {
    const body = parseJsonBody(req);
    if (!body) return sendJson(res, 400, { error: 'INVALID_JSON', message: 'Invalid request payload.' });

    const role = normalizeRole(body.role);
    if (!role) {
      return sendJson(res, 400, {
        error: 'INVALID_ROLE',
        message: 'Only STUDENT and TEACHER access codes can be generated. Super Admin codes are strictly prohibited.'
      });
    }

    const quantity = Math.min(50, Math.max(1, parseInt(body.quantity || '1', 10) || 1));
    const maxUses = Math.min(500, Math.max(1, parseInt(body.maxUses || '1', 10) || 1));
    const course = String(body.course || '').trim().slice(0, 120) || null;
    const expiresAt = body.expiresAt ? String(body.expiresAt).trim() : null;

    let instituteId = body.instituteId ? String(body.instituteId).trim() : null;
    let instituteName = null;
    if (instituteId) {
      const instSnap = await db.collection('institutes').doc(instituteId).get();
      if (!instSnap.exists) {
        return sendJson(res, 404, { error: 'INSTITUTE_NOT_FOUND', message: 'Selected institute does not exist.' });
      }
      instituteName = instSnap.data().name || null;
    }

    const serverTs = FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString();
    const generated = [];

    for (let i = 0; i < quantity; i++) {
      let code = '';
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = generateAccessCodeString(role);
        const existing = await db.collection('access_codes').doc(candidate).get();
        if (!existing.exists) {
          code = candidate;
          break;
        }
      }
      if (!code) {
        return sendJson(res, 500, { error: 'CODE_GENERATION_COLLISION', message: 'Could not generate unique code. Retry.' });
      }

      const payload = {
        role,
        instituteId,
        instituteName,
        course,
        maxUses,
        usedCount: 0,
        used: false,
        revoked: false,
        status: 'active',
        expiresAt,
        redemptions: [],
        createdByEmail: adminUser.email,
        createdAt: serverTs
      };

      await db.collection('access_codes').doc(code).set(payload);
      generated.push({ code, role, instituteId, instituteName, course, maxUses, expiresAt, status: 'active' });
    }

    await writeAuditLog({
      actorUid: adminUser.uid,
      actorEmail: adminUser.email,
      action: quantity > 1 ? 'ACCESS_CODES_BULK_GENERATED' : 'ACCESS_CODE_GENERATED',
      targetType: 'access_codes',
      targetId: generated[0].code,
      result: 'success',
      metadata: { role, quantity, maxUses, instituteId, course }
    });

    return sendJson(res, 201, { ok: true, generated });
  }

  if (req.method === 'PATCH') {
    const body = parseJsonBody(req);
    if (!body || !body.code) {
      return sendJson(res, 400, { error: 'BAD_REQUEST', message: 'Access code is required.' });
    }
    const code = String(body.code).trim().toUpperCase();
    const ref = db.collection('access_codes').doc(code);
    const snap = await ref.get();
    if (!snap.exists) {
      return sendJson(res, 404, { error: 'CODE_NOT_FOUND', message: 'Access code not found.' });
    }

    const action = String(body.action || 'revoke').toLowerCase();
    const serverTs = FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString();

    if (action === 'revoke') {
      await ref.set({ revoked: true, status: 'revoked', revokedAt: serverTs, revokedBy: adminUser.email }, { merge: true });
      await writeAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        action: 'ACCESS_CODE_REVOKED',
        targetType: 'access_codes',
        targetId: code,
        result: 'success',
        metadata: {}
      });
      return sendJson(res, 200, { ok: true, code, status: 'revoked' });
    }

    return sendJson(res, 400, { error: 'INVALID_ACTION', message: 'Unsupported access code action.' });
  }

  return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'GET, POST, or PATCH only.' });
}

async function handleExams(req, res, adminUser) {
  const db = getAdminDb();
  const FieldValue = getFieldValue();

  if (req.method === 'GET') {
    const examId = getQueryParam(req, 'id').trim();
    const [testsSnap, resultsSnap] = await Promise.all([
      examId ? db.collection('tests').doc(examId).get() : db.collection('tests').get(),
      db.collection('results').get()
    ]);

    const allResults = docList(resultsSnap);

    if (examId) {
      if (!testsSnap.exists) {
        return sendJson(res, 404, { error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
      }
      const t = testsSnap.data() || {};
      const attempts = allResults
        .filter(r => r.testId === examId)
        .map(r => ({
          id: r.id,
          studentName: r.studentName || 'Student',
          studentId: r.studentId || '',
          score: Number(r.score || 0),
          pct: Number(r.pct || 0),
          correct: Number(r.correct || 0),
          wrong: Number(r.wrong || 0),
          timestamp: toIsoDate(r.timestamp)
        }))
        .sort((a, b) => (Date.parse(b.timestamp || 0) || 0) - (Date.parse(a.timestamp || 0) || 0));

      return sendJson(res, 200, {
        exam: {
          id: examId,
          name: t.name || 'Untitled Exam',
          subject: t.subject || 'General',
          teacherName: t.teacherName || 'Teacher',
          teacherId: t.teacherId || null,
          instituteId: t.instituteId || null,
          instituteName: t.instituteName || null,
          status: t.status === 'draft' ? 'draft' : 'published',
          timeLimit: Number(t.timeLimit || 15),
          questionCount: Array.isArray(t.questions) ? t.questions.length : 0,
          questions: Array.isArray(t.questions) ? t.questions.slice(0, 50) : [],
          timestamp: toIsoDate(t.timestamp)
        },
        attempts
      });
    }

    const search = getQueryParam(req, 'search').trim().toLowerCase();
    const statusFilter = getQueryParam(req, 'status').trim().toLowerCase();
    const instituteFilter = getQueryParam(req, 'instituteId').trim();

    const statsByTest = {};
    allResults.forEach(r => {
      if (!r.testId) return;
      if (!statsByTest[r.testId]) statsByTest[r.testId] = { attempts: 0, pctSum: 0 };
      statsByTest[r.testId].attempts += 1;
      statsByTest[r.testId].pctSum += Number(r.pct || 0);
    });

    let items = docList(testsSnap).map(t => {
      const st = statsByTest[t.id] || { attempts: 0, pctSum: 0 };
      return {
        id: t.id,
        name: t.name || 'Untitled Exam',
        subject: t.subject || 'General',
        teacherName: t.teacherName || 'Teacher',
        instituteId: t.instituteId || null,
        instituteName: t.instituteName || null,
        status: t.status === 'draft' ? 'draft' : 'published',
        questionCount: Array.isArray(t.questions) ? t.questions.length : 0,
        timeLimit: Number(t.timeLimit || 15),
        attempts: st.attempts,
        avgPct: st.attempts > 0 ? Math.round(st.pctSum / st.attempts) : null,
        timestamp: toIsoDate(t.timestamp)
      };
    });

    if (statusFilter === 'published' || statusFilter === 'draft') {
      items = items.filter(i => i.status === statusFilter);
    }
    if (instituteFilter) {
      items = items.filter(i => i.instituteId === instituteFilter);
    }
    if (search) {
      items = items.filter(i =>
        i.name.toLowerCase().includes(search) ||
        i.subject.toLowerCase().includes(search) ||
        i.teacherName.toLowerCase().includes(search)
      );
    }

    items.sort((a, b) => (Date.parse(b.timestamp || 0) || 0) - (Date.parse(a.timestamp || 0) || 0));
    return sendJson(res, 200, { items });
  }

  if (req.method === 'PATCH') {
    const body = parseJsonBody(req);
    if (!body || !body.id) {
      return sendJson(res, 400, { error: 'BAD_REQUEST', message: 'Exam ID is required.' });
    }
    const id = String(body.id).trim();
    const ref = db.collection('tests').doc(id);
    const snap = await ref.get();
    if (!snap.exists) {
      return sendJson(res, 404, { error: 'EXAM_NOT_FOUND', message: 'Examination not found.' });
    }

    const updates = {
      updatedAt: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString()
    };
    if (body.status === 'published' || body.status === 'draft') {
      updates.status = body.status;
    }

    await ref.set(updates, { merge: true });
    await writeAuditLog({
      actorUid: adminUser.uid,
      actorEmail: adminUser.email,
      action: 'EXAM_UPDATED',
      targetType: 'tests',
      targetId: id,
      result: 'success',
      metadata: { status: updates.status || null }
    });

    return sendJson(res, 200, { ok: true, id, status: updates.status });
  }

  return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'GET or PATCH only.' });
}

async function handleAnalytics(req, res) {
  const db = getAdminDb();
  const [resultsSnap, testsSnap, usersSnap, instSnap] = await Promise.all([
    db.collection('results').get(),
    db.collection('tests').get(),
    db.collection('users').get(),
    db.collection('institutes').get()
  ]);

  const results = docList(resultsSnap);
  const tests = docList(testsSnap);
  const users = docList(usersSnap);
  const institutes = docList(instSnap);

  const testById = Object.fromEntries(tests.map(t => [t.id, t]));
  const userById = Object.fromEntries(users.map(u => [u.id, u]));
  const instById = Object.fromEntries(institutes.map(i => [i.id, i]));

  let pctSum = 0;
  const uniqueStudents = new Set();
  const uniqueExamsCompleted = new Set();
  const subjectStats = {};
  const instituteStats = {};

  const normalizedResults = results.map(r => {
    const pct = Number(r.pct || 0);
    pctSum += pct;
    if (r.studentId) uniqueStudents.add(r.studentId);
    if (r.testId) uniqueExamsCompleted.add(r.testId);

    const linkedTest = r.testId ? testById[r.testId] : null;
    const subject = r.subject || (linkedTest && linkedTest.subject) || 'General';
    if (!subjectStats[subject]) subjectStats[subject] = { subject, attempts: 0, pctSum: 0 };
    subjectStats[subject].attempts += 1;
    subjectStats[subject].pctSum += pct;

    const linkedUser = r.studentId ? userById[r.studentId] : null;
    const instId = r.instituteId || (linkedUser && linkedUser.instituteId) || 'unassigned';
    const instName = (instById[instId] && instById[instId].name) || (linkedUser && linkedUser.instituteName) || 'Independent / Unassigned';
    if (!instituteStats[instId]) instituteStats[instId] = { instituteId: instId, instituteName: instName, attempts: 0, pctSum: 0, students: new Set() };
    instituteStats[instId].attempts += 1;
    instituteStats[instId].pctSum += pct;
    if (r.studentId) instituteStats[instId].students.add(r.studentId);

    return {
      id: r.id,
      studentName: r.studentName || 'Student',
      testName: r.testName || 'Test',
      subject,
      score: Number(r.score || 0),
      pct,
      type: r.type || 'self',
      timestamp: toIsoDate(r.timestamp)
    };
  });

  normalizedResults.sort((a, b) => (Date.parse(b.timestamp || 0) || 0) - (Date.parse(a.timestamp || 0) || 0));

  const subjectAnalytics = Object.values(subjectStats).map(s => ({
    subject: s.subject,
    attempts: s.attempts,
    avgPct: s.attempts > 0 ? Math.round(s.pctSum / s.attempts) : 0
  })).sort((a, b) => b.attempts - a.attempts);

  const instituteParticipation = Object.values(instituteStats).map(i => ({
    instituteId: i.instituteId,
    instituteName: i.instituteName,
    attempts: i.attempts,
    uniqueStudents: i.students.size,
    avgPct: i.attempts > 0 ? Math.round(i.pctSum / i.attempts) : 0
  })).sort((a, b) => b.attempts - a.attempts);

  return sendJson(res, 200, {
    summary: {
      totalAttempts: results.length,
      completedExams: uniqueExamsCompleted.size,
      averagePerformance: results.length > 0 ? Math.round(pctSum / results.length) : 0,
      engagedStudents: uniqueStudents.size,
      totalRegisteredStudents: users.filter(u => (normalizeRole(u.role) || 'student') === 'student').length
    },
    subjectAnalytics,
    instituteParticipation,
    recentActivity: normalizedResults.slice(0, 15)
  });
}

async function handleLogs(req, res) {
  const db = getAdminDb();
  const type = getQueryParam(req, 'type').trim().toLowerCase() || 'audit';
  const collectionName = type === 'errors' ? 'error_logs' : 'audit_logs';

  const snap = await db.collection(collectionName).limit(100).get();
  const items = docList(snap).map(d => ({
    id: d.id,
    ...d,
    timestamp: toIsoDate(d.timestamp)
  })).sort((a, b) => (Date.parse(b.timestamp || 0) || 0) - (Date.parse(a.timestamp || 0) || 0));

  return sendJson(res, 200, { type, items });
}

async function handleSettings(req, res, adminUser) {
  const db = getAdminDb();
  const FieldValue = getFieldValue();
  const ref = db.collection('platform_settings').doc('global');

  const defaults = {
    platformName: 'ASVIRO CBT',
    supportEmail: '',
    allowNewRegistrations: true,
    maintenanceMode: false,
    defaultCorrectMarks: 5,
    defaultNegativeMarks: 1,
    announcementBanner: ''
  };

  if (req.method === 'GET') {
    const snap = await ref.get();
    const data = snap.exists ? snap.data() : {};
    return sendJson(res, 200, {
      settings: {
        ...defaults,
        ...data,
        updatedAt: toIsoDate(data.updatedAt)
      }
    });
  }

  if (req.method === 'PATCH') {
    const body = parseJsonBody(req);
    if (!body) return sendJson(res, 400, { error: 'INVALID_JSON', message: 'Invalid settings payload.' });

    const updates = {
      platformName: String(body.platformName || defaults.platformName).trim().slice(0, 80),
      supportEmail: String(body.supportEmail || '').trim().slice(0, 150),
      allowNewRegistrations: body.allowNewRegistrations !== false,
      maintenanceMode: body.maintenanceMode === true,
      defaultCorrectMarks: Math.min(20, Math.max(1, Number(body.defaultCorrectMarks) || 5)),
      defaultNegativeMarks: Math.min(10, Math.max(0, Number(body.defaultNegativeMarks) || 1)),
      announcementBanner: String(body.announcementBanner || '').trim().slice(0, 240),
      updatedBy: adminUser.email,
      updatedAt: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString()
    };

    await ref.set(updates, { merge: true });
    await writeAuditLog({
      actorUid: adminUser.uid,
      actorEmail: adminUser.email,
      action: 'SETTINGS_UPDATED',
      targetType: 'platform_settings',
      targetId: 'global',
      result: 'success',
      metadata: { allowNewRegistrations: updates.allowNewRegistrations, maintenanceMode: updates.maintenanceMode }
    });

    return sendJson(res, 200, { ok: true, settings: updates });
  }

  return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'GET or PATCH only.' });
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  const resource = resolveResource(req);
  const adminUser = await requireSuperAdmin(req, res, `api/admin/${resource}`);
  if (!adminUser) return;

  try {
    switch (resource) {
      case 'overview':
        return await handleOverview(req, res);
      case 'users':
        return await handleUsers(req, res, adminUser);
      case 'institutes':
        return await handleInstitutes(req, res, adminUser);
      case 'access-codes':
        return await handleAccessCodes(req, res, adminUser);
      case 'exams':
        return await handleExams(req, res, adminUser);
      case 'analytics':
        return await handleAnalytics(req, res);
      case 'logs':
        return await handleLogs(req, res);
      case 'settings':
        return await handleSettings(req, res, adminUser);
      default:
        return sendJson(res, 404, { error: 'UNKNOWN_RESOURCE', message: 'Unknown Super Admin endpoint.' });
    }
  } catch (err) {
    await writeErrorLog({
      module: `api/admin/${resource}`,
      category: 'ADMIN_API_ERROR',
      httpStatus: 500,
      message: err && err.message ? err.message : 'Admin endpoint error'
    });
    return sendJson(res, 500, {
      error: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred while processing the admin request.'
    });
  }
};

module.exports.config = { maxDuration: 60 };
