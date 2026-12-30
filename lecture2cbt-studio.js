'use strict';

(function () {
  const uiState = {
    step: 'input', // 'input' | 'loading' | 'ready'
    progressPct: 0,
    statusText: '',
    foundSoFar: 0,
    cancelled: false,
    result: null,
    fromCache: false,
    fallbackMeta: null,
    lastRequest: null,
    selectedCount: 0,
    orderMode: 'video', // 'video' | 'shuffle'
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
      /(?:youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
      /(?:youtube\.com\/watch\?.*v=)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
      /(?:youtube\.com\/live\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
      /(?:youtube\.com\/embed\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
      /(?:youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i
    ];
    for (const re of patterns) {
      const m = String(url || '').trim().match(re);
      if (m && m[1]) return m[1];
    }
    return null;
  }

  function injectStyles() {
    if (document.getElementById('l2c-v3-styles')) return;
    const style = document.createElement('style');
    style.id = 'l2c-v3-styles';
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
      .l2c-chip{padding:8px 13px;border-radius:999px;font-size:12.5px;font-weight:700;background:#0d1c36;border:1px solid rgba(56,189,248,.25);color:#bae6fd;cursor:pointer}
      .l2c-chip.active{background:linear-gradient(135deg,#0284c7,#2563eb);color:#fff;border-color:#38bdf8}
      .l2c-textarea{width:100%;min-height:110px;padding:12px;border-radius:12px;border:1.5px solid rgba(56,189,248,.24);background:#060d1a;color:#e8ecf5;font-size:13.5px;margin-top:8px}
      .l2c-details summary{cursor:pointer;font-size:13px;color:#7dd3fc;font-weight:600;padding:6px 0}
    `;
    document.head.appendChild(style);
  }

  async function postApi(payload) {
    const res = await fetch('/api/lecture2cbt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || data.error || `Server ${res.status}`);
      err.code = data.error;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function runFullExtraction(reqCfg) {
    uiState.lastRequest = reqCfg;
    uiState.fallbackMeta = null;
    uiState.fromCache = false;
    uiState.cancelled = false;
    uiState.editingIdx = -1;
    uiState.foundSoFar = 0;
    uiState.progressPct = 5;
    uiState.statusText = 'Checking Cloud Cache & fetching full lecture transcript…';
    uiState.step = 'loading';
    render();

    const vid = extractVideoId(reqCfg.youtubeUrl);
    const cacheKey = vid ? `strict_v3_${vid}_${reqCfg.mode}_${reqCfg.exam}` : null;

    // 1. Check Firestore Cloud Cache (returns ALL extracted questions in 1 sec)
    if (cacheKey && !reqCfg.manualTranscript && bridge().getLectureCache) {
      try {
        const cached = await bridge().getLectureCache(cacheKey);
        if (cached && Array.isArray(cached.questions) && cached.questions.length) {
          uiState.result = cached;
          uiState.selectedCount = cached.questions.length;
          uiState.fromCache = true;
          uiState.step = 'ready';
          render();
          return;
        }
      } catch (_) {}
    }

    try {
      // 2. Init: get full transcript chunks
      const initData = await postApi({
        action: 'init',
        youtubeUrl: reqCfg.youtubeUrl,
        manualTranscript: reqCfg.manualTranscript
      });

      const chunks = initData.chunks || [];
      if (!chunks.length) throw new Error('Transcript empty hai.');

      const title = initData.videoMeta?.title || 'YouTube Lecture';
      uiState.progressPct = 12;
      uiState.statusText = `Full lecture mil gaya (${chunks.length} parts). Strictly video questions extract ho rahe hain…`;
      render();

      // 3. Process ALL chunks in batches of 2 so 45-60+ questions extract cleanly without timeout
      const allQuestions = [];
      const seenFp = new Set();
      const allFormulas = new Set();
      const allPoints = new Set();
      let detectedSubject = 'General';
      let detectedChapter = title;
      let failedChunks = 0;
      const batchSize = 2;

      for (let i = 0; i < chunks.length; i += batchSize) {
        if (uiState.cancelled) break;
        const batch = chunks.slice(i, i + batchSize);
        uiState.progressPct = Math.round(15 + ((i / chunks.length) * 80));
        uiState.statusText = `Scanning Part ${i + 1}${batch.length > 1 ? '-' + (i + batch.length) : ''} of ${chunks.length}…`;
        render();

        const results = await Promise.all(batch.map((chunkText, offset) =>
          postApi({
            action: 'extract_chunk',
            mode: reqCfg.mode,
            exam: reqCfg.exam,
            title,
            chunkText,
            chunkIndex: i + offset + 1,
            totalChunks: chunks.length
          }).catch(() => { failedChunks += 1; return null; })
        ));

        for (const r of results) {
          if (!r) continue;
          if (r.subject && detectedSubject === 'General') detectedSubject = r.subject;
          if (r.chapter && detectedChapter === title) detectedChapter = r.chapter;
          (r.keyFormulas || []).forEach(f => { if (f && allFormulas.size < 12) allFormulas.add(f); });
          (r.keyPoints || []).forEach(p => { if (p && allPoints.size < 12) allPoints.add(p); });

          for (const q of (r.questions || [])) {
            const fp = String(q.q || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 65);
            if (!fp || seenFp.has(fp)) continue;
            seenFp.add(fp);
            allQuestions.push(q);
          }
        }

        uiState.foundSoFar = allQuestions.length;
        render();
      }

      if (!allQuestions.length) {
        throw new Error(
          failedChunks === chunks.length
            ? 'AI server busy tha. Ek minute baad retry karo.'
            : 'Is lecture mein koi explicit question nahi mila. Concept Lecture mode try karo.'
        );
      }

      const finalPayload = {
        videoMeta: initData.videoMeta,
        transcriptSource: initData.transcriptSource,
        subject: detectedSubject,
        chapter: detectedChapter,
        keyFormulas: Array.from(allFormulas),
        keyPoints: Array.from(allPoints),
        questions: allQuestions
      };

      uiState.result = finalPayload;
      uiState.selectedCount = allQuestions.length;
      uiState.progressPct = 100;
      uiState.step = 'ready';
      render();

      if (cacheKey && !uiState.cancelled && failedChunks === 0 && bridge().setLectureCache) {
        bridge().setLectureCache(cacheKey, finalPayload).catch(() => {});
      }
    } catch (err) {
      uiState.step = 'input';
      if (err.code === 'TRANSCRIPT_UNAVAILABLE') {
        uiState.fallbackMeta = err.data?.videoMeta || { title: 'YouTube Lecture' };
        render();
        return;
      }
      render();
      bridge().dialog && bridge().dialog({ title: 'Extraction Failed', message: err.message });
    }
  }

  function pickQuestionsForTest(allQs, limit, orderMode) {
    const list = allQs.slice();
    if (orderMode === 'shuffle') {
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
    }
    const n = Math.min(list.length, Math.max(1, parseInt(limit, 10) || list.length));
    return list.slice(0, n);
  }

  function renderInput(host) {
    const prev = uiState.lastRequest || {};
    host.innerHTML = `
      <div class="l2c-card">
        <h3 style="margin:0 0 4px;color:#e0f2fe;">⚡ Full Lecture to CBT (Strict Mode)</h3>
        <p class="muted small" style="margin:0 0 14px;">Lecture mein jitne bhi questions honge (chahe 45 ya 60), system saare nikalega — AI khud se koi extra question add nahi karega.</p>

        <label class="small muted">YouTube Lecture Link</label>
        <input type="text" id="l2cUrl" value="${esc(prev.youtubeUrl || '')}" placeholder="https://youtu.be/... ya youtube.com/live/..." style="border-color:rgba(56,189,248,.45);">

        <div class="l2c-grid">
          <div>
            <label class="small muted">Extraction Mode</label>
            <select id="l2cMode">
              <option value="practice" ${prev.mode !== 'lecture' ? 'selected' : ''}>Video Questions Only (Strict)</option>
              <option value="lecture" ${prev.mode === 'lecture' ? 'selected' : ''}>Lecture Concepts Only (Strict)</option>
            </select>
          </div>
          <div>
            <label class="small muted">Target Exam</label>
            <select id="l2cExam">
              ${['CUET UG', 'NEET UG', 'JEE Main', 'CBSE Class 12'].map(e => `<option value="${e}" ${(prev.exam || 'CUET UG') === e ? 'selected' : ''}>${e}</option>`).join('')}
            </select>
          </div>
        </div>

        <button type="button" class="l2c-btn primary" id="btnL2CGo" style="width:100%;margin-top:8px;padding:14px;font-size:15px;">⚡ Extract All Video Questions</button>

        <details class="l2c-details" style="margin-top:12px;" ${uiState.fallbackMeta ? 'open' : ''}>
          <summary>Have a transcript or subtitle file? (Optional)</summary>
          <input type="file" id="l2cFile" accept=".txt,.srt,.vtt,text/plain" style="margin-top:8px;">
          <textarea id="l2cManual" class="l2c-textarea" placeholder="Optional: Yahan lecture ka transcript paste kar sakte ho..."></textarea>
        </details>
      </div>

      ${uiState.fallbackMeta ? `
        <div class="l2c-card" style="border-color:rgba(245,158,11,.5);background:rgba(245,158,11,.08);">
          <div style="font-weight:700;color:#fcd34d;margin-bottom:6px;">⚠️ Auto-Captions Unavailable</div>
          <p class="small" style="margin:0;color:#e2e8f0;">
            <b>"${esc(uiState.fallbackMeta.title)}"</b> ke public captions YouTube se auto-fetch nahi ho paaye. Kyunki strict mode mein AI khud se fake questions nahi banata, upar transcript paste karo ya <b>.txt/.srt</b> file upload karke dubara click karo.
          </p>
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
      runFullExtraction({
        youtubeUrl: document.getElementById('l2cUrl').value.trim(),
        mode: document.getElementById('l2cMode').value,
        exam: document.getElementById('l2cExam').value,
        manualTranscript: document.getElementById('l2cManual').value.trim()
      });
    };
  }

  function renderLoading(host) {
    host.innerHTML = `
      <div class="l2c-card" style="text-align:center;padding:24px 16px;">
        <div class="spinner" style="margin:0 auto 14px;"></div>
        <h3 style="margin:0 0 6px;">Scanning Full Lecture…</h3>
        <div class="l2c-pill ok" style="margin:8px 0 12px;">✅ ${uiState.foundSoFar} Questions Found So Far</div>
        <p class="muted small" style="margin:0 0 12px;">${esc(uiState.statusText)}</p>
        <div class="progress-outer" style="margin-bottom:16px;"><div class="progress-inner" style="width:${uiState.progressPct}%"></div></div>
        <button type="button" class="l2c-btn danger" id="btnL2CStop">⏹ Stop & Use Found Questions</button>
      </div>
    `;
    document.getElementById('btnL2CStop').onclick = () => { uiState.cancelled = true; };
  }

  function renderReady(host) {
    const r = uiState.result;
    if (!r || !r.questions.length) { uiState.step = 'input'; render(); return; }
    const total = r.questions.length;
    if (!uiState.selectedCount || uiState.selectedCount > total) uiState.selectedCount = total;

    const user = bridge().getCurrentUser ? bridge().getCurrentUser() : {};
    const isTeacher = user.role === 'teacher' && !user.isStudentPreview;
    const presets = [10, 20, 30, 40].filter(n => n < total);
    presets.push(total);

    host.innerHTML = `
      <div class="l2c-card">
        <div class="l2c-row" style="justify-content:space-between;margin-bottom:8px;">
          <div>
            <span class="l2c-pill ok">✅ ${total} Total Questions in Video</span>
            <span class="l2c-pill">${esc(r.subject)}</span>
            <span class="l2c-pill">Strict Video Only</span>
            ${uiState.fromCache ? '<span class="l2c-pill ok">⚡ Cloud Cached</span>' : ''}
          </div>
          <button type="button" class="l2c-btn" id="btnL2CNew" style="padding:6px 11px;min-height:34px;font-size:12px;">+ New Link</button>
        </div>

        <h3 style="margin:4px 0 14px;font-size:17px;">${esc(r.chapter)}</h3>

        <label class="small muted">Kitne Questions Attempt / Assign Karne Hain? (Max ${total})</label>
        <div class="l2c-row" style="margin:8px 0 10px;">
          ${presets.map(n => `
            <button type="button" class="l2c-chip ${uiState.selectedCount === n ? 'active' : ''}" data-pick-n="${n}">
              ${n === total ? `All (${total})` : n}
            </button>
          `).join('')}
        </div>

        <div class="l2c-grid" style="margin-bottom:10px;">
          <div>
            <label class="small muted">Custom Number</label>
            <input type="number" id="l2cCustomCount" min="1" max="${total}" value="${uiState.selectedCount}">
          </div>
          <div>
            <label class="small muted">Question Order</label>
            <select id="l2cOrderMode">
              <option value="video" ${uiState.orderMode === 'video' ? 'selected' : ''}>Video Order (1 → ${total})</option>
              <option value="shuffle" ${uiState.orderMode === 'shuffle' ? 'selected' : ''}>Random Shuffle</option>
            </select>
          </div>
          <div>
            <label class="small muted">Timer Mode</label>
            <select id="l2cReadyTimerMode">
              <option value="timer">Countdown Timer</option>
              <option value="stopwatch">Stopwatch</option>
            </select>
          </div>
          <div>
            <label class="small muted">Minutes</label>
            <input type="number" id="l2cReadyMins" min="1" max="180" value="${Math.max(10, Math.round(uiState.selectedCount * 1.5))}">
          </div>
        </div>

        <div class="l2c-row">
          <button type="button" class="l2c-btn primary" id="btnL2CStartNow" style="flex:1;">▶ Start CBT (${uiState.selectedCount} Qs)</button>
          <button type="button" class="l2c-btn" id="btnL2CSaveLocal">💾 Save Bank</button>
          ${isTeacher ? `<button type="button" class="l2c-btn success" id="btnL2CAssign" style="width:100%;">📤 Assign ${uiState.selectedCount} Qs to Students</button>` : ''}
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
          <h4 style="margin:0 0 10px;">📝 Extracted Questions (${total})</h4>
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

    host.querySelectorAll('[data-pick-n]').forEach(b => {
      b.onclick = () => {
        uiState.selectedCount = parseInt(b.getAttribute('data-pick-n'), 10);
        render();
      };
    });

    document.getElementById('l2cCustomCount').onchange = (e) => {
      const v = parseInt(e.target.value, 10);
      if (v >= 1 && v <= total) { uiState.selectedCount = v; render(); }
    };

    document.getElementById('l2cOrderMode').onchange = (e) => {
      uiState.orderMode = e.target.value;
    };

    const getChosen = () => pickQuestionsForTest(
      r.questions,
      parseInt(document.getElementById('l2cCustomCount').value, 10) || uiState.selectedCount,
      document.getElementById('l2cOrderMode').value
    );

    document.getElementById('btnL2CStartNow').onclick = () => {
      const chosen = getChosen();
      bridge().launchTest({
        name: r.chapter,
        questions: chosen,
        timerMode: document.getElementById('l2cReadyTimerMode').value,
        timerMins: parseInt(document.getElementById('l2cReadyMins').value, 10) || 15,
        type: 'self',
        subject: r.subject || 'General'
      });
    };

    document.getElementById('btnL2CSaveLocal').onclick = async () => {
      if (!bridge().IDB) return;
      const chosen = getChosen();
      await bridge().IDB.put({
        id: 'l2c_' + Date.now(),
        name: `${r.chapter} (${chosen.length} Qs)`,
        category: 'notes',
        questions: chosen,
        subject: r.subject || 'General',
        created: Date.now()
      });
      bridge().dialog && bridge().dialog({ title: '✅ Saved', message: `${chosen.length} questions aapke Notes Bank mein save ho gaye!` });
    };

    const assignBtn = document.getElementById('btnL2CAssign');
    if (assignBtn) {
      assignBtn.onclick = () => {
        const chosen = getChosen();
        const mins = parseInt(document.getElementById('l2cReadyMins').value, 10) || 15;
        bridge().saveTeacherTest(chosen, r.chapter, r.subject || 'General', mins);
      };
    }

    host.querySelectorAll('[data-edit-q]').forEach(b => {
      b.onclick = () => { uiState.editingIdx = parseInt(b.getAttribute('data-edit-q'), 10); render(); };
    });
    host.querySelectorAll('[data-del-q]').forEach(b => {
      b.onclick = () => {
        const i = parseInt(b.getAttribute('data-del-q'), 10);
        r.questions.splice(i, 1);
        if (uiState.selectedCount > r.questions.length) uiState.selectedCount = r.questions.length;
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
