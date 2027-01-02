import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.9.0/firebase-app.js';
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/10.9.0/firebase-auth.js';

const firebaseConfig = {
  apiKey: 'AIzaSyBI5-BN0V5SNOLUCNzZ8ffC8y-mf_6sYqs',
  authDomain: 'ambition-cbt.firebaseapp.com',
  projectId: 'ambition-cbt',
  storageBucket: 'ambition-cbt.firebasestorage.app',
  messagingSenderId: '1033882593149',
  appId: '1:1033882593149:web:379378c0e33f4fd998ce14'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

const SECTION_TITLES = {
  overview: 'Overview',
  users: 'User Management',
  institutes: 'Institute Management',
  'access-codes': 'Access Codes',
  exams: 'Examination Management',
  analytics: 'Results & Analytics',
  health: 'System Health',
  'error-logs': 'Error Logs',
  'audit-logs': 'Audit Logs',
  settings: 'Settings'
};

const state = {
  fbUser: null,
  adminUser: null,
  section: 'overview',
  charts: [],
  institutesCache: [],
  usersQuery: { search: '', role: '', status: '', page: 1 },
  codesQuery: { search: '', role: '', status: '' },
  examsQuery: { search: '', status: '', instituteId: '' },
  logsSearch: ''
};

function $(id) { return document.getElementById(id); }

function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function fmtShortDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

function showToast(msg) {
  const el = $('toastRoot');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

function destroyCharts() {
  state.charts.forEach(c => { try { c.destroy(); } catch (_) {} });
  state.charts = [];
}

function closeSidebar() {
  $('sidebar').classList.remove('open');
  $('sidebarBackdrop').classList.add('hidden');
}

function openSidebar() {
  $('sidebar').classList.add('open');
  $('sidebarBackdrop').classList.remove('hidden');
}

function openModal(title, bodyHtml) {
  const root = $('modalRoot');
  root.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true">
      <div class="modal-head">
        <h3>${esc(title)}</h3>
        <button type="button" class="btn sm" id="btnModalClose">✕</button>
      </div>
      <div id="modalBody">${bodyHtml}</div>
    </div>
  `;
  root.classList.remove('hidden');
  $('btnModalClose').onclick = closeModal;
  root.onclick = (e) => { if (e.target === root) closeModal(); };
}

function closeModal() {
  $('modalRoot').classList.add('hidden');
  $('modalRoot').innerHTML = '';
}

async function apiFetch(path, opts = {}) {
  if (!state.fbUser) throw new Error('Not signed in');
  const token = await state.fbUser.getIdToken();
  const headers = Object.assign({ Authorization: `Bearer ${token}` }, opts.headers || {});
  if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';

  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : undefined
  });

  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403) {
    if (path.startsWith('/api/admin')) {
      showGate('denied', data.message || 'Your Super Admin session is no longer authorized.');
    }
    throw new Error(data.message || 'Unauthorized');
  }
  if (!res.ok) {
    throw new Error(data.message || data.error || `Request failed (${res.status})`);
  }
  return data;
}

function showGate(mode, message) {
  $('adminShell').classList.add('hidden');
  $('adminGate').classList.remove('hidden');
  $('gateLoading').classList.add('hidden');
  $('gateSignIn').classList.add('hidden');
  $('gateDenied').classList.add('hidden');

  if (mode === 'loading') $('gateLoading').classList.remove('hidden');
  if (mode === 'signin') $('gateSignIn').classList.remove('hidden');
  if (mode === 'denied') {
    $('gateDenied').classList.remove('hidden');
    if (message) $('gateDeniedMsg').textContent = message;
  }
}

function renderSkeleton() {
  $('sectionContent').innerHTML = `
    <div class="kpi-grid">
      ${Array.from({ length: 4 }).map(() => '<div class="kpi-card"><div class="skeleton" style="width:55%;margin-bottom:12px;"></div><div class="skeleton" style="height:28px;width:40%;"></div></div>').join('')}
    </div>
    <div class="panel"><div class="skeleton" style="height:22px;width:30%;margin-bottom:14px;"></div><div class="skeleton" style="height:180px;"></div></div>
  `;
}

function renderError(err, retryFn) {
  $('sectionContent').innerHTML = `
    <div class="error-banner">
      <span>⚠️ ${esc(err && err.message ? err.message : 'Failed to load data.')}</span>
      <button type="button" class="btn sm" id="btnRetrySection">Retry</button>
    </div>
  `;
  const btn = $('btnRetrySection');
  if (btn && retryFn) btn.onclick = retryFn;
}

function statusBadge(status) {
  const s = String(status || '').toLowerCase();
  if (['active', 'published', 'healthy', 'connected', 'initialized', 'operational', 'configured', 'success'].includes(s)) {
    return `<span class="badge green">${esc(status)}</span>`;
  }
  if (['inactive', 'revoked', 'error', 'unavailable', 'denied', 'degraded'].includes(s)) {
    return `<span class="badge red">${esc(status)}</span>`;
  }
  if (['expired', 'draft', 'missing_super_admin_email'].includes(s)) {
    return `<span class="badge amber">${esc(status.replace(/_/g, ' '))}</span>`;
  }
  if (['used', 'teacher'].includes(s)) {
    return `<span class="badge violet">${esc(status)}</span>`;
  }
  return `<span class="badge blue">${esc(status)}</span>`;
}

function createChart(canvasId, config) {
  const el = $(canvasId);
  if (!el || typeof window.Chart === 'undefined') return;
  const chart = new window.Chart(el.getContext('2d'), config);
  state.charts.push(chart);
}

const CHART_BASE_OPTS = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { labels: { color: '#8ea3c7', font: { size: 11 } } }
  },
  scales: {
    x: { grid: { display: false }, ticks: { color: '#8ea3c7', font: { size: 11 } } },
    y: { beginAtZero: true, grid: { color: 'rgba(148,163,184,0.1)' }, ticks: { color: '#8ea3c7', precision: 0, font: { size: 11 } } }
  }
};

// ==================== 1. OVERVIEW ====================
async function renderOverview() {
  destroyCharts();
  renderSkeleton();
  try {
    const data = await apiFetch('/api/admin?resource=overview');
    const s = data.stats;
    const c = data.charts;

    $('sectionContent').innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Total Students</span><span>🎓</span></div>
          <div class="kpi-val">${s.totalStudents}</div>
          <div class="kpi-sub">${s.activeUsers} active accounts total</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Total Teachers</span><span>👨‍🏫</span></div>
          <div class="kpi-val">${s.totalTeachers}</div>
          <div class="kpi-sub">${s.inactiveUsers} deactivated accounts</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Total Institutes</span><span>🏛️</span></div>
          <div class="kpi-val">${s.totalInstitutes}</div>
          <div class="kpi-sub">Registered coaching / schools</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Examinations</span><span>📝</span></div>
          <div class="kpi-val">${s.totalExaminations}</div>
          <div class="kpi-sub">${s.totalAttempts} total student attempts</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Active Codes</span><span>🔑</span></div>
          <div class="kpi-val" style="color:var(--green);">${s.activeAccessCodes}</div>
          <div class="kpi-sub">Ready for redemption</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Used Codes</span><span>✅</span></div>
          <div class="kpi-val" style="color:var(--cyan);">${s.usedAccessCodes}</div>
          <div class="kpi-sub">Redeemed by users</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Expired Codes</span><span>⏳</span></div>
          <div class="kpi-val" style="color:var(--amber);">${s.expiredAccessCodes}</div>
          <div class="kpi-sub">${s.revokedAccessCodes} revoked</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Total Attempts</span><span>🎯</span></div>
          <div class="kpi-val" style="color:var(--violet);">${s.totalAttempts}</div>
          <div class="kpi-sub">Live Firestore results</div>
        </div>
      </div>

      <div class="panel-grid">
        <div class="panel">
          <div class="panel-head"><h2 class="panel-title">User Growth (6 Months)</h2></div>
          <div class="chart-box"><canvas id="chUserGrowth"></canvas></div>
        </div>
        <div class="panel">
          <div class="panel-head"><h2 class="panel-title">Student vs Teacher Distribution</h2></div>
          <div class="chart-box"><canvas id="chRoleDist"></canvas></div>
        </div>
        <div class="panel">
          <div class="panel-head"><h2 class="panel-title">Institute Growth (6 Months)</h2></div>
          <div class="chart-box"><canvas id="chInstGrowth"></canvas></div>
        </div>
        <div class="panel">
          <div class="panel-head"><h2 class="panel-title">Examination Creation Activity</h2></div>
          <div class="chart-box"><canvas id="chExamAct"></canvas></div>
        </div>
        <div class="panel">
          <div class="panel-head"><h2 class="panel-title">Access Code Usage</h2></div>
          <div class="chart-box"><canvas id="chCodeUsage"></canvas></div>
        </div>
        <div class="panel">
          <div class="panel-head"><h2 class="panel-title">Monthly Attempt Activity</h2></div>
          <div class="chart-box"><canvas id="chMonthlyAct"></canvas></div>
        </div>
      </div>

      <div class="panel-grid">
        <div class="panel">
          <div class="panel-head">
            <h2 class="panel-title">Recent Registrations</h2>
            <button type="button" class="btn sm" data-nav-jump="users">View All</button>
          </div>
          ${data.recentRegistrations.length ? `
            <div class="table-wrap">
              <table style="min-width:420px;">
                <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Joined</th></tr></thead>
                <tbody>
                  ${data.recentRegistrations.map(u => `
                    <tr>
                      <td><strong>${esc(u.name)}</strong><div class="small muted">${esc(u.email)}</div></td>
                      <td>${statusBadge(u.role)}</td>
                      <td>${statusBadge(u.status)}</td>
                      <td class="small muted">${fmtShortDate(u.createdAt)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : '<div class="empty-state">No registered users found in Firestore yet.</div>'}
        </div>

        <div class="panel">
          <div class="panel-head">
            <h2 class="panel-title">Recent Administrative Activities</h2>
            <button type="button" class="btn sm" data-nav-jump="audit-logs">View Audit Log</button>
          </div>
          ${data.recentActivities.length ? `
            <div class="table-wrap">
              <table style="min-width:420px;">
                <thead><tr><th>Action</th><th>Actor</th><th>Result</th><th>Time</th></tr></thead>
                <tbody>
                  ${data.recentActivities.map(a => `
                    <tr>
                      <td><strong class="mono small">${esc(a.action)}</strong><div class="small muted">${esc(a.targetType)} ${esc(a.targetId)}</div></td>
                      <td class="small">${esc(a.actorEmail)}</td>
                      <td>${statusBadge(a.result)}</td>
                      <td class="small muted">${fmtDate(a.timestamp)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : '<div class="empty-state">No administrative actions recorded yet.</div>'}
        </div>
      </div>
    `;

    $('sectionContent').querySelectorAll('[data-nav-jump]').forEach(btn => {
      btn.onclick = () => switchSection(btn.getAttribute('data-nav-jump'));
    });

    createChart('chUserGrowth', {
      type: 'line',
      data: { labels: c.labels, datasets: [{ label: 'New Users', data: c.userGrowth, borderColor: '#3b82f6', backgroundColor: 'rgba(59,130,246,0.16)', fill: true, tension: 0.35 }] },
      options: CHART_BASE_OPTS
    });

    createChart('chRoleDist', {
      type: 'doughnut',
      data: {
        labels: ['Students', 'Teachers'],
        datasets: [{ data: [c.roleDistribution.students, c.roleDistribution.teachers], backgroundColor: ['#06b6d4', '#8b5cf6'], borderWidth: 0 }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: '#8ea3c7' } } } }
    });

    createChart('chInstGrowth', {
      type: 'bar',
      data: { labels: c.labels, datasets: [{ label: 'Institutes', data: c.instituteGrowth, backgroundColor: '#06b6d4', borderRadius: 6 }] },
      options: CHART_BASE_OPTS
    });

    createChart('chExamAct', {
      type: 'bar',
      data: { labels: c.labels, datasets: [{ label: 'Exams Created', data: c.examinationActivity, backgroundColor: '#8b5cf6', borderRadius: 6 }] },
      options: CHART_BASE_OPTS
    });

    createChart('chCodeUsage', {
      type: 'doughnut',
      data: {
        labels: ['Active', 'Used', 'Expired', 'Revoked'],
        datasets: [{
          data: [c.accessCodeUsage.active, c.accessCodeUsage.used, c.accessCodeUsage.expired, c.accessCodeUsage.revoked],
          backgroundColor: ['#22c55e', '#3b82f6', '#f59e0b', '#ef4444'],
          borderWidth: 0
        }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: '#8ea3c7' } } } }
    });

    createChart('chMonthlyAct', {
      type: 'line',
      data: { labels: c.labels, datasets: [{ label: 'Test Attempts', data: c.monthlyAttempts, borderColor: '#22c55e', backgroundColor: 'rgba(34,197,94,0.14)', fill: true, tension: 0.35 }] },
      options: CHART_BASE_OPTS
    });

    updateNotifications(data.recentRegistrations, data.recentActivities);
  } catch (err) {
    renderError(err, renderOverview);
  }
}

function updateNotifications(regs, acts) {
  const list = $('notifList');
  if (!list) return;
  const items = [];
  (regs || []).slice(0, 3).forEach(u => items.push(`<div style="padding:8px 0;border-bottom:1px solid var(--border);">👤 <strong>${esc(u.name)}</strong> joined as ${esc(u.role)}<div class="muted">${fmtShortDate(u.createdAt)}</div></div>`));
  (acts || []).slice(0, 3).forEach(a => items.push(`<div style="padding:8px 0;border-bottom:1px solid var(--border);">📜 <span class="mono">${esc(a.action)}</span> (${esc(a.result)})<div class="muted">${fmtDate(a.timestamp)}</div></div>`));
  list.innerHTML = items.length ? items.join('') : '<div class="muted">No recent notifications.</div>';
  if (items.length) $('notifDot').classList.remove('hidden');
}

// ==================== 2. USER MANAGEMENT ====================
async function renderUsers() {
  destroyCharts();
  renderSkeleton();
  try {
    const q = state.usersQuery;
    const params = new URLSearchParams();
    if (q.search) params.set('search', q.search);
    if (q.role) params.set('role', q.role);
    if (q.status) params.set('status', q.status);
    params.set('page', String(q.page || 1));
    params.set('pageSize', '15');

    const [data, instRes] = await Promise.all([
      apiFetch(`/api/admin?resource=users&${params.toString()}`),
      state.institutesCache.length ? Promise.resolve({ items: state.institutesCache }) : apiFetch('/api/admin?resource=institutes')
    ]);
    state.institutesCache = instRes.items || [];

    const p = data.pagination;
    $('sectionContent').innerHTML = `
      <div class="panel">
        <div class="toolbar">
          <input type="search" class="input" id="userSearch" placeholder="Search by name, email, UID, institute…" value="${esc(q.search)}">
          <select class="select" id="userRoleFilter">
            <option value="">All Roles</option>
            <option value="student" ${q.role === 'student' ? 'selected' : ''}>Students</option>
            <option value="teacher" ${q.role === 'teacher' ? 'selected' : ''}>Teachers</option>
          </select>
          <select class="select" id="userStatusFilter">
            <option value="">All Status</option>
            <option value="active" ${q.status === 'active' ? 'selected' : ''}>Active</option>
            <option value="inactive" ${q.status === 'inactive' ? 'selected' : ''}>Inactive</option>
          </select>
          <button type="button" class="btn primary" id="btnUserFilterApply">Filter</button>
        </div>

        ${data.items.length ? `
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>User</th><th>Role</th><th>Institute</th><th>Status</th><th>Registered</th><th>Actions</th></tr>
              </thead>
              <tbody>
                ${data.items.map(u => `
                  <tr>
                    <td>
                      <strong>${esc(u.name)}</strong>
                      <div class="small muted">${esc(u.email)}</div>
                      <div class="small muted mono" style="font-size:11px;">${esc(u.uid)}</div>
                    </td>
                    <td>${statusBadge(u.role)}</td>
                    <td class="small">${esc(u.instituteName || 'Independent')}</td>
                    <td>${statusBadge(u.status)}</td>
                    <td class="small muted">${fmtShortDate(u.createdAt)}</td>
                    <td>
                      <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="btn sm" data-user-view="${esc(u.uid)}">Details</button>
                        <button type="button" class="btn sm ${u.status === 'active' ? 'danger' : 'success'}" data-user-toggle="${esc(u.uid)}" data-next-status="${u.status === 'active' ? 'inactive' : 'active'}">
                          ${u.status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <div class="pagination">
            <span class="small muted">Showing page ${p.page} of ${p.totalPages} (${p.total} users)</span>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn sm" id="btnUserPrev" ${p.page <= 1 ? 'disabled' : ''}>← Prev</button>
              <button type="button" class="btn sm" id="btnUserNext" ${p.page >= p.totalPages ? 'disabled' : ''}>Next →</button>
            </div>
          </div>
        ` : '<div class="empty-state">No users match the current search or filter criteria.</div>'}
      </div>
    `;

    const applyFilter = () => {
      state.usersQuery.search = $('userSearch').value.trim();
      state.usersQuery.role = $('userRoleFilter').value;
      state.usersQuery.status = $('userStatusFilter').value;
      state.usersQuery.page = 1;
      renderUsers();
    };
    $('btnUserFilterApply').onclick = applyFilter;
    $('userSearch').onkeydown = (e) => { if (e.key === 'Enter') applyFilter(); };
    if ($('btnUserPrev')) $('btnUserPrev').onclick = () => { state.usersQuery.page = Math.max(1, p.page - 1); renderUsers(); };
    if ($('btnUserNext')) $('btnUserNext').onclick = () => { state.usersQuery.page = Math.min(p.totalPages, p.page + 1); renderUsers(); };

    $('sectionContent').querySelectorAll('[data-user-toggle]').forEach(btn => {
      btn.onclick = async () => {
        const uid = btn.getAttribute('data-user-toggle');
        const nextStatus = btn.getAttribute('data-next-status');
        btn.disabled = true;
        try {
          await apiFetch('/api/admin?resource=users', { method: 'PATCH', body: { uid, status: nextStatus } });
          showToast(`User account ${nextStatus === 'active' ? 'activated' : 'deactivated'}.`);
          renderUsers();
        } catch (err) {
          showToast(err.message);
          btn.disabled = false;
        }
      };
    });

    $('sectionContent').querySelectorAll('[data-user-view]').forEach(btn => {
      btn.onclick = () => openUserDetailModal(btn.getAttribute('data-user-view'));
    });
  } catch (err) {
    renderError(err, renderUsers);
  }
}

async function openUserDetailModal(uid) {
  openModal('User Details', '<div class="skeleton" style="height:120px;"></div>');
  try {
    const data = await apiFetch(`/api/admin?resource=users&uid=${encodeURIComponent(uid)}`);
    const u = data.user;
    const instOpts = state.institutesCache.map(i => `<option value="${esc(i.id)}" ${u.instituteId === i.id ? 'selected' : ''}>${esc(i.name)} (${esc(i.code)})</option>`).join('');

    $('modalBody').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
        <div>
          <strong style="font-size:16px;">${esc(u.name)}</strong>
          <div class="small muted">${esc(u.email)}</div>
          <div class="small muted mono">UID: ${esc(u.uid)}</div>
        </div>
        <div style="display:flex;gap:6px;">${statusBadge(u.role)} ${statusBadge(u.status)}</div>
      </div>

      <div class="form-grid" style="margin-bottom:14px;">
        <div class="panel" style="margin:0;padding:12px;"><div class="small muted">Registered</div><strong>${fmtDate(u.createdAt)}</strong></div>
        <div class="panel" style="margin:0;padding:12px;"><div class="small muted">Last Login</div><strong>${fmtDate(u.lastLogin)}</strong></div>
      </div>

      <div class="form-field">
        <label>Institute Association</label>
        <div style="display:flex;gap:8px;">
          <select class="select" id="modalUserInst" style="flex:1;">
            <option value="">Independent / Unassigned</option>
            ${instOpts}
          </select>
          <button type="button" class="btn primary sm" id="btnSaveUserInst">Save</button>
        </div>
      </div>

      <h4 style="margin:16px 0 8px;font-size:13px;text-transform:uppercase;color:var(--muted);">Access Code History (${data.codeHistory.length})</h4>
      ${data.codeHistory.length ? data.codeHistory.map(c => `
        <div class="toggle-row">
          <div><strong class="mono">${esc(c.code)}</strong> <span class="small muted">(${esc(c.role)})</span></div>
          ${statusBadge(c.status)}
        </div>
      `).join('') : '<p class="small muted">No linked access codes recorded.</p>'}

      <h4 style="margin:16px 0 8px;font-size:13px;text-transform:uppercase;color:var(--muted);">Examination History (${data.examHistory.length})</h4>
      ${data.examHistory.length ? data.examHistory.slice(0, 10).map(e => `
        <div class="toggle-row">
          <div><strong>${esc(e.testName)}</strong><div class="small muted">${fmtDate(e.timestamp)}</div></div>
          <div style="text-align:right;"><strong>${e.score} marks</strong><div class="small muted">${e.pct}% accuracy</div></div>
        </div>
      `).join('') : '<p class="small muted">No examination attempts recorded for this user.</p>'}
    `;

    $('btnSaveUserInst').onclick = async () => {
      const instituteId = $('modalUserInst').value;
      try {
        await apiFetch('/api/admin?resource=users', { method: 'PATCH', body: { uid, instituteId } });
        showToast('Institute association updated.');
        closeModal();
        renderUsers();
      } catch (err) {
        showToast(err.message);
      }
    };
  } catch (err) {
    $('modalBody').innerHTML = `<div class="error-banner">${esc(err.message)}</div>`;
  }
}

// ==================== 3. INSTITUTE MANAGEMENT ====================
async function renderInstitutes() {
  destroyCharts();
  renderSkeleton();
  try {
    const data = await apiFetch('/api/admin?resource=institutes');
    state.institutesCache = data.items || [];

    $('sectionContent').innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <h2 class="panel-title">Registered Institutes (${state.institutesCache.length})</h2>
          <button type="button" class="btn primary" id="btnCreateInstitute">+ Create Institute</button>
        </div>

        ${state.institutesCache.length ? `
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Institute</th><th>Owner &amp; Contact</th><th>Counts</th><th>Courses</th><th>Validity</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                ${state.institutesCache.map(i => `
                  <tr>
                    <td>
                      <div style="display:flex;align-items:center;gap:10px;">
                        ${i.logoUrl ? `<img src="${esc(i.logoUrl)}" alt="" style="width:32px;height:32px;border-radius:8px;object-fit:cover;border:1px solid var(--border);">` : `<div style="width:32px;height:32px;border-radius:8px;background:${esc(i.branding?.accentColor || '#3b82f6')};display:grid;place-items:center;font-weight:800;font-size:12px;">${esc((i.code || 'IN').slice(0, 2))}</div>`}
                        <div>
                          <strong>${esc(i.name)}</strong>
                          <div class="small muted mono">${esc(i.code)}</div>
                        </div>
                      </div>
                    </td>
                    <td class="small">
                      <div>${esc(i.ownerName || '—')}</div>
                      <div class="muted">${esc(i.contactEmail || i.ownerEmail || '')}</div>
                      <div class="muted">${esc(i.contactPhone || '')}</div>
                    </td>
                    <td class="small">
                      <div>🎓 ${i.studentCount} Students</div>
                      <div>👨‍🏫 ${i.teacherCount} Teachers</div>
                    </td>
                    <td class="small muted">${i.courses.length ? esc(i.courses.join(', ')) : 'All Courses'}</td>
                    <td class="small muted">${i.validUntil ? fmtShortDate(i.validUntil) : 'Unlimited'}</td>
                    <td>${statusBadge(i.status)}</td>
                    <td>
                      <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="btn sm" data-inst-edit="${esc(i.id)}">Edit</button>
                        <button type="button" class="btn sm ${i.status === 'active' ? 'danger' : 'success'}" data-inst-toggle="${esc(i.id)}" data-next="${i.status === 'active' ? 'inactive' : 'active'}">
                          ${i.status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : '<div class="empty-state">No institutes created yet. Click "+ Create Institute" to onboard your first coaching center or school.</div>'}
      </div>
    `;

    $('btnCreateInstitute').onclick = () => openInstituteModal(null);

    $('sectionContent').querySelectorAll('[data-inst-edit]').forEach(btn => {
      btn.onclick = () => {
        const inst = state.institutesCache.find(x => x.id === btn.getAttribute('data-inst-edit'));
        if (inst) openInstituteModal(inst);
      };
    });

    $('sectionContent').querySelectorAll('[data-inst-toggle]').forEach(btn => {
      btn.onclick = async () => {
        const id = btn.getAttribute('data-inst-toggle');
        const status = btn.getAttribute('data-next');
        btn.disabled = true;
        try {
          await apiFetch('/api/admin?resource=institutes', { method: 'PATCH', body: { id, status } });
          showToast(`Institute ${status === 'active' ? 'activated' : 'deactivated'}.`);
          renderInstitutes();
        } catch (err) {
          showToast(err.message);
          btn.disabled = false;
        }
      };
    });
  } catch (err) {
    renderError(err, renderInstitutes);
  }
}

function openInstituteModal(inst) {
  const isEdit = Boolean(inst);
  openModal(isEdit ? `Edit ${inst.name}` : 'Create New Institute', `
    <form id="instForm">
      <div class="form-grid">
        <div class="form-field">
          <label>Institute Name *</label>
          <input class="input" id="fInstName" required value="${esc(inst?.name || '')}" placeholder="e.g. Ambition Academy">
        </div>
        <div class="form-field">
          <label>Institute Code *</label>
          <input class="input mono" id="fInstCode" required ${isEdit ? 'disabled' : ''} value="${esc(inst?.code || '')}" placeholder="e.g. AMB-VNS">
        </div>
        <div class="form-field">
          <label>Owner Name</label>
          <input class="input" id="fInstOwner" value="${esc(inst?.ownerName || '')}" placeholder="Full name">
        </div>
        <div class="form-field">
          <label>Owner Email</label>
          <input class="input" type="email" id="fInstOwnerEmail" value="${esc(inst?.ownerEmail || '')}" placeholder="owner@institute.com">
        </div>
        <div class="form-field">
          <label>Contact Phone</label>
          <input class="input" id="fInstPhone" value="${esc(inst?.contactPhone || '')}" placeholder="+91 ...">
        </div>
        <div class="form-field">
          <label>Contact Email</label>
          <input class="input" type="email" id="fInstContactEmail" value="${esc(inst?.contactEmail || '')}" placeholder="support@institute.com">
        </div>
        <div class="form-field full">
          <label>Purchased Courses / Sections (comma-separated)</label>
          <input class="input" id="fInstCourses" value="${esc((inst?.courses || []).join(', '))}" placeholder="CUET UG, Physics, Chemistry, Biology, Mathematics">
        </div>
        <div class="form-field">
          <label>Valid Until</label>
          <input class="input" type="date" id="fInstValid" value="${inst?.validUntil ? esc(inst.validUntil.slice(0, 10)) : ''}">
        </div>
        <div class="form-field">
          <label>Brand Accent Color</label>
          <input class="input" type="color" id="fInstColor" value="${esc(inst?.branding?.accentColor || '#3b82f6')}" style="padding:4px;height:42px;">
        </div>
        <div class="form-field full">
          <label>Logo URL (optional)</label>
          <input class="input" type="url" id="fInstLogo" value="${esc(inst?.logoUrl || '')}" placeholder="https://...">
        </div>
        <div class="form-field full">
          <label>Institute Tagline</label>
          <input class="input" id="fInstTagline" value="${esc(inst?.branding?.tagline || '')}" placeholder="Empowering CUET & NEET toppers">
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:12px;">
        <button type="button" class="btn" id="btnInstCancel">Cancel</button>
        <button type="submit" class="btn primary" id="btnInstSubmit">${isEdit ? 'Save Changes' : 'Create Institute'}</button>
      </div>
    </form>
  `);

  $('btnInstCancel').onclick = closeModal;
  $('instForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('btnInstSubmit');
    btn.disabled = true;
    const payload = {
      name: $('fInstName').value.trim(),
      code: $('fInstCode').value.trim().toUpperCase(),
      ownerName: $('fInstOwner').value.trim(),
      ownerEmail: $('fInstOwnerEmail').value.trim(),
      contactPhone: $('fInstPhone').value.trim(),
      contactEmail: $('fInstContactEmail').value.trim(),
      courses: $('fInstCourses').value.trim(),
      validUntil: $('fInstValid').value || null,
      logoUrl: $('fInstLogo').value.trim(),
      accentColor: $('fInstColor').value,
      tagline: $('fInstTagline').value.trim()
    };
    if (isEdit) payload.id = inst.id;

    try {
      await apiFetch('/api/admin?resource=institutes', { method: isEdit ? 'PATCH' : 'POST', body: payload });
      showToast(isEdit ? 'Institute updated.' : 'Institute created.');
      closeModal();
      renderInstitutes();
    } catch (err) {
      showToast(err.message);
      btn.disabled = false;
    }
  };
}

// ==================== 4. ACCESS CODES ====================
async function renderAccessCodes() {
  destroyCharts();
  renderSkeleton();
  try {
    const q = state.codesQuery;
    const params = new URLSearchParams();
    if (q.search) params.set('search', q.search);
    if (q.role) params.set('role', q.role);
    if (q.status) params.set('status', q.status);

    const [data, instRes] = await Promise.all([
      apiFetch(`/api/admin?resource=access-codes&${params.toString()}`),
      state.institutesCache.length ? Promise.resolve({ items: state.institutesCache }) : apiFetch('/api/admin?resource=institutes')
    ]);
    state.institutesCache = instRes.items || [];
    const codes = data.items || [];

    $('sectionContent').innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2 class="panel-title">Access Code Management (${codes.length})</h2>
            <div class="small muted">Only STUDENT (ATS) and TEACHER (ATT) codes are supported. Super Admin codes cannot be generated.</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn" id="btnExportCodes">⬇ Export CSV</button>
            <button type="button" class="btn primary" id="btnGenCodes">+ Generate Codes</button>
          </div>
        </div>

        <div class="toolbar">
          <input type="search" class="input" id="codeSearch" placeholder="Search code, institute, course, email…" value="${esc(q.search)}">
          <select class="select" id="codeRoleFilter">
            <option value="">All Roles</option>
            <option value="student" ${q.role === 'student' ? 'selected' : ''}>Student (ATS)</option>
            <option value="teacher" ${q.role === 'teacher' ? 'selected' : ''}>Teacher (ATT)</option>
          </select>
          <select class="select" id="codeStatusFilter">
            <option value="">All Status</option>
            <option value="active" ${q.status === 'active' ? 'selected' : ''}>Active</option>
            <option value="used" ${q.status === 'used' ? 'selected' : ''}>Used</option>
            <option value="expired" ${q.status === 'expired' ? 'selected' : ''}>Expired</option>
            <option value="revoked" ${q.status === 'revoked' ? 'selected' : ''}>Revoked</option>
          </select>
          <button type="button" class="btn primary" id="btnCodeFilterApply">Filter</button>
        </div>

        ${codes.length ? `
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Code</th><th>Role</th><th>Institute / Course</th><th>Usage</th><th>Expiry</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                ${codes.map(c => `
                  <tr>
                    <td>
                      <strong class="mono">${esc(c.code)}</strong>
                      ${c.usedByEmail ? `<div class="small muted">Last: ${esc(c.usedByEmail)}</div>` : ''}
                    </td>
                    <td>${statusBadge(c.role)}</td>
                    <td class="small">
                      <div>${esc(c.instituteName || 'Global / Any')}</div>
                      ${c.course ? `<div class="muted">${esc(c.course)}</div>` : ''}
                    </td>
                    <td class="mono small">${c.usedCount} / ${c.maxUses}</td>
                    <td class="small muted">${c.expiresAt ? fmtShortDate(c.expiresAt) : 'No Expiry'}</td>
                    <td>${statusBadge(c.status)}</td>
                    <td>
                      <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="btn sm" data-copy-code="${esc(c.code)}">Copy</button>
                        <button type="button" class="btn sm" data-code-hist="${esc(c.code)}">History</button>
                        ${c.status === 'active' ? `<button type="button" class="btn sm danger" data-revoke-code="${esc(c.code)}">Revoke</button>` : ''}
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : '<div class="empty-state">No access codes match the current filters.</div>'}
      </div>
    `;

    const applyFilter = () => {
      state.codesQuery.search = $('codeSearch').value.trim();
      state.codesQuery.role = $('codeRoleFilter').value;
      state.codesQuery.status = $('codeStatusFilter').value;
      renderAccessCodes();
    };
    $('btnCodeFilterApply').onclick = applyFilter;
    $('codeSearch').onkeydown = (e) => { if (e.key === 'Enter') applyFilter(); };
    $('btnGenCodes').onclick = () => openGenerateCodesModal();

    $('btnExportCodes').onclick = () => {
      if (!codes.length) return showToast('No codes to export.');
      const header = ['Code', 'Role', 'Status', 'Institute', 'Course', 'UsedCount', 'MaxUses', 'ExpiresAt', 'UsedByEmail'];
      const rows = codes.map(c => [c.code, c.role, c.status, c.instituteName || '', c.course || '', c.usedCount, c.maxUses, c.expiresAt || '', c.usedByEmail || '']
        .map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
      const blob = new Blob([[header.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `asviro-access-codes-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Access codes exported as CSV.');
    };

    $('sectionContent').querySelectorAll('[data-copy-code]').forEach(btn => {
      btn.onclick = async () => {
        const code = btn.getAttribute('data-copy-code');
        try { await navigator.clipboard.writeText(code); showToast(`Copied ${code}`); } catch (_) { showToast(code); }
      };
    });

    $('sectionContent').querySelectorAll('[data-code-hist]').forEach(btn => {
      btn.onclick = () => {
        const codeObj = codes.find(x => x.code === btn.getAttribute('data-code-hist'));
        if (!codeObj) return;
        const list = codeObj.redemptions || [];
        openModal(`Redemption History: ${codeObj.code}`, list.length ? list.map(r => `
          <div class="toggle-row">
            <div><strong>${esc(r.name || 'User')}</strong><div class="small muted">${esc(r.email || '')}</div></div>
            <span class="small muted">${fmtDate(r.redeemedAt)}</span>
          </div>
        `).join('') : '<div class="empty-state">This code has not been redeemed yet.</div>');
      };
    });

    $('sectionContent').querySelectorAll('[data-revoke-code]').forEach(btn => {
      btn.onclick = async () => {
        const code = btn.getAttribute('data-revoke-code');
        btn.disabled = true;
        try {
          await apiFetch('/api/admin?resource=access-codes', { method: 'PATCH', body: { code, action: 'revoke' } });
          showToast(`Revoked ${code}`);
          renderAccessCodes();
        } catch (err) {
          showToast(err.message);
          btn.disabled = false;
        }
      };
    });
  } catch (err) {
    renderError(err, renderAccessCodes);
  }
}

function openGenerateCodesModal() {
  const instOpts = state.institutesCache.map(i => `<option value="${esc(i.id)}">${esc(i.name)} (${esc(i.code)})</option>`).join('');
  openModal('Generate Access Codes', `
    <form id="genCodeForm">
      <div class="form-grid">
        <div class="form-field">
          <label>Role *</label>
          <select class="select" id="gcRole" required>
            <option value="student">Student (ATS-XXXX-XXXX)</option>
            <option value="teacher">Teacher (ATT-XXXX-XXXX)</option>
          </select>
        </div>
        <div class="form-field">
          <label>Quantity (1 to 50) *</label>
          <input class="input" type="number" id="gcQty" min="1" max="50" value="1" required>
        </div>
        <div class="form-field">
          <label>Institute (optional)</label>
          <select class="select" id="gcInst">
            <option value="">Global / Independent</option>
            ${instOpts}
          </select>
        </div>
        <div class="form-field">
          <label>Max Uses per Code</label>
          <input class="input" type="number" id="gcMaxUses" min="1" max="500" value="1" required>
        </div>
        <div class="form-field">
          <label>Expiry Date (optional)</label>
          <input class="input" type="date" id="gcExpiry">
        </div>
        <div class="form-field">
          <label>Course / Section (optional)</label>
          <input class="input" id="gcCourse" placeholder="e.g. CUET UG 2026 PCB">
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:12px;">
        <button type="button" class="btn" id="btnGcCancel">Cancel</button>
        <button type="submit" class="btn primary" id="btnGcSubmit">Generate Securely</button>
      </div>
    </form>
  `);

  $('btnGcCancel').onclick = closeModal;
  $('genCodeForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('btnGcSubmit');
    btn.disabled = true;
    btn.textContent = 'Generating…';
    try {
      const res = await apiFetch('/api/admin?resource=access-codes', {
        method: 'POST',
        body: {
          role: $('gcRole').value,
          quantity: parseInt($('gcQty').value, 10) || 1,
          instituteId: $('gcInst').value || null,
          maxUses: parseInt($('gcMaxUses').value, 10) || 1,
          expiresAt: $('gcExpiry').value ? new Date($('gcExpiry').value + 'T23:59:59Z').toISOString() : null,
          course: $('gcCourse').value.trim() || null
        }
      });
      const generated = res.generated || [];
      const textList = generated.map(g => g.code).join('\n');
      $('modalBody').innerHTML = `
        <p class="small" style="color:var(--green);font-weight:700;">✔ Generated ${generated.length} secure access code(s):</p>
        <textarea class="textarea mono" readonly rows="${Math.min(10, generated.length + 1)}" style="width:100%;">${esc(textList)}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
          <button type="button" class="btn" id="btnCopyAllGen">Copy All</button>
          <button type="button" class="btn primary" id="btnDoneGen">Done</button>
        </div>
      `;
      $('btnCopyAllGen').onclick = async () => {
        try { await navigator.clipboard.writeText(textList); showToast('Copied all generated codes.'); } catch (_) {}
      };
      $('btnDoneGen').onclick = () => { closeModal(); renderAccessCodes(); };
    } catch (err) {
      showToast(err.message);
      btn.disabled = false;
      btn.textContent = 'Generate Securely';
    }
  };
}

// ==================== 5. EXAMINATION MANAGEMENT ====================
async function renderExams() {
  destroyCharts();
  renderSkeleton();
  try {
    const q = state.examsQuery;
    const params = new URLSearchParams();
    if (q.search) params.set('search', q.search);
    if (q.status) params.set('status', q.status);
    if (q.instituteId) params.set('instituteId', q.instituteId);

    const [data, instRes] = await Promise.all([
      apiFetch(`/api/admin?resource=exams&${params.toString()}`),
      state.institutesCache.length ? Promise.resolve({ items: state.institutesCache }) : apiFetch('/api/admin?resource=institutes')
    ]);
    state.institutesCache = instRes.items || [];
    const exams = data.items || [];
    const instOpts = state.institutesCache.map(i => `<option value="${esc(i.id)}" ${q.instituteId === i.id ? 'selected' : ''}>${esc(i.name)}</option>`).join('');

    $('sectionContent').innerHTML = `
      <div class="panel">
        <div class="toolbar">
          <input type="search" class="input" id="examSearch" placeholder="Search exam title, subject, teacher…" value="${esc(q.search)}">
          <select class="select" id="examInstFilter">
            <option value="">All Institutes</option>
            ${instOpts}
          </select>
          <select class="select" id="examStatusFilter">
            <option value="">All Status</option>
            <option value="published" ${q.status === 'published' ? 'selected' : ''}>Published</option>
            <option value="draft" ${q.status === 'draft' ? 'selected' : ''}>Draft</option>
          </select>
          <button type="button" class="btn primary" id="btnExamFilterApply">Filter</button>
        </div>

        ${exams.length ? `
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Examination</th><th>Subject</th><th>Teacher</th><th>Questions</th><th>Attempts / Avg</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                ${exams.map(e => `
                  <tr>
                    <td><strong>${esc(e.name)}</strong><div class="small muted">${fmtShortDate(e.timestamp)}</div></td>
                    <td><span class="badge blue">${esc(e.subject)}</span></td>
                    <td class="small">${esc(e.teacherName)}</td>
                    <td class="mono small">${e.questionCount} Qs · ${e.timeLimit}m</td>
                    <td class="small">${e.attempts} attempts ${e.avgPct !== null ? `· <strong>${e.avgPct}%</strong>` : ''}</td>
                    <td>${statusBadge(e.status)}</td>
                    <td>
                      <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="btn sm" data-exam-view="${esc(e.id)}">Inspect</button>
                        <button type="button" class="btn sm" data-exam-toggle="${esc(e.id)}" data-next="${e.status === 'published' ? 'draft' : 'published'}">
                          ${e.status === 'published' ? 'Move to Draft' : 'Publish'}
                        </button>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : '<div class="empty-state">No examinations found matching your filters.</div>'}
      </div>
    `;

    const applyFilter = () => {
      state.examsQuery.search = $('examSearch').value.trim();
      state.examsQuery.instituteId = $('examInstFilter').value;
      state.examsQuery.status = $('examStatusFilter').value;
      renderExams();
    };
    $('btnExamFilterApply').onclick = applyFilter;
    $('examSearch').onkeydown = (e) => { if (e.key === 'Enter') applyFilter(); };

    $('sectionContent').querySelectorAll('[data-exam-toggle]').forEach(btn => {
      btn.onclick = async () => {
        const id = btn.getAttribute('data-exam-toggle');
        const status = btn.getAttribute('data-next');
        btn.disabled = true;
        try {
          await apiFetch('/api/admin?resource=exams', { method: 'PATCH', body: { id, status } });
          showToast(`Examination marked as ${status}.`);
          renderExams();
        } catch (err) {
          showToast(err.message);
          btn.disabled = false;
        }
      };
    });

    $('sectionContent').querySelectorAll('[data-exam-view]').forEach(btn => {
      btn.onclick = () => openExamDetailModal(btn.getAttribute('data-exam-view'));
    });
  } catch (err) {
    renderError(err, renderExams);
  }
}

async function openExamDetailModal(examId) {
  openModal('Examination Details', '<div class="skeleton" style="height:120px;"></div>');
  try {
    const data = await apiFetch(`/api/admin?resource=exams&id=${encodeURIComponent(examId)}`);
    const ex = data.exam;
    $('modalBody').innerHTML = `
      <div style="margin-bottom:12px;">
        <strong style="font-size:16px;">${esc(ex.name)}</strong>
        <div class="small muted">${esc(ex.subject)} · By ${esc(ex.teacherName)} · ${ex.questionCount} Questions · ${ex.timeLimit} min</div>
      </div>
      <h4 style="margin:14px 0 8px;font-size:13px;text-transform:uppercase;color:var(--muted);">Attempts (${data.attempts.length})</h4>
      ${data.attempts.length ? data.attempts.slice(0, 10).map(a => `
        <div class="toggle-row">
          <div><strong>${esc(a.studentName)}</strong><div class="small muted">${fmtDate(a.timestamp)}</div></div>
          <div style="text-align:right;"><strong>${a.score} marks</strong><div class="small muted">${a.pct}% (${a.correct}✓ / ${a.wrong}✕)</div></div>
        </div>
      `).join('') : '<p class="small muted">No student attempts yet.</p>'}
      <h4 style="margin:16px 0 8px;font-size:13px;text-transform:uppercase;color:var(--muted);">Question Preview (first ${Math.min(5, ex.questions.length)})</h4>
      ${ex.questions.slice(0, 5).map((q, idx) => `
        <div style="padding:10px;border:1px solid var(--border);border-radius:10px;margin-bottom:8px;font-size:13px;">
          <strong>Q${idx + 1}.</strong> ${esc(q.q || q.question || '')}
        </div>
      `).join('')}
    `;
  } catch (err) {
    $('modalBody').innerHTML = `<div class="error-banner">${esc(err.message)}</div>`;
  }
}

// ==================== 6. RESULTS & ANALYTICS ====================
async function renderAnalytics() {
  destroyCharts();
  renderSkeleton();
  try {
    const data = await apiFetch('/api/admin?resource=analytics');
    const s = data.summary;
    const engagementPct = s.totalRegisteredStudents > 0 ? Math.round((s.engagedStudents / s.totalRegisteredStudents) * 100) : 0;

    $('sectionContent').innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">Total Attempts</div><div class="kpi-val">${s.totalAttempts}</div></div>
        <div class="kpi-card"><div class="kpi-label">Completed Exams</div><div class="kpi-val">${s.completedExams}</div></div>
        <div class="kpi-card"><div class="kpi-label">Average Performance</div><div class="kpi-val" style="color:var(--cyan);">${s.averagePerformance}%</div></div>
        <div class="kpi-card"><div class="kpi-label">Student Engagement</div><div class="kpi-val" style="color:var(--green);">${engagementPct}%</div><div class="kpi-sub">${s.engagedStudents} / ${s.totalRegisteredStudents} students</div></div>
      </div>

      <div class="panel-grid">
        <div class="panel">
          <div class="panel-head"><h2 class="panel-title">Subject-Wise Performance</h2></div>
          ${data.subjectAnalytics.length ? '<div class="chart-box"><canvas id="chSubjAnalytics"></canvas></div>' : '<div class="empty-state">No subject analytics available yet.</div>'}
        </div>
        <div class="panel">
          <div class="panel-head"><h2 class="panel-title">Institute-Wise Participation</h2></div>
          ${data.instituteParticipation.length ? `
            <div class="table-wrap">
              <table style="min-width:360px;">
                <thead><tr><th>Institute</th><th>Students</th><th>Attempts</th><th>Avg %</th></tr></thead>
                <tbody>
                  ${data.instituteParticipation.map(i => `
                    <tr>
                      <td><strong>${esc(i.instituteName)}</strong></td>
                      <td>${i.uniqueStudents}</td>
                      <td>${i.attempts}</td>
                      <td><strong>${i.avgPct}%</strong></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : '<div class="empty-state">No participation records yet.</div>'}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h2 class="panel-title">Recent Examination Activity</h2></div>
        ${data.recentActivity.length ? `
          <div class="table-wrap">
            <table>
              <thead><tr><th>Student</th><th>Examination</th><th>Subject</th><th>Score</th><th>Accuracy</th><th>Date</th></tr></thead>
              <tbody>
                ${data.recentActivity.map(r => `
                  <tr>
                    <td><strong>${esc(r.studentName)}</strong></td>
                    <td>${esc(r.testName)}</td>
                    <td><span class="badge blue">${esc(r.subject)}</span></td>
                    <td class="mono">${r.score}</td>
                    <td><strong>${r.pct}%</strong></td>
                    <td class="small muted">${fmtDate(r.timestamp)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : '<div class="empty-state">No exam results recorded yet.</div>'}
      </div>
    `;

    if (data.subjectAnalytics.length) {
      createChart('chSubjAnalytics', {
        type: 'bar',
        data: {
          labels: data.subjectAnalytics.map(x => x.subject),
          datasets: [
            { label: 'Avg Score %', data: data.subjectAnalytics.map(x => x.avgPct), backgroundColor: '#06b6d4', borderRadius: 6 },
            { label: 'Attempts', data: data.subjectAnalytics.map(x => x.attempts), backgroundColor: '#8b5cf6', borderRadius: 6 }
          ]
        },
        options: CHART_BASE_OPTS
      });
    }
  } catch (err) {
    renderError(err, renderAnalytics);
  }
}

// ==================== 7. SYSTEM HEALTH ====================
async function renderHealth() {
  destroyCharts();
  renderSkeleton();
  try {
    const data = await apiFetch('/api/health');
    const sv = data.services;
    const dep = data.deployment || {};

    $('sectionContent').innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Overall Status</span>${statusBadge(data.status)}</div>
          <div class="kpi-val">${data.responseTimeMs}ms</div>
          <div class="kpi-sub">Checked ${fmtDate(data.timestamp)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Firebase Admin</span>${statusBadge(sv.firebaseAdmin.status)}</div>
          <div class="kpi-val">${sv.firebaseAdmin.initialized ? 'Active' : 'Error'}</div>
          <div class="kpi-sub">${esc(sv.firebaseAdmin.error || 'Singleton SDK ready')}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Cloud Firestore</span>${statusBadge(sv.firestore.status)}</div>
          <div class="kpi-val">${sv.firestore.latencyMs != null ? sv.firestore.latencyMs + 'ms' : '—'}</div>
          <div class="kpi-sub">Live database ping</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">Admin Auth</span>${statusBadge(sv.authentication.status)}</div>
          <div class="kpi-val">${sv.authentication.superAdminConfigured ? 'Verified' : 'Missing'}</div>
          <div class="kpi-sub">Server-side email match</div>
        </div>
      </div>

      <div class="panel-grid">
        <div class="panel">
          <div class="panel-head"><h2 class="panel-title">API &amp; Integration Readiness</h2></div>
          <div class="toggle-row"><span>Backend API Router</span>${statusBadge(sv.api.status)}</div>
          <div class="toggle-row"><span>Gemini AI Provider</span>${statusBadge(sv.aiProviders.geminiConfigured ? 'configured' : 'inactive')}</div>
          <div class="toggle-row"><span>Groq AI Failover</span>${statusBadge(sv.aiProviders.groqConfigured ? 'configured' : 'inactive')}</div>
          <div class="toggle-row"><span>Supadata Transcripts</span>${statusBadge(sv.aiProviders.supadataConfigured ? 'configured' : 'inactive')}</div>
        </div>

        <div class="panel">
          <div class="panel-head"><h2 class="panel-title">Deployment Metadata</h2></div>
          <div class="toggle-row"><span>Hosting Platform</span><strong class="mono">${esc(dep.platform || 'vercel')}</strong></div>
          <div class="toggle-row"><span>Environment</span><strong class="mono">${esc(dep.environment || 'production')}</strong></div>
          <div class="toggle-row"><span>Region</span><strong class="mono">${esc(dep.region || 'unknown')}</strong></div>
          <div class="toggle-row"><span>Recent Logged Errors</span><strong>${data.recentErrorsCount != null ? data.recentErrorsCount : 0}</strong></div>
        </div>
      </div>
    `;
  } catch (err) {
    renderError(err, renderHealth);
  }
}

// ==================== 8 & 9. ERROR LOGS & AUDIT LOGS ====================
async function renderLogs(type) {
  destroyCharts();
  renderSkeleton();
  try {
    const data = await apiFetch(`/api/admin?resource=logs&type=${encodeURIComponent(type)}`);
    const search = state.logsSearch.toLowerCase();
    let items = data.items || [];
    if (search) {
      items = items.filter(i => JSON.stringify(i).toLowerCase().includes(search));
    }

    const isError = type === 'errors';
    $('sectionContent').innerHTML = `
      <div class="panel">
        <div class="toolbar">
          <input type="search" class="input" id="logSearchInput" placeholder="Search logs…" value="${esc(state.logsSearch)}">
          <button type="button" class="btn primary" id="btnLogSearch">Search</button>
        </div>

        ${items.length ? `
          <div class="table-wrap">
            <table>
              <thead>
                ${isError
                  ? '<tr><th>Timestamp</th><th>Module</th><th>Category</th><th>HTTP</th><th>Message</th></tr>'
                  : '<tr><th>Timestamp</th><th>Actor</th><th>Action</th><th>Target</th><th>Result</th></tr>'}
              </thead>
              <tbody>
                ${items.map(item => isError ? `
                  <tr>
                    <td class="small muted">${fmtDate(item.timestamp)}</td>
                    <td class="mono small">${esc(item.module)}</td>
                    <td><span class="badge amber">${esc(item.category)}</span></td>
                    <td class="mono">${esc(item.httpStatus)}</td>
                    <td class="small">${esc(item.message)}</td>
                  </tr>
                ` : `
                  <tr>
                    <td class="small muted">${fmtDate(item.timestamp)}</td>
                    <td class="small"><strong>${esc(item.actorEmail)}</strong><div class="muted mono" style="font-size:11px;">${esc(item.actorUid)}</div></td>
                    <td class="mono small"><strong>${esc(item.action)}</strong></td>
                    <td class="small muted">${esc(item.targetType)} ${esc(item.targetId)}</td>
                    <td>${statusBadge(item.result)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : `<div class="empty-state">No ${isError ? 'error' : 'audit'} logs recorded yet.</div>`}
      </div>
    `;

    const doSearch = () => { state.logsSearch = $('logSearchInput').value.trim(); renderLogs(type); };
    $('btnLogSearch').onclick = doSearch;
    $('logSearchInput').onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
  } catch (err) {
    renderError(err, () => renderLogs(type));
  }
}

// ==================== 10. SETTINGS ====================
async function renderSettings() {
  destroyCharts();
  renderSkeleton();
  try {
    const data = await apiFetch('/api/admin?resource=settings');
    const st = data.settings;

    $('sectionContent').innerHTML = `
      <div class="panel" style="max-width:740px;">
        <div class="panel-head">
          <h2 class="panel-title">Platform Settings</h2>
          ${st.updatedAt ? `<span class="small muted">Last updated ${fmtDate(st.updatedAt)}</span>` : ''}
        </div>
        <form id="settingsForm">
          <div class="form-grid">
            <div class="form-field">
              <label>Platform Name</label>
              <input class="input" id="setPlatName" value="${esc(st.platformName)}" required>
            </div>
            <div class="form-field">
              <label>Support Email</label>
              <input class="input" type="email" id="setSupportEmail" value="${esc(st.supportEmail || '')}" placeholder="support@asviro.com">
            </div>
            <div class="form-field">
              <label>Default Correct Marks (+)</label>
              <input class="input" type="number" id="setCorrectMarks" min="1" max="20" value="${esc(st.defaultCorrectMarks)}">
            </div>
            <div class="form-field">
              <label>Default Negative Marks (-)</label>
              <input class="input" type="number" id="setNegMarks" min="0" max="10" value="${esc(st.defaultNegativeMarks)}">
            </div>
            <div class="form-field full">
              <label>Global Announcement Banner (optional)</label>
              <input class="input" id="setBanner" value="${esc(st.announcementBanner || '')}" placeholder="e.g. Scheduled maintenance Sunday 2 AM IST">
            </div>
          </div>

          <div class="toggle-row">
            <div>
              <strong>Allow New Registrations</strong>
              <div class="small muted">Enable or pause new Student/Teacher access-code onboarding.</div>
            </div>
            <input type="checkbox" class="switch" id="setAllowReg" ${st.allowNewRegistrations ? 'checked' : ''}>
          </div>

          <div class="toggle-row">
            <div>
              <strong>Maintenance Mode</strong>
              <div class="small muted">Display maintenance notice for non-admin sessions.</div>
            </div>
            <input type="checkbox" class="switch" id="setMaint" ${st.maintenanceMode ? 'checked' : ''}>
          </div>

          <div style="display:flex;justify-content:flex-end;margin-top:14px;">
            <button type="submit" class="btn primary" id="btnSaveSettings">Save Platform Settings</button>
          </div>
        </form>
      </div>
    `;

    $('settingsForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('btnSaveSettings');
      btn.disabled = true;
      try {
        await apiFetch('/api/admin?resource=settings', {
          method: 'PATCH',
          body: {
            platformName: $('setPlatName').value.trim(),
            supportEmail: $('setSupportEmail').value.trim(),
            defaultCorrectMarks: parseInt($('setCorrectMarks').value, 10) || 5,
            defaultNegativeMarks: parseInt($('setNegMarks').value, 10) || 1,
            announcementBanner: $('setBanner').value.trim(),
            allowNewRegistrations: $('setAllowReg').checked,
            maintenanceMode: $('setMaint').checked
          }
        });
        showToast('Platform settings saved.');
        renderSettings();
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
      }
    };
  } catch (err) {
    renderError(err, renderSettings);
  }
}

// ==================== ROUTING & BOOT ====================
function switchSection(section) {
  state.section = section;
  $('pageTitle').textContent = SECTION_TITLES[section] || 'Overview';
  document.querySelectorAll('#sidebarNav .nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-section') === section);
  });
  closeSidebar();

  switch (section) {
    case 'overview': return renderOverview();
    case 'users': return renderUsers();
    case 'institutes': return renderInstitutes();
    case 'access-codes': return renderAccessCodes();
    case 'exams': return renderExams();
    case 'analytics': return renderAnalytics();
    case 'health': return renderHealth();
    case 'error-logs': return renderLogs('errors');
    case 'audit-logs': return renderLogs('audit');
    case 'settings': return renderSettings();
    default: return renderOverview();
  }
}

// Wire shell events
$('btnMobileMenu').onclick = openSidebar;
$('btnCloseSidebar').onclick = closeSidebar;
$('sidebarBackdrop').onclick = closeSidebar;
$('btnRefreshSection').onclick = () => switchSection(state.section);

$('btnNotifications').onclick = () => $('notifPopover').classList.toggle('hidden');
$('btnCloseNotif').onclick = () => $('notifPopover').classList.add('hidden');

$('globalSearchInput').onkeydown = (e) => {
  if (e.key !== 'Enter') return;
  const term = $('globalSearchInput').value.trim();
  if (!term) return;
  if (/^(ATS|ATT)-/i.test(term)) {
    state.codesQuery.search = term;
    switchSection('access-codes');
  } else {
    state.usersQuery.search = term;
    state.usersQuery.page = 1;
    switchSection('users');
  }
};

document.querySelectorAll('#sidebarNav .nav-item').forEach(btn => {
  btn.onclick = () => switchSection(btn.getAttribute('data-section'));
});

$('btnAdminGoogleLogin').onclick = async () => {
  const errEl = $('gateSignInErr');
  errEl.textContent = '';
  const btn = $('btnAdminGoogleLogin');
  btn.disabled = true;
  try {
    const provider = new GoogleAuthProvider();
    await signInWithPopup(auth, provider);
  } catch (err) {
    errEl.textContent = err && err.code === 'auth/popup-closed-by-user'
      ? 'Sign-in popup was closed. Please try again.'
      : 'Google sign-in failed. Please try again.';
    btn.disabled = false;
  }
};

async function handleSignOut() {
  try { await signOut(auth); } catch (_) {}
  state.fbUser = null;
  state.adminUser = null;
  showGate('signin');
}

$('btnDeniedSignOut').onclick = handleSignOut;
$('btnAdminLogout').onclick = handleSignOut;

// Server-enforced Super Admin session verification
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    state.fbUser = null;
    state.adminUser = null;
    showGate('signin');
    return;
  }

  state.fbUser = user;
  showGate('loading');

  try {
    const token = await user.getIdToken(true);
    const res = await fetch('/api/auth?action=verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ event: 'admin_console_check' })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.isSuperAdmin !== true) {
      showGate('denied', data.message || `The account (${user.email || 'unknown'}) is not authorized as Super Admin.`);
      return;
    }

    state.adminUser = data.user;
    $('adminEmailLabel').textContent = data.user.email || 'Super Admin';
    $('adminAvatar').textContent = (data.user.name || data.user.email || 'SA').slice(0, 2).toUpperCase();
    $('adminGate').classList.add('hidden');
    $('adminShell').classList.remove('hidden');
    switchSection('overview');
  } catch (_) {
    showGate('denied', 'Could not verify Super Admin authorization with the server. Please refresh and try again.');
  }
});
