'use strict';

(function () {
  const STORAGE_HISTORY_KEY = 'cbt_l2c_history_v1';
  const STORAGE_BANK_KEY = 'cbt_l2c_approved_bank_v1';

  const QUESTION_TYPE_OPTIONS = [
    'Conceptual MCQ',
    'Numerical MCQ',
    'Formula-based MCQ',
    'Application-based MCQ',
    'Assertion and Reason',
    'Statement-based',
    'Question Variation'
  ];

  const state = {
    view: 'import',
    activeJob: null,
    running: false,
    cancelled: false,
    history: [],
    approvedBank: [],
    selectedBankIds: new Set(),
    editingQuestionId: null,
    sourceModalQuestionId: null,
    filters: {
      subject: 'ALL',
      chapter: 'ALL',
      difficulty: 'ALL',
      importance: 'ALL',
      sourceType: 'ALL',
      genType: 'ALL'
    }
  };

  function bridge() {
    return window.__AMBITION_CBT__ || {};
  }

  function eng() {
    return window.Lecture2CBTEngine;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function loadStorage() {
    try {
      state.history = JSON.parse(localStorage.getItem(STORAGE_HISTORY_KEY) || '[]');
      state.approvedBank = JSON.parse(localStorage.getItem(STORAGE_BANK_KEY) || '[]');
      if (state.history.length && !state.activeJob) state.activeJob = state.history[0];
    } catch (_) {
      state.history = [];
      state.approvedBank = [];
    }
  }

  function saveStorage() {
    try {
      localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(state.history.slice(0, 20)));
      localStorage.setItem(STORAGE_BANK_KEY, JSON.stringify(state.approvedBank));
    } catch (_) {}
  }

  function injectStyles() {
    if (document.getElementById('l2c-studio-styles')) return;
    const style = document.createElement('style');
    style.id = 'l2c-studio-styles';
    style.textContent = `
      .l2c-shell{background:radial-gradient(circle at top right,rgba(14,165,233,.14),transparent 45%),linear-gradient(180deg,#071020 0%,#0a1324 100%);border:1px solid rgba(56,189,248,.24);border-radius:18px;padding:16px;box-shadow:0 14px 40px rgba(2,8,23,.55);backdrop-filter:blur(10px)}
      .l2c-nav{display:flex;gap:8px;overflow-x:auto;padding-bottom:10px;margin-bottom:16px;scrollbar-width:none}
      .l2c-nav::-webkit-scrollbar{display:none}
      .l2c-tab{white-space:nowrap;padding:9px 13px;border-radius:11px;background:rgba(15,28,52,.85);border:1px solid rgba(56,189,248,.2);color:#bae6fd;font-size:12.5px;font-weight:700;transition:all .18s ease}
      .l2c-tab.active{background:linear-gradient(135deg,#0284c7,#2563eb);color:#fff;border-color:#38bdf8;box-shadow:0 4px 16px rgba(14,165,233,.32)}
      .l2c-card{background:rgba(12,23,43,.84);border:1px solid rgba(56,189,248,.18);border-radius:14px;padding:15px;margin-bottom:14px}
      .l2c-grid{display:grid;grid-template-columns:1fr;gap:12px}
      @media(min-width:720px){.l2c-grid{grid-template-columns:1fr 1fr}}
      .l2c-pill{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:700;padding:4px 9px;border-radius:999px;background:rgba(56,189,248,.14);color:#7dd3fc;border:1px solid rgba(56,189,248,.25);margin:0 6px 6px 0}
      .l2c-pill.ok{background:rgba(34,197,94,.14);color:#86efac;border-color:rgba(34,197,94,.3)}
      .l2c-pill.warn{background:rgba(245,158,11,.16);color:#fcd34d;border-color:rgba(245,158,11,.35)}
      .l2c-pill.bad{background:rgba(239,68,68,.16);color:#fca5a5;border-color:rgba(239,68,68,.35)}
      .l2c-textarea{width:100%;min-height:130px;padding:12px;border-radius:12px;border:1.5px solid rgba(56,189,248,.25);background:#060d1a;color:#e8ecf5;font-size:13.5px;resize:vertical}
      .l2c-textarea:focus{outline:none;border-color:#38bdf8}
      .l2c-btn{border-radius:11px;padding:10px 14px;font-size:13px;font-weight:700;background:#102240;border:1px solid rgba(56,189,248,.28);color:#e0f2fe;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px}
      .l2c-btn.primary{background:linear-gradient(135deg,#0284c7,#2563eb);border-color:transparent;color:#fff}
      .l2c-btn.success{background:rgba(22,163,74,.2);border-color:#22c55e;color:#86efac}
      .l2c-btn.danger{background:rgba(220,38,38,.16);border-color:#ef4444;color:#fca5a5}
      .l2c-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
      .l2c-log{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;background:#050b16;border:1px solid rgba(56,189,248,.16);border-radius:10px;padding:10px;max-height:180px;overflow-y:auto;color:#93c5fd}
      .l2c-stat-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-bottom:14px}
      @media(min-width:680px){.l2c-stat-grid{grid-template-columns:repeat(4,1fr)}}
      .l2c-stat{background:#09152b;border:1px solid rgba(56,189,248,.2);border-radius:12px;padding:12px}
      .l2c-stat .v{font-size:22px;font-weight:800;color:#38bdf8}
      .l2c-stat .k{font-size:11px;color:#94a3b8;text-transform:uppercase;margin-top:3px}
    `;
    document.head.appendChild(style);
  }

  function renderNav() {
    const nav = document.getElementById('l2cNav');
    if (!nav) return;
    const tabs = [
      ['import', '1. Import Lecture'],
      ['progress', '2. Progress'],
      ['insights', '3. Lecture Insights'],
      ['topics', '4. Topics'],
      ['generation', '5. Generated Qs'],
      ['validation', '6. Validation'],
      ['review', '7. Review Queue'],
      ['bank', '8. Question Bank'],
      ['cbt', '9. Create CBT']
    ];
    nav.innerHTML = tabs.map(([id, label]) =>
      `<button type="button" class="l2c-tab ${state.view === id ? 'active' : ''}" data-l2c-tab="${id}">${label}</button>`
    ).join('');
    nav.querySelectorAll('[data-l2c-tab]').forEach(btn => {
      btn.onclick = () => {
        state.view = btn.getAttribute('data-l2c-tab');
        render();
      };
    });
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
      throw err;
    }
    return data;
  }

  async function startAnalysis(cfg) {
    if (state.running) {
      bridge().dialog && bridge().dialog({ title: 'Analysis Running', message: 'Wait for the active job to finish or cancel it.' });
      return;
    }

    let sourceText = (cfg.transcriptText || '').trim();
    let videoMeta = null;
    let sourceRef = cfg.youtubeUrl || cfg.fileName || 'Manual Transcript';
    let sourceKind = cfg.fileName ? 'subtitle_file' : 'manual_transcript';

    const job = {
      id: 'job_' + Date.now(),
      createdAt: new Date().toLocaleString(),
      mode: cfg.mode,
      exam: cfg.exam,
      subject: cfg.subject,
      chapter: cfg.chapter,
      youtubeUrl: cfg.youtubeUrl,
      sourceReference: sourceRef,
      sourceKind,
      questionTypes: cfg.questionTypes,
      status: 'running',
      progress: 5,
      logs: [],
      chunks: [],
      failedChunkIndices: [],
      detectedSubject: cfg.subject,
      detectedChapter: cfg.chapter,
      topics: [],
      definitions: [],
      formulas: [],
      numericalExamples: [],
      emphasizedStatements: [],
      questions: [],
      rawTranscript: ''
    };

    state.activeJob = job;
    state.running = true;
    state.cancelled = false;
    state.view = 'progress';
    render();

    const log = (msg) => {
      job.logs.push(`[${new Date().toLocaleTimeString()}] ${msg}`);
      render();
    };

    try {
      if (cfg.youtubeUrl && !sourceText) {
        log('Checking YouTube URL & public captions availability...');
        const yt = await postApi({ action: 'fetch_youtube', youtubeUrl: cfg.youtubeUrl });
        videoMeta = yt;
        job.videoMeta = yt;
        if (yt.title) {
          job.sourceReference = `${yt.title} (${yt.watchUrl})`;
          log(`Video found: "${yt.title}"`);
        }
        if (yt.transcriptAvailable && yt.transcript) {
          sourceText = yt.transcript;
          job.sourceKind = 'youtube_transcript';
          log('Authorized public transcript fetched successfully.');
        } else {
          job.status = 'needs_transcript';
          job.progress = 0;
          log('Public YouTube transcript unavailable. Cannot bypass restrictions.');
          state.running = false;
          render();
          bridge().dialog && bridge().dialog({
            title: 'Transcript Required',
            message: yt.message || 'YouTube captions are unavailable for this video. Paste the transcript or upload an SRT/VTT/TXT file in Import Lecture.'
          });
          return;
        }
      }

      if (!sourceText) {
        throw new Error('Transcript is empty. Provide a YouTube URL with captions, paste transcript text, or upload a subtitle file.');
      }

      const contentHash = eng().hashContent(`${cfg.mode}|${cfg.exam}|${cfg.subject}|${cfg.chapter}|${sourceText}`);
      const duplicateJob = !cfg.forceRetry && state.history.find(h => h.contentHash === contentHash && h.status === 'completed');
      if (duplicateJob) {
        log('Duplicate job detected with valid cached analysis. Loading cached results.');
        state.activeJob = duplicateJob;
        state.running = false;
        state.view = 'insights';
        render();
        return;
      }

      job.contentHash = contentHash;
      job.rawTranscript = sourceText;
      job.chunks = eng().chunkTranscript(sourceText, 12000);
      log(`Transcript split into ${job.chunks.length} manageable chunk(s).`);

      const seenFingerprints = new Set();
      for (let i = 0; i < job.chunks.length; i++) {
        if (state.cancelled) {
          job.status = 'cancelled';
          log('Analysis cancelled by user.');
          break;
        }
        job.progress = Math.round(10 + ((i / job.chunks.length) * 85));
        log(`Processing chunk ${i + 1} of ${job.chunks.length}...`);
        try {
          const out = await postApi({
            action: 'analyze_chunk',
            mode: cfg.mode,
            exam: cfg.exam,
            subject: cfg.subject,
            chapter: cfg.chapter,
            sourceReference: job.sourceReference,
            questionTypes: cfg.questionTypes,
            chunkText: job.chunks[i],
            chunkIndex: i + 1,
            totalChunks: job.chunks.length,
            forceRetry: Boolean(cfg.forceRetry)
          });

          if (out.detectedSubject && job.detectedSubject === 'Auto-detect') job.detectedSubject = out.detectedSubject;
          if (out.detectedChapter && job.detectedChapter === 'Auto-detect') job.detectedChapter = out.detectedChapter;
          job.topics.push(...(out.topics || []));
          job.definitions.push(...(out.definitions || []));
          job.formulas.push(...(out.formulas || []));
          job.numericalExamples.push(...(out.numericalExamples || []));
          job.emphasizedStatements.push(...(out.emphasizedStatements || []));

          for (const q of (out.questions || [])) {
            const fp = eng().fingerprintQuestion(q.question_text);
            if (fp && seenFingerprints.has(fp)) {
              q.validation_status = 'Pending';
              if (!q.validation_reasons.includes('Duplicate across transcript chunks.')) {
                q.validation_reasons.push('Duplicate across transcript chunks.');
              }
            } else if (fp) {
              seenFingerprints.add(fp);
            }
            job.questions.push(q);
          }
          log(`Chunk ${i + 1} done (${(out.questions || []).length} questions, provider: ${out.provider || 'cached'}).`);
        } catch (chunkErr) {
          job.failedChunkIndices.push(i);
          log(`Chunk ${i + 1} failed: ${chunkErr.message}`);
        }
      }

      if (!state.cancelled) {
        job.progress = 100;
        job.status = job.failedChunkIndices.length === job.chunks.length ? 'failed' : 'completed';
        state.history = [job, ...state.history.filter(h => h.id !== job.id)].slice(0, 20);
        saveStorage();
        log(`Job finished: ${job.questions.length} total questions ready for review.`);
      }
    } catch (err) {
      job.status = 'failed';
      log(`Error: ${err.message}`);
    } finally {
      state.running = false;
      render();
    }
  }

  async function retryFailedChunks() {
    const job = state.activeJob;
    if (!job || !job.failedChunkIndices || !job.failedChunkIndices.length || state.running) return;
    state.running = true;
    const toRetry = job.failedChunkIndices.slice();
    job.failedChunkIndices = [];
    render();

    const seen = new Set(job.questions.map(q => eng().fingerprintQuestion(q.question_text)).filter(Boolean));
    for (const idx of toRetry) {
      job.logs.push(`[${new Date().toLocaleTimeString()}] Retrying chunk ${idx + 1}...`);
      render();
      try {
        const out = await postApi({
          action: 'analyze_chunk',
          mode: job.mode,
          exam: job.exam,
          subject: job.subject,
          chapter: job.chapter,
          sourceReference: job.sourceReference,
          questionTypes: job.questionTypes,
          chunkText: job.chunks[idx],
          chunkIndex: idx + 1,
          totalChunks: job.chunks.length,
          forceRetry: true
        });
        job.topics.push(...(out.topics || []));
        job.definitions.push(...(out.definitions || []));
        job.formulas.push(...(out.formulas || []));
        job.numericalExamples.push(...(out.numericalExamples || []));
        for (const q of (out.questions || [])) {
          const fp = eng().fingerprintQuestion(q.question_text);
          if (fp && seen.has(fp)) continue;
          if (fp) seen.add(fp);
          job.questions.push(q);
        }
        job.logs.push(`[${new Date().toLocaleTimeString()}] Retry chunk ${idx + 1} succeeded.`);
      } catch (err) {
        job.failedChunkIndices.push(idx);
        job.logs.push(`[${new Date().toLocaleTimeString()}] Retry chunk ${idx + 1} failed: ${err.message}`);
      }
    }
    job.status = job.failedChunkIndices.length ? 'partial' : 'completed';
    state.running = false;
    saveStorage();
    render();
  }

  function approveQuestion(qid) {
    const job = state.activeJob;
    if (!job) return;
    const q = job.questions.find(x => x.question_id === qid);
    if (!q) return;
    if (q.correct_answer === 'PENDING' || q.options.length < 4) {
      bridge().dialog && bridge().dialog({
        title: 'Cannot Approve Yet',
        message: 'Edit this question first to set a verified correct answer (A-D) and 4 options.'
      });
      return;
    }
    q.review_status = 'Approved';
    q.validation_status = 'Passed';
    const existingIdx = state.approvedBank.findIndex(b => b.question_id === q.question_id);
    if (existingIdx >= 0) state.approvedBank[existingIdx] = { ...q };
    else state.approvedBank.unshift({ ...q });
    saveStorage();
    render();
  }

  function rejectQuestion(qid) {
    const job = state.activeJob;
    if (!job) return;
    const q = job.questions.find(x => x.question_id === qid);
    if (!q) return;
    q.review_status = 'Rejected';
    q.validation_status = 'Rejected';
    state.approvedBank = state.approvedBank.filter(b => b.question_id !== qid);
    state.selectedBankIds.delete(qid);
    saveStorage();
    render();
  }

  async function regenerateQuestion(qid) {
    const job = state.activeJob;
    if (!job) return;
    const idx = job.questions.findIndex(x => x.question_id === qid);
    if (idx < 0) return;
    const oldQ = job.questions[idx];
    bridge().showLoader && bridge().showLoader('Regenerating Question…', 'Using verified source context');
    try {
      const res = await postApi({
        action: 'regenerate_question',
        subject: oldQ.subject,
        chapter: oldQ.chapter,
        previousQuestion: oldQ.question_text,
        sourceContext: oldQ.source_context || (job.rawTranscript || '').slice(0, 4000),
        sourceReference: oldQ.source_reference
      });
      job.questions[idx] = res.question;
      saveStorage();
      render();
    } catch (err) {
      bridge().dialog && bridge().dialog({ title: 'Regenerate Failed', message: err.message });
    } finally {
      bridge().hideLoader && bridge().hideLoader();
    }
  }

  function renderImportView(host) {
    host.innerHTML = `
      <div class="l2c-card">
        <h3 style="margin:0 0 6px;color:#e0f2fe;">🎬 Import Lecture or Question-Practice Source</h3>
        <p class="muted small" style="margin:0 0 14px;">Uses authorized public captions when available. Never bypasses YouTube restrictions or fakes visual analysis.</p>
        <div class="l2c-grid">
          <div>
            <label class="small muted">Mode</label>
            <select id="l2cMode">
              <option value="lecture">Lecture Mode (Concepts + Generated MCQs)</option>
              <option value="practice">Question Practice Mode (Extract Teacher Questions)</option>
            </select>
          </div>
          <div>
            <label class="small muted">Target Exam</label>
            <select id="l2cExam">
              <option value="CUET">CUET UG</option>
              <option value="NEET">NEET UG</option>
              <option value="JEE">JEE Main</option>
              <option value="CBSE Boards">CBSE Class 12 Boards</option>
            </select>
          </div>
          <div>
            <label class="small muted">Subject</label>
            <select id="l2cSubject">
              <option value="Auto-detect">Auto-detect from transcript</option>
              <option value="Physics">Physics</option>
              <option value="Chemistry">Chemistry</option>
              <option value="Biology">Biology</option>
              <option value="Mathematics">Mathematics</option>
              <option value="English">English</option>
              <option value="General">General</option>
            </select>
          </div>
          <div>
            <label class="small muted">Chapter (Optional)</label>
            <input type="text" id="l2cChapter" placeholder="e.g. Electrostatics or Auto-detect">
          </div>
        </div>

        <label class="small muted">YouTube Lecture / Practice URL (Optional)</label>
        <input type="text" id="l2cYtUrl" placeholder="https://www.youtube.com/watch?v=...">

        <label class="small muted">Or Upload Transcript / Subtitle File (.txt, .srt, .vtt)</label>
        <input type="file" id="l2cSubFile" accept=".txt,.srt,.vtt,text/plain">

        <label class="small muted" style="display:block;margin-top:10px;">Or Paste Lecture Transcript Directly</label>
        <textarea id="l2cTranscript" class="l2c-textarea" placeholder="Paste transcript with optional timestamps like [02:15] Very important formula..."></textarea>

        <div style="margin:12px 0;">
          <div class="small muted" style="margin-bottom:6px;">Question Types to Generate</div>
          <div class="l2c-row" id="l2cTypeChecks">
            ${QUESTION_TYPE_OPTIONS.map(t => `<label class="l2c-pill" style="cursor:pointer;"><input type="checkbox" value="${esc(t)}" checked style="width:auto;margin:0 4px 0 0;">${esc(t)}</label>`).join('')}
          </div>
        </div>

        <button type="button" class="l2c-btn primary" id="btnL2CAnalyze" style="width:100%;padding:13px;">⚡ Analyze Lecture & Build Review Queue</button>
      </div>

      ${state.history.length ? `
        <div class="l2c-card">
          <div class="small muted" style="font-weight:700;margin-bottom:8px;">RECENT ANALYSIS HISTORY</div>
          ${state.history.slice(0, 5).map(h => `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid rgba(56,189,248,.12);">
              <div>
                <div style="font-weight:700;font-size:13.5px;">${esc(h.detectedSubject)} • ${esc(h.detectedChapter)}</div>
                <div class="muted small">${esc(h.createdAt)} • ${h.questions.length} Qs • ${esc(h.status)}</div>
              </div>
              <button type="button" class="l2c-btn" data-open-job="${esc(h.id)}">Open</button>
            </div>
          `).join('')}
        </div>
      ` : ''}
    `;

    let uploadedFileName = '';
    const subInput = document.getElementById('l2cSubFile');
    if (subInput) {
      subInput.onchange = async (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        uploadedFileName = f.name;
        const raw = await f.text();
        document.getElementById('l2cTranscript').value = eng().parseSubtitleContent(raw) || raw;
      };
    }

    document.getElementById('btnL2CAnalyze').onclick = () => {
      const checkedTypes = Array.from(document.querySelectorAll('#l2cTypeChecks input:checked')).map(i => i.value);
      startAnalysis({
        mode: document.getElementById('l2cMode').value,
        exam: document.getElementById('l2cExam').value,
        subject: document.getElementById('l2cSubject').value,
        chapter: document.getElementById('l2cChapter').value.trim() || 'Auto-detect',
        youtubeUrl: document.getElementById('l2cYtUrl').value.trim(),
        transcriptText: document.getElementById('l2cTranscript').value.trim(),
        fileName: uploadedFileName,
        questionTypes: checkedTypes
      });
    };

    host.querySelectorAll('[data-open-job]').forEach(btn => {
      btn.onclick = () => {
        const found = state.history.find(h => h.id === btn.getAttribute('data-open-job'));
        if (found) { state.activeJob = found; state.view = 'insights'; render(); }
      };
    });
  }

  function renderProgressView(host) {
    const job = state.activeJob;
    if (!job) {
      host.innerHTML = '<div class="l2c-card"><p class="muted">No active analysis job. Go to Import Lecture first.</p></div>';
      return;
    }
    host.innerHTML = `
      <div class="l2c-card">
        <div class="l2c-row" style="justify-content:space-between;">
          <h3 style="margin:0;">⚙️ Processing Status: ${esc(job.status.toUpperCase())}</h3>
          <span class="l2c-pill">${job.progress}%</span>
        </div>
        <div class="progress-outer" style="margin:12px 0;"><div class="progress-inner" style="width:${job.progress}%"></div></div>
        <div class="l2c-log">${job.logs.map(l => `<div>${esc(l)}</div>`).join('') || 'Waiting...'}</div>
        <div class="l2c-row" style="margin-top:12px;">
          ${state.running ? '<button type="button" class="l2c-btn danger" id="btnL2CCancel">Stop Job</button>' : ''}
          ${(!state.running && job.failedChunkIndices && job.failedChunkIndices.length) ? '<button type="button" class="l2c-btn primary" id="btnL2CRetry">Retry Failed Chunks</button>' : ''}
          ${(!state.running && job.questions.length) ? '<button type="button" class="l2c-btn primary" id="btnL2CGoReview">Open Review Queue →</button>' : ''}
        </div>
      </div>
    `;
    const cBtn = document.getElementById('btnL2CCancel');
    if (cBtn) cBtn.onclick = () => { state.cancelled = true; };
    const rBtn = document.getElementById('btnL2CRetry');
    if (rBtn) rBtn.onclick = retryFailedChunks;
    const gBtn = document.getElementById('btnL2CGoReview');
    if (gBtn) gBtn.onclick = () => { state.view = 'review'; render(); };
  }

  function renderInsightsView(host) {
    const job = state.activeJob;
    if (!job) { host.innerHTML = '<div class="l2c-card"><p class="muted">Analyze a lecture first.</p></div>'; return; }
    const passed = job.questions.filter(q => q.validation_status === 'Passed').length;
    const approved = job.questions.filter(q => q.review_status === 'Approved').length;

    host.innerHTML = `
      <div class="l2c-stat-grid">
        <div class="l2c-stat"><div class="v">${esc(job.detectedSubject)}</div><div class="k">Subject</div></div>
        <div class="l2c-stat"><div class="v">${job.questions.length}</div><div class="k">Total Qs</div></div>
        <div class="l2c-stat"><div class="v">${passed}</div><div class="k">Passed Checks</div></div>
        <div class="l2c-stat"><div class="v">${approved}</div><div class="k">Approved</div></div>
      </div>

      <div class="l2c-card">
        <div class="l2c-pill">Chapter: ${esc(job.detectedChapter)}</div>
        <div class="l2c-pill">Source: ${esc(job.sourceKind)}</div>
        <div class="l2c-pill warn">Text-Only Analysis (No Visual Claim)</div>
      </div>

      <div class="l2c-card">
        <h4 style="margin:0 0 10px;">⭐ Teacher-Emphasized Points (Not Fact-Verified Automatically)</h4>
        ${job.emphasizedStatements.length
          ? job.emphasizedStatements.map(e => `<div style="padding:7px 0;border-bottom:1px solid rgba(56,189,248,.12);font-size:13.5px;"><span class="l2c-pill warn">${esc(e.importance)}${e.timestamp ? ' @ ' + esc(e.timestamp) : ''}</span> ${esc(e.statement)}</div>`).join('')
          : '<p class="muted small">No explicit emphasis phrases detected.</p>'}
      </div>

      <div class="l2c-grid">
        <div class="l2c-card">
          <h4 style="margin:0 0 10px;">📐 Formulas</h4>
          ${job.formulas.length ? job.formulas.map(f => `<div style="margin-bottom:8px;font-size:13.5px;"><b>${esc(f.name)}:</b> ${esc(f.formula)} ${f.units ? `<span class="muted">(${esc(f.units)})</span>` : ''}</div>`).join('') : '<p class="muted small">None extracted.</p>'}
        </div>
        <div class="l2c-card">
          <h4 style="margin:0 0 10px;">📖 Definitions</h4>
          ${job.definitions.length ? job.definitions.map(d => `<div style="margin-bottom:8px;font-size:13.5px;"><b>${esc(d.term)}:</b> ${esc(d.definition)}</div>`).join('') : '<p class="muted small">None extracted.</p>'}
        </div>
      </div>

      <div class="l2c-card">
        <h4 style="margin:0 0 10px;">🧮 Numerical Examples</h4>
        ${job.numericalExamples.length ? job.numericalExamples.map(n => `<div style="margin-bottom:10px;font-size:13.5px;"><b>Problem:</b> ${esc(n.problem)}<br><span class="muted">Steps: ${esc(n.solution_steps)} | Ans: ${esc(n.answer)}</span></div>`).join('') : '<p class="muted small">No numerical examples extracted.</p>'}
      </div>
    `;
    bridge().renderMath && bridge().renderMath(host);
  }

  function renderTopicsView(host) {
    const job = state.activeJob;
    if (!job || !job.topics.length) {
      host.innerHTML = '<div class="l2c-card"><p class="muted">No extracted topics yet.</p></div>';
      return;
    }
    host.innerHTML = job.topics.map(t => `
      <div class="l2c-card">
        <h4 style="margin:0 0 8px;color:#7dd3fc;">📌 ${esc(t.topic)}</h4>
        <div style="margin-bottom:8px;">${(t.subtopics || []).map(st => `<span class="l2c-pill">${esc(st)}</span>`).join('')}</div>
        ${(t.revision_points || []).length ? `<ul style="margin:0;padding-left:18px;font-size:13.5px;color:#cbd5e1;">${t.revision_points.map(rp => `<li>${esc(rp)}</li>`).join('')}</ul>` : ''}
      </div>
    `).join('');
  }

  function renderGeneratedView(host) {
    const job = state.activeJob;
    if (!job || !job.questions.length) {
      host.innerHTML = '<div class="l2c-card"><p class="muted">No generated or extracted questions yet.</p></div>';
      return;
    }
    const types = ['ALL', ...new Set(job.questions.map(q => q.question_type))];
    const list = state.filters.genType === 'ALL' ? job.questions : job.questions.filter(q => q.question_type === state.filters.genType);

    host.innerHTML = `
      <div class="l2c-card l2c-row">
        <span class="small muted">Filter Type:</span>
        ${types.map(t => `<button type="button" class="l2c-tab ${state.filters.genType === t ? 'active' : ''}" data-gen-type="${esc(t)}">${esc(t)}</button>`).join('')}
      </div>
      ${list.map((q, idx) => `
        <div class="l2c-card">
          <div>
            <span class="l2c-pill">${esc(q.source_type)}</span>
            <span class="l2c-pill">${esc(q.question_type)}</span>
            <span class="l2c-pill">${esc(q.difficulty)}</span>
            ${q.source_timestamp ? `<span class="l2c-pill">@ ${esc(q.source_timestamp)}</span>` : ''}
          </div>
          <div style="font-weight:600;margin:8px 0;">Q${idx + 1}. ${esc(q.question_text)}</div>
          ${q.options.map(o => `<div class="small" style="padding:3px 0;color:${o.id === q.correct_answer ? '#86efac' : '#cbd5e1'};"><b>${esc(o.id)})</b> ${esc(o.text)}</div>`).join('')}
        </div>
      `).join('')}
    `;
    host.querySelectorAll('[data-gen-type]').forEach(b => {
      b.onclick = () => { state.filters.genType = b.getAttribute('data-gen-type'); render(); };
    });
    bridge().renderMath && bridge().renderMath(host);
  }

  function renderValidationView(host) {
    const job = state.activeJob;
    if (!job || !job.questions.length) {
      host.innerHTML = '<div class="l2c-card"><p class="muted">No questions to validate yet.</p></div>';
      return;
    }
    const passed = job.questions.filter(q => q.validation_status === 'Passed');
    const flagged = job.questions.filter(q => q.validation_status !== 'Passed');

    host.innerHTML = `
      <div class="l2c-stat-grid">
        <div class="l2c-stat"><div class="v" style="color:#4ade80;">${passed.length}</div><div class="k">Passed Checks</div></div>
        <div class="l2c-stat"><div class="v" style="color:#fbbf24;">${flagged.length}</div><div class="k">Needs Human Fix</div></div>
      </div>
      ${job.questions.map((q, i) => `
        <div class="l2c-card">
          <div class="l2c-row" style="justify-content:space-between;">
            <b>Q${i + 1}: ${esc(q.question_text.slice(0, 90))}</b>
            <span class="l2c-pill ${q.validation_status === 'Passed' ? 'ok' : 'warn'}">${esc(q.validation_status)}</span>
          </div>
          ${q.validation_reasons.length
            ? `<ul style="margin:8px 0 0;padding-left:18px;color:#fcd34d;font-size:13px;">${q.validation_reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>`
            : '<div class="small" style="color:#86efac;margin-top:6px;">All automated checks passed. Ready for human approval.</div>'}
        </div>
      `).join('')}
    `;
  }

  function renderReviewView(host) {
    const job = state.activeJob;
    if (!job || !job.questions.length) {
      host.innerHTML = '<div class="l2c-card"><p class="muted">No questions in review queue.</p></div>';
      return;
    }

    host.innerHTML = `
      <div class="l2c-card l2c-row" style="justify-content:space-between;">
        <div class="small muted">Only <b>Approved</b> questions enter the Question Bank and live CBT tests.</div>
        <button type="button" class="l2c-btn success" id="btnApproveAllPassed">✔ Approve All Passed</button>
      </div>
      ${job.questions.map((q, i) => {
        const isEditing = state.editingQuestionId === q.question_id;
        return `
          <div class="l2c-card">
            <div class="l2c-row" style="justify-content:space-between;">
              <div>
                <span class="l2c-pill">${esc(q.source_type)}</span>
                <span class="l2c-pill ${q.review_status === 'Approved' ? 'ok' : q.review_status === 'Rejected' ? 'bad' : 'warn'}">${esc(q.review_status)}</span>
                <span class="l2c-pill">Confidence: ${esc(q.confidence)}</span>
              </div>
              <span class="small muted">${esc(q.subject)} • ${esc(q.topic)}</span>
            </div>

            ${isEditing ? `
              <div style="margin-top:10px;">
                <label class="small muted">Question Text</label>
                <textarea id="editQText" class="l2c-textarea" style="min-height:80px;">${esc(q.question_text)}</textarea>
                ${['A', 'B', 'C', 'D'].map((id, idx) => `
                  <label class="small muted">Option ${id}</label>
                  <input type="text" id="editOpt${id}" value="${esc((q.options[idx] && q.options[idx].text) || '')}">
                `).join('')}
                <div class="l2c-grid">
                  <div>
                    <label class="small muted">Verified Correct Answer</label>
                    <select id="editAns">
                      ${['A', 'B', 'C', 'D'].map(id => `<option value="${id}" ${q.correct_answer === id ? 'selected' : ''}>${id}</option>`).join('')}
                    </select>
                  </div>
                  <div>
                    <label class="small muted">Difficulty</label>
                    <select id="editDiff">
                      ${['Easy', 'Medium', 'Hard'].map(d => `<option value="${d}" ${q.difficulty === d ? 'selected' : ''}>${d}</option>`).join('')}
                    </select>
                  </div>
                </div>
                <label class="small muted">Explanation</label>
                <textarea id="editExp" class="l2c-textarea" style="min-height:70px;">${esc(q.explanation)}</textarea>
                <div class="l2c-row" style="margin-top:10px;">
                  <button type="button" class="l2c-btn primary" data-save-edit="${esc(q.question_id)}">Save Changes</button>
                  <button type="button" class="l2c-btn" id="btnCancelEdit">Cancel</button>
                </div>
              </div>
            ` : `
              <div style="font-weight:600;margin:8px 0;">Q${i + 1}. ${esc(q.question_text)}</div>
              ${q.options.map(o => `<div class="small" style="padding:3px 0;color:${o.id === q.correct_answer ? '#86efac' : '#cbd5e1'};"><b>${esc(o.id)})</b> ${esc(o.text)}</div>`).join('')}
              <div class="small muted" style="margin-top:6px;"><b>Answer:</b> ${esc(q.correct_answer)} | <b>Explanation:</b> ${esc(q.explanation || 'Missing')}</div>
              ${q.validation_reasons.length ? `<div class="small" style="color:#fcd34d;margin-top:6px;">⚠️ ${esc(q.validation_reasons.join(' • '))}</div>` : ''}
              ${state.sourceModalQuestionId === q.question_id ? `<div class="l2c-log" style="margin-top:8px;"><b>Source:</b> ${esc(q.source_reference)} ${q.source_timestamp ? '@ ' + esc(q.source_timestamp) : ''}<br>${esc(q.source_context || 'No excerpt captured.')}</div>` : ''}
              <div class="l2c-row" style="margin-top:10px;">
                <button type="button" class="l2c-btn success" data-act-approve="${esc(q.question_id)}">✔ Approve</button>
                <button type="button" class="l2c-btn" data-act-edit="${esc(q.question_id)}">✏️ Edit</button>
                <button type="button" class="l2c-btn danger" data-act-reject="${esc(q.question_id)}">✖ Reject</button>
                <button type="button" class="l2c-btn" data-act-regen="${esc(q.question_id)}">🔄 Regenerate</button>
                <button type="button" class="l2c-btn" data-act-src="${esc(q.question_id)}">📄 Source</button>
              </div>
            `}
          </div>
        `;
      }).join('')}
    `;

    const allBtn = document.getElementById('btnApproveAllPassed');
    if (allBtn) {
      allBtn.onclick = () => {
        job.questions.filter(q => q.validation_status === 'Passed' && q.correct_answer !== 'PENDING').forEach(q => approveQuestion(q.question_id));
      };
    }

    host.querySelectorAll('[data-act-approve]').forEach(b => b.onclick = () => approveQuestion(b.getAttribute('data-act-approve')));
    host.querySelectorAll('[data-act-reject]').forEach(b => b.onclick = () => rejectQuestion(b.getAttribute('data-act-reject')));
    host.querySelectorAll('[data-act-regen]').forEach(b => b.onclick = () => regenerateQuestion(b.getAttribute('data-act-regen')));
    host.querySelectorAll('[data-act-edit]').forEach(b => b.onclick = () => { state.editingQuestionId = b.getAttribute('data-act-edit'); render(); });
    host.querySelectorAll('[data-act-src]').forEach(b => b.onclick = () => {
      const id = b.getAttribute('data-act-src');
      state.sourceModalQuestionId = state.sourceModalQuestionId === id ? null : id;
      render();
    });

    const cancelEdit = document.getElementById('btnCancelEdit');
    if (cancelEdit) cancelEdit.onclick = () => { state.editingQuestionId = null; render(); };

    host.querySelectorAll('[data-save-edit]').forEach(b => {
      b.onclick = () => {
        const q = job.questions.find(x => x.question_id === b.getAttribute('data-save-edit'));
        if (!q) return;
        q.question_text = document.getElementById('editQText').value.trim();
        q.options = ['A', 'B', 'C', 'D'].map(id => ({ id, text: document.getElementById('editOpt' + id).value.trim() }));
        q.correct_answer = document.getElementById('editAns').value;
        q.difficulty = document.getElementById('editDiff').value;
        q.explanation = document.getElementById('editExp').value.trim();
        const reval = eng().validateQuestionItem(q, new Set(), { subject: q.subject, chapter: q.chapter, sourceReference: q.source_reference });
        Object.assign(q, reval, { question_id: q.question_id });
        state.editingQuestionId = null;
        saveStorage();
        render();
      };
    });

    bridge().renderMath && bridge().renderMath(host);
  }

  function getFilteredBank() {
    return state.approvedBank.filter(q => {
      if (state.filters.subject !== 'ALL' && q.subject !== state.filters.subject) return false;
      if (state.filters.chapter !== 'ALL' && q.chapter !== state.filters.chapter) return false;
      if (state.filters.difficulty !== 'ALL' && q.difficulty !== state.filters.difficulty) return false;
      if (state.filters.sourceType !== 'ALL' && q.source_type !== state.filters.sourceType) return false;
      return true;
    });
  }

  function renderBankView(host) {
    const subjects = ['ALL', ...new Set(state.approvedBank.map(q => q.subject))];
    const chapters = ['ALL', ...new Set(state.approvedBank.map(q => q.chapter))];
    const filtered = getFilteredBank();

    host.innerHTML = `
      <div class="l2c-card">
        <div class="l2c-grid">
          <div>
            <label class="small muted">Subject</label>
            <select id="bankFSub">${subjects.map(s => `<option value="${esc(s)}" ${state.filters.subject === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
          </div>
          <div>
            <label class="small muted">Chapter</label>
            <select id="bankFChap">${chapters.map(c => `<option value="${esc(c)}" ${state.filters.chapter === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
          </div>
          <div>
            <label class="small muted">Difficulty</label>
            <select id="bankFDiff">${['ALL', 'Easy', 'Medium', 'Hard'].map(d => `<option value="${d}" ${state.filters.difficulty === d ? 'selected' : ''}>${d}</option>`).join('')}</select>
          </div>
          <div>
            <label class="small muted">Source Type</label>
            <select id="bankFSrc">${['ALL', 'Extracted', 'AI-generated'].map(s => `<option value="${s}" ${state.filters.sourceType === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
          </div>
        </div>
        <div class="l2c-row" style="margin-top:10px;">
          <button type="button" class="l2c-btn" id="btnBankSelAll">Select All (${filtered.length})</button>
          <button type="button" class="l2c-btn" id="btnBankSelClear">Clear Selection</button>
          <button type="button" class="l2c-btn primary" id="btnBankToCbt">Create CBT (${state.selectedBankIds.size} selected) →</button>
        </div>
      </div>

      ${filtered.length ? filtered.map(q => `
        <div class="l2c-card">
          <div class="l2c-row" style="justify-content:space-between;">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:700;">
              <input type="checkbox" data-bank-chk="${esc(q.question_id)}" ${state.selectedBankIds.has(q.question_id) ? 'checked' : ''} style="width:auto;margin:0;">
              <span>${esc(q.subject)} • ${esc(q.chapter)}</span>
            </label>
            <div>
              <span class="l2c-pill">${esc(q.source_type)}</span>
              <span class="l2c-pill">${esc(q.difficulty)}</span>
              <button type="button" class="l2c-btn danger" style="padding:4px 9px;min-height:28px;" data-bank-del="${esc(q.question_id)}">Remove</button>
            </div>
          </div>
          <div style="margin-top:8px;font-size:14px;">${esc(q.question_text)}</div>
          <div class="small muted" style="margin-top:4px;">Source: ${esc(q.source_reference)} ${q.source_timestamp ? '@ ' + esc(q.source_timestamp) : ''}</div>
        </div>
      `).join('') : '<div class="l2c-card"><p class="muted">No approved questions match the current filters.</p></div>'}
    `;

    document.getElementById('bankFSub').onchange = e => { state.filters.subject = e.target.value; render(); };
    document.getElementById('bankFChap').onchange = e => { state.filters.chapter = e.target.value; render(); };
    document.getElementById('bankFDiff').onchange = e => { state.filters.difficulty = e.target.value; render(); };
    document.getElementById('bankFSrc').onchange = e => { state.filters.sourceType = e.target.value; render(); };

    document.getElementById('btnBankSelAll').onclick = () => { filtered.forEach(q => state.selectedBankIds.add(q.question_id)); render(); };
    document.getElementById('btnBankSelClear').onclick = () => { state.selectedBankIds.clear(); render(); };
    document.getElementById('btnBankToCbt').onclick = () => { state.view = 'cbt'; render(); };

    host.querySelectorAll('[data-bank-chk]').forEach(chk => {
      chk.onchange = () => {
        const id = chk.getAttribute('data-bank-chk');
        if (chk.checked) state.selectedBankIds.add(id);
        else state.selectedBankIds.delete(id);
        render();
      };
    });
    host.querySelectorAll('[data-bank-del]').forEach(btn => {
      btn.onclick = () => {
        const id = btn.getAttribute('data-bank-del');
        state.approvedBank = state.approvedBank.filter(q => q.question_id !== id);
        state.selectedBankIds.delete(id);
        saveStorage();
        render();
      };
    });
  }

  function renderCbtView(host) {
    const selected = state.approvedBank.filter(q => state.selectedBankIds.has(q.question_id));
    const userInfo = bridge().getCurrentUser ? bridge().getCurrentUser() : {};
    const isTeacher = userInfo.role === 'teacher' && !userInfo.isStudentPreview;

    host.innerHTML = `
      <div class="l2c-card">
        <h3 style="margin:0 0 8px;">🎯 Launch or Publish CBT Test</h3>
        <p class="muted small" style="margin:0 0 14px;">Uses the existing Ambition CBT exam engine (timer, palette, +5/-1 scoring, weak-topic analytics). Answers stay hidden until submission.</p>
        <div class="l2c-pill ok">Selected Approved Questions: ${selected.length}</div>
        <div class="l2c-grid" style="margin-top:10px;">
          <div>
            <label class="small muted">CBT Test Title</label>
            <input type="text" id="l2cTestTitle" value="${esc(state.activeJob ? (state.activeJob.detectedSubject + ' • ' + state.activeJob.detectedChapter) : 'Lecture2CBT Practice Test')}">
          </div>
          <div>
            <label class="small muted">Subject</label>
            <input type="text" id="l2cTestSubject" value="${esc(selected[0]?.subject || 'General')}">
          </div>
          <div>
            <label class="small muted">Timer Mode</label>
            <select id="l2cTimerMode">
              <option value="timer">Countdown Timer</option>
              <option value="stopwatch">Stopwatch</option>
            </select>
          </div>
          <div>
            <label class="small muted">Duration (Minutes)</label>
            <input type="number" id="l2cTimerMins" min="1" max="180" value="${Math.max(5, selected.length * 2)}">
          </div>
        </div>

        <div class="l2c-row" style="margin-top:14px;">
          <button type="button" class="l2c-btn primary" id="btnL2CLaunchCbt" ${selected.length ? '' : 'disabled'}>▶ Start CBT Now</button>
          <button type="button" class="l2c-btn" id="btnL2CSaveIdb" ${selected.length ? '' : 'disabled'}>💾 Save to Local Bank</button>
          ${isTeacher ? `<button type="button" class="l2c-btn success" id="btnL2CPublishTeacher" ${selected.length ? '' : 'disabled'}>📤 Assign to Students (Firestore)</button>` : ''}
        </div>
      </div>
    `;

    const buildLegacy = () => selected.map(q => eng().toLegacyCbtQuestion(q));

    const launchBtn = document.getElementById('btnL2CLaunchCbt');
    if (launchBtn) {
      launchBtn.onclick = () => {
        if (!selected.length) return;
        bridge().launchTest({
          name: document.getElementById('l2cTestTitle').value.trim() || 'Lecture2CBT Test',
          questions: buildLegacy(),
          timerMode: document.getElementById('l2cTimerMode').value,
          timerMins: parseInt(document.getElementById('l2cTimerMins').value, 10) || 15,
          type: 'self',
          subject: document.getElementById('l2cTestSubject').value.trim() || 'General'
        });
      };
    }

    const idbBtn = document.getElementById('btnL2CSaveIdb');
    if (idbBtn) {
      idbBtn.onclick = async () => {
        if (!selected.length || !bridge().IDB) return;
        const name = document.getElementById('l2cTestTitle').value.trim() || 'Lecture2CBT Bank';
        const subject = document.getElementById('l2cTestSubject').value.trim() || 'General';
        await bridge().IDB.put({
          id: 'l2c_bank_' + Date.now(),
          name,
          category: 'notes',
          questions: buildLegacy(),
          subject,
          created: Date.now()
        });
        bridge().dialog && bridge().dialog({ title: 'Saved', message: `${selected.length} approved questions saved to your existing Notes Question Banks.` });
      };
    }

    const pubBtn = document.getElementById('btnL2CPublishTeacher');
    if (pubBtn) {
      pubBtn.onclick = () => {
        if (!selected.length || !bridge().saveTeacherTest) return;
        const name = document.getElementById('l2cTestTitle').value.trim() || 'Lecture2CBT Test';
        const subject = document.getElementById('l2cTestSubject').value.trim() || 'General';
        const mins = parseInt(document.getElementById('l2cTimerMins').value, 10) || 15;
        bridge().saveTeacherTest(buildLegacy(), name, subject, mins);
      };
    }
  }

  function render() {
    renderNav();
    const host = document.getElementById('l2cViewBody');
    if (!host) return;
    if (state.view === 'import') renderImportView(host);
    else if (state.view === 'progress') renderProgressView(host);
    else if (state.view === 'insights') renderInsightsView(host);
    else if (state.view === 'topics') renderTopicsView(host);
    else if (state.view === 'generation') renderGeneratedView(host);
    else if (state.view === 'validation') renderValidationView(host);
    else if (state.view === 'review') renderReviewView(host);
    else if (state.view === 'bank') renderBankView(host);
    else if (state.view === 'cbt') renderCbtView(host);
  }

  window.openLecture2CBTStudio = function () {
    injectStyles();
    loadStorage();
    bridge().showScreen && bridge().showScreen('screen-l2c');
    render();
  };
})();
