'use strict';

(function () {
  const uiState = {
    step: 'input', // 'input' | 'loading' | 'ready'
    loadingIdx: 0,
    result: null,
    fromCache: false,
    fallbackMeta: null,
    lastRequest: null,
    editingIdx: -1
  };

  function bridge() {
    return window.__AMBITION_CBT__ || {};
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function extractVideoId(url) {
    const patterns = [
      /(?:youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/,
      /(?:youtube\.com\/watch\?.*v=)([A-Za-z0-9_-]{11})(?:[?&/]|$)/,
      /(?:youtube\.com\/embed\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/,
      /(?:youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/
    ];
    for (const re of patterns) {
      const m = String(url || '').trim().match(re);
      if (m && m[1]) return m[1];
    }
    return null;
  }

  function injectStyles() {
    if (document.getElementById('l2c-v2-styles')) return;
    const style = document.createElement('style');
    style.id = 'l2c-v2-styles';
    style.textContent = `
      .l2c-shell{background:radial-gradient(circle at top right,rgba(14,165,233,.16),transparent 48%),linear-gradient(180deg,#071122 0%,#0b1220 100%);border:1px solid rgba(56,189,248,.24);border-radius:18px;padding:18px;box-shadow:0 16px 40px rgba(2,8,23,.55)}
      .l2c-nav{display:none!important}
      .l2c-card{background:rgba(12,23,43,.86);border:1px solid rgba(56,189,248,.18);border-radius:14px;padding:16px;margin-bottom:14px}
      .l2c-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
      .l2c-pill{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:700;padding:4px 10px;border-radius:999px;background:rgba(56,189,248,.15);color:#7dd3fc;border:1px solid rgba(56,189,248,.28);margin:0 6px 6px 0}
      .l2c-pill.ok{background:rgba(34,197,94,.16);color:#86efac;border-color:rgba(34,197,94,.35)}
      .l2c-pill.warn{background:rgba(245,158,11,.16);color:#fcd34d;border-color:rgba(245,158,11,.35)}
      .l2c-btn{border-radius:12px;padding:11px 15px;font-size:13.5px;font-weight:700;background:#102240;border:1px solid rgba(56,189,248,.28);color:#e0f2fe;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:44px}
      .l2c-btn.primary{background:linear-gradient(135deg,#0284c7,#2563eb);border-color:transparent;color:#fff;box-shadow:0 6px 20px rgba(37,99,235,.32)}
      .l2c-btn.success{background:rgba(22,163,74,.22);border-color:#22c55e;color:#86efac}
      .l2c-btn.danger{background:rgba(220,38,38,.16);border-color:#ef4444;color:#fca5a5}
      .l2c-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
      .l2c-step-item{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;background:rgba(15,28,52,.7);border:1px solid rgba(56,189,248,.14);margin-bottom:8px;font-size:13.5px}
      .l2c-step-item.done{border-color:rgba(34,197,94,.4);color:#86efac}
      .l2c-step-item.active{border-color:#38bdf8;color:#e0f2fe;background:rgba(14,165,233,.14)}
      .l2c-textarea{width:100%;min-height:110px;padding:12px;border-radius:12px;border:1.5px solid rgba(56,189,248,.24);background:#060d1a;color:#e8ecf5;font-size:13.5px;margin-top:8px}
      .l2c-details summary{cursor:pointer;font-size:13px;color:#7dd3fc;font-weight:600;padding:6px 0}
    `;
    document.head.appendChild(style);
  }

  async function runGenerate(reqCfg) {
    uiState.lastRequest = reqCfg;
    uiState.fallbackMeta = null;
    uiState.fromCache = false;
    uiState.editingIdx = -1;
    uiState.step = 'loading';
    uiState.loadingIdx = 0;
    render();

    const vid = extractVideoId(reqCfg.youtubeUrl);
    const cacheKey = vid ? `${vid}_${reqCfg.mode}_${reqCfg.exam}_${reqCfg.count}` : null;

    // 1. Check Firestore Cloud Cache first (instant 1-sec load)
    if (cacheKey && !reqCfg.manualTranscript && !reqCfg.topicFallback && bridge().getLectureCache) {
      try {
        const cached = await bridge().getLectureCache(cacheKey);
        if (cached && Array.isArray(cached.questions) && cached.questions.length) {
          uiState.result = cached;
          uiState.fromCache = true;
          uiState.step = 'ready';
          render();
          return;
        }
      } catch (_) {}
    }

    const tick = setInterval(() => {
      if (uiState.step === 'loading' && uiState.loadingIdx < 3) {
        uiState.loadingIdx += 1;
        render();
      }
    }, 2800);

    try {
      const res = await fetch('/api/lecture2cbt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqCfg)
      });
      const data = await res.json().catch(() => ({}));
      clearInterval(tick);

      if (!res.ok) {
        if (data.error === 'TRANSCRIPT_UNAVAILABLE') {
          uiState.fallbackMeta = data.videoMeta || { title: 'YouTube Lecture' };
          uiState.step = 'input';
          render();
          return;
        }
        throw new Error(data.message || data.error || `Server ${res.status}`);
      }

      uiState.result = data;
      uiState.step = 'ready';
      render();

      // Save to Firestore Cloud Cache in background
      if (cacheKey && data.transcriptSource !== 'topic_fallback' && bridge().setLectureCache) {
        bridge().setLectureCache(cacheKey, data).catch(() => {});
      }
    } catch (err) {
      clearInterval(tick);
      uiState.step = 'input';
      render();
      bridge().dialog && bridge().dialog({ title: 'Generation Failed', message: err.message });
    }
  }

  function renderInput(host) {
    const prev = uiState.lastRequest || {};
    host.innerHTML = `
      <div class="l2c-card">
        <h3 style="margin:0 0 4px;color:#e0f2fe;">⚡ 1-Click YouTube to CBT</h3>
        <p class="muted small" style="margin:0 0 14px;">Sirf YouTube lecture link paste karo — baaki transcript, formulas aur MCQs system khud bana dega.</p>

        <label class="small muted">YouTube Lecture Link</label>
        <input type="text" id="l2cUrl" value="${esc(prev.youtubeUrl || '')}" placeholder="https://youtu.be/... ya youtube.com/watch?v=..." style="border-color:rgba(56,189,248,.45);">

        <div class="l2c-grid">
          <div>
            <label class="small muted">Mode</label>
            <select id="l2cMode">
              <option value="lecture" ${prev.mode !== 'practice' ? 'selected' : ''}>Concept Lecture</option>
              <option value="practice" ${prev.mode === 'practice' ? 'selected' : ''}>PYQ / Practice</option>
            </select>
          </div>
          <div>
            <label class="small muted">Questions</label>
            <select id="l2cCount">
              ${[10, 15, 20, 25, 30].map(n => `<option value="${n}" ${(prev.count || 15) === n ? 'selected' : ''}>${n} MCQs</option>`).join('')}
            </select>
          </div>
        </div>

        <label class="small muted">Target Exam</label>
        <select id="l2cExam">
          ${['CUET UG', 'NEET UG', 'JEE Main', 'CBSE Class 12'].map(e => `<option value="${e}" ${(prev.exam || 'CUET UG') === e ? 'selected' : ''}>${e}</option>`).join('')}
        </select>

        <button type="button" class="l2c-btn primary" id="btnL2CGo" style="width:100%;margin-top:8px;padding:14px;font-size:15px;">⚡ Generate CBT Test</button>

        <details class="l2c-details" style="margin-top:12px;" ${uiState.fallbackMeta ? 'open' : ''}>
          <summary>Have a transcript or subtitle file? (Optional)</summary>
          <input type="file" id="l2cFile" accept=".txt,.srt,.vtt,text/plain" style="margin-top:8px;">
          <textarea id="l2cManual" class="l2c-textarea" placeholder="Optional: Yahan transcript paste kar sakte ho..."></textarea>
        </details>
      </div>

      ${uiState.fallbackMeta ? `
        <div class="l2c-card" style="border-color:rgba(245,158,11,.5);background:rgba(245,158,11,.08);">
          <div style="font-weight:700;color:#fcd34d;margin-bottom:6px;">⚠️ Auto-Captions Unavailable</div>
          <p class="small" style="margin:0 0 12px;color:#e2e8f0;">
            <b>"${esc(uiState.fallbackMeta.title)}"</b> ke public captions YouTube se auto-fetch nahi ho paaye. Aap upar transcript paste kar sakte hain, ya bina wait kiye seedha is chapter ke title par AI practice test bana sakte hain:
          </p>
          <button type="button" class="l2c-btn primary" id="btnL2CTopicFallback" style="width:100%;">✨ Chapter Title Se Test Banao</button>
        </div>
      ` : ''}
    `;

    const fileInput = document.getElementById('l2cFile');
    if (fileInput) {
      fileInput.onchange = async (e) => {
        const f = e.target.files && e.target.files[0];
        if (f) document.getElementById('l2cManual').value = await f.text();
      };
    }

    document.getElementById('btnL2CGo').onclick = () => {
      runGenerate({
        youtubeUrl: document.getElementById('l2cUrl').value.trim(),
        mode: document.getElementById('l2cMode').value,
        count: parseInt(document.getElementById('l2cCount').value, 10) || 15,
        exam: document.getElementById('l2cExam').value,
        manualTranscript: document.getElementById('l2cManual').value.trim(),
        topicFallback: false
      });
    };

    const fbBtn = document.getElementById('btnL2CTopicFallback');
    if (fbBtn) {
      fbBtn.onclick = () => {
        runGenerate({
          ...uiState.lastRequest,
          topicFallback: true
        });
      };
    }
  }

  function renderLoading(host) {
    const steps = [
      'Checking Cloud Cache & YouTube video...',
      'Fetching captions & smart-sampling lecture...',
      'Extracting key formulas & exam concepts...',
      'Generating & shuffling CBT questions...'
    ];
    host.innerHTML = `
      <div class="l2c-card" style="text-align:center;padding:24px 16px;">
        <div class="spinner" style="margin:0 auto 16px;"></div>
        <h3 style="margin:0 0 6px;">Building Your CBT Test…</h3>
        <p class="muted small" style="margin:0 0 18px;">Usually takes 10–15 seconds</p>
        <div style="text-align:left;">
          ${steps.map((s, i) => `
            <div class="l2c-step-item ${i < uiState.loadingIdx ? 'done' : i === uiState.loadingIdx ? 'active' : ''}">
              <span>${i < uiState.loadingIdx ? '✅' : i === uiState.loadingIdx ? '⏳' : '○'}</span>
              <span>${esc(s)}</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  function renderReady(host) {
    const r = uiState.result;
    if (!r) { uiState.step = 'input'; render(); return; }
    const user = bridge().getCurrentUser ? bridge().getCurrentUser() : {};
    const isTeacher = user.role === 'teacher' && !user.isStudentPreview;

    host.innerHTML = `
      <div class="l2c-card">
        <div class="l2c-row" style="justify-content:space-between;margin-bottom:8px;">
          <div>
            <span class="l2c-pill ok">✅ ${r.questions.length} MCQs Ready</span>
            <span class="l2c-pill">${esc(r.subject)}</span>
            ${uiState.fromCache ? '<span class="l2c-pill ok">⚡ Cloud Cached (1s)</span>' : ''}
            ${r.transcriptSource === 'topic_fallback' ? '<span class="l2c-pill warn">Topic-Based AI Test</span>' : ''}
          </div>
          <button type="button" class="l2c-btn" id="btnL2CNew" style="padding:6px 11px;min-height:34px;font-size:12px;">+ New Link</button>
        </div>

        <h3 style="margin:4px 0 10px;font-size:17px;">${esc(r.chapter)}</h3>

        <div class="l2c-grid" style="margin-bottom:12px;">
          <div>
            <label class="small muted">Timer Mode</label>
            <select id="l2cReadyTimerMode">
              <option value="timer">Countdown Timer</option>
              <option value="stopwatch">Stopwatch</option>
            </select>
          </div>
          <div>
            <label class="small muted">Minutes</label>
            <input type="number" id="l2cReadyMins" min="1" max="180" value="${Math.max(10, r.questions.length * 2)}">
          </div>
        </div>

        <div class="l2c-row">
          <button type="button" class="l2c-btn primary" id="btnL2CStartNow" style="flex:1;">▶ Start CBT Test</button>
          <button type="button" class="l2c-btn" id="btnL2CSaveLocal">💾 Save Bank</button>
          ${isTeacher ? '<button type="button" class="l2c-btn success" id="btnL2CAssign" style="width:100%;">📤 Approve & Assign to Students</button>' : ''}
        </div>
      </div>

      ${(r.keyFormulas?.length || r.keyPoints?.length) ? `
        <div class="l2c-card">
          <h4 style="margin:0 0 8px;color:#7dd3fc;">📌 Quick Revision Sheet</h4>
          ${r.keyFormulas?.length ? `<div class="small" style="margin-bottom:8px;"><b>Formulas:</b><br>${r.keyFormulas.map(f => `• ${esc(f)}`).join('<br>')}</div>` : ''}
          ${r.keyPoints?.length ? `<div class="small muted"><b>Key Points:</b><br>${r.keyPoints.map(p => `• ${esc(p)}`).join('<br>')}</div>` : ''}
        </div>
      ` : ''}

      ${isTeacher ? `
        <div class="l2c-card">
          <h4 style="margin:0 0 10px;">📝 Quick Teacher Review (${r.questions.length} Qs)</h4>
          ${r.questions.map((q, idx) => uiState.editingIdx === idx ? `
            <div style="padding:12px;border:1px solid #38bdf8;border-radius:12px;margin-bottom:10px;">
              <textarea id="editQ" class="l2c-textarea" style="min-height:70px;">${esc(q.q)}</textarea>
              ${[0, 1, 2, 3].map(i => `<input type="text" id="editO${i}" value="${esc(q.options[i] || '')}">`).join('')}
              <select id="editA">${['A', 'B', 'C', 'D'].map((L, i) => `<option value="${i}" ${q.ans === i ? 'selected' : ''}>Correct: ${L}</option>`).join('')}</select>
              <div class="l2c-row">
                <button type="button" class="l2c-btn primary" data-save-q="${idx}">Save</button>
                <button type="button" class="l2c-btn" id="btnCancelQ">Cancel</button>
              </div>
            </div>
          ` : `
            <div style="padding:10px 0;border-bottom:1px solid rgba(56,189,248,.12);">
              <div style="font-weight:600;font-size:13.5px;margin-bottom:4px;">Q${idx + 1}. ${esc(q.q)}</div>
              <div class="small muted">Ans: ${['A', 'B', 'C', 'D'][q.ans]} • ${esc(q.options[q.ans] || '')}</div>
              <div class="l2c-row" style="margin-top:6px;">
                <button type="button" class="l2c-btn" style="min-height:32px;padding:4px 10px;font-size:12px;" data-edit-q="${idx}">✏️ Edit</button>
                <button type="button" class="l2c-btn danger" style="min-height:32px;padding:4px 10px;font-size:12px;" data-del-q="${idx}">🗑 Remove</button>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}
    `;

    document.getElementById('btnL2CNew').onclick = () => { uiState.step = 'input'; uiState.result = null; render(); };

    document.getElementById('btnL2CStartNow').onclick = () => {
      bridge().launchTest({
        name: r.chapter,
        questions: r.questions,
        timerMode: document.getElementById('l2cReadyTimerMode').value,
        timerMins: parseInt(document.getElementById('l2cReadyMins').value, 10) || 15,
        type: 'self',
        subject: r.subject || 'General'
      });
    };

    document.getElementById('btnL2CSaveLocal').onclick = async () => {
      if (!bridge().IDB) return;
      await bridge().IDB.put({
        id: 'l2c_' + Date.now(),
        name: r.chapter,
        category: 'notes',
        questions: r.questions,
        subject: r.subject || 'General',
        created: Date.now()
      });
      bridge().dialog && bridge().dialog({ title: '✅ Saved', message: 'Notes Question Bank mein save ho gaya!' });
    };

    const assignBtn = document.getElementById('btnL2CAssign');
    if (assignBtn) {
      assignBtn.onclick = () => {
        const mins = parseInt(document.getElementById('l2cReadyMins').value, 10) || 15;
        bridge().saveTeacherTest(r.questions, r.chapter, r.subject || 'General', mins);
      };
    }

    host.querySelectorAll('[data-edit-q]').forEach(b => {
      b.onclick = () => { uiState.editingIdx = parseInt(b.getAttribute('data-edit-q'), 10); render(); };
    });
    host.querySelectorAll('[data-del-q]').forEach(b => {
      b.onclick = () => {
        const i = parseInt(b.getAttribute('data-del-q'), 10);
        r.questions.splice(i, 1);
        render();
      };
    });
    host.querySelectorAll('[data-save-q]').forEach(b => {
      b.onclick = () => {
        const i = parseInt(b.getAttribute('data-save-q'), 10);
        r.questions[i].q = document.getElementById('editQ').value.trim();
        r.questions[i].options = [0, 1, 2, 3].map(k => document.getElementById('editO' + k).value.trim());
        r.questions[i].ans = parseInt(document.getElementById('editA').value, 10) || 0;
        uiState.editingIdx = -1;
        render();
      };
    });
    const cancelQ = document.getElementById('btnCancelQ');
    if (cancelQ) cancelQ.onclick = () => { uiState.editingIdx = -1; render(); };

    bridge().renderMath && bridge().renderMath(host);
  }

  function render() {
    const host = document.getElementById('l2cViewBody');
    if (!host) return;
    if (uiState.step === 'loading') renderLoading(host);
    else if (uiState.step === 'ready') renderReady(host);
    else renderInput(host);
  }

  window.openLecture2CBTStudio = function () {
    injectStyles();
    bridge().showScreen && bridge().showScreen('screen-l2c');
    render();
  };
})();
