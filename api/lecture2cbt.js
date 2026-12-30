'use strict';

const engine = require('../lib/lecture2cbt-engine');

const MAX_CHUNK_CHARS = 18000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_PER_MIN = 15;
const DAILY_QUOTA_PER_IP = 120;

const minuteBuckets = new Map();
const dailyBuckets = new Map();
const chunkCache = new Map();
let cachedGeminiModels = null;

function enforceLimits(ip) {
  const now = Date.now();
  const key = String(ip || 'unknown').split(',')[0].trim();

  const m = minuteBuckets.get(key) || { count: 0, resetAt: now + RATE_WINDOW_MS };
  if (now > m.resetAt) {
    m.count = 0;
    m.resetAt = now + RATE_WINDOW_MS;
  }
  m.count += 1;
  minuteBuckets.set(key, m);
  if (m.count > RATE_MAX_PER_MIN) {
    return { ok: false, status: 429, code: 'RATE_LIMITED', message: 'Rate limit exceeded. Wait 60 seconds and retry.' };
  }

  const dayKey = key + ':' + new Date().toISOString().slice(0, 10);
  const dCount = (dailyBuckets.get(dayKey) || 0) + 1;
  dailyBuckets.set(dayKey, dCount);
  if (dCount > DAILY_QUOTA_PER_IP) {
    return { ok: false, status: 429, code: 'DAILY_QUOTA_EXCEEDED', message: 'Daily Lecture2CBT processing quota reached.' };
  }
  return { ok: true };
}

async function getLiveGeminiModels(apiKey) {
  if (cachedGeminiModels && cachedGeminiModels.length) return cachedGeminiModels;
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) return [];
    const data = await r.json();
    const valid = (data.models || [])
      .filter(m => m && m.name && Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent') &&
        /gemini/i.test(m.name) &&
        !/embedding|imagen|aqa|tts|audio|robotics|computer-use|veo|learnlm/i.test(m.name))
      .map(m => m.name.replace(/^models\//, ''))
      .sort((a, b) => {
        const rank = n => (/gemini-2\.5-flash/i.test(n) ? 1 : /flash/i.test(n) ? 2 : /pro/i.test(n) ? 3 : 4);
        return rank(a) - rank(b);
      });
    if (valid.length) cachedGeminiModels = valid.slice(0, 4);
    return cachedGeminiModels || [];
  } catch (_) {
    return [];
  }
}

async function callGeminiProvider(apiKey, systemPrompt, userPrompt) {
  const discovered = await getLiveGeminiModels(apiKey);
  const models = discovered.length ? discovered : ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];
  const errors = [];

  for (const model of models) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: { temperature: 0.2, maxOutputTokens: 8192, responseMimeType: 'application/json' }
          }),
          signal: AbortSignal.timeout(38000)
        }
      );
      const data = await r.json().catch(() => ({}));
      if (r.ok) {
        const text = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
        if (text) return { ok: true, provider: `gemini:${model}`, text };
        errors.push(`${model}:empty`);
        continue;
      }
      errors.push(`${model}:${r.status}`);
      if (r.status === 401 || r.status === 403) break;
    } catch (e) {
      errors.push(`${model}:${e.name === 'AbortError' ? 'timeout' : 'neterr'}`);
    }
  }
  return { ok: false, errors };
}

async function callGroqProvider(groqKey, systemPrompt, userPrompt) {
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groqKey}` },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        temperature: 0.2,
        max_tokens: 6144,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      }),
      signal: AbortSignal.timeout(28000)
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok && data.choices?.[0]?.message?.content) {
      return { ok: true, provider: 'groq:llama-3.3-70b-versatile', text: data.choices[0].message.content.trim() };
    }
    return { ok: false, errors: [`groq:${r.status}`] };
  } catch (e) {
    return { ok: false, errors: [`groq:${e.name === 'AbortError' ? 'timeout' : 'neterr'}`] };
  }
}

async function runModularAI(systemPrompt, userPrompt) {
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  if (!geminiKey && !groqKey) {
    return { ok: false, status: 500, code: 'NO_KEY', message: 'Add GEMINI_API_KEY or GROQ_API_KEY in Vercel Environment Variables.' };
  }

  const allErrors = [];
  if (geminiKey) {
    const g = await callGeminiProvider(geminiKey, systemPrompt, userPrompt);
    if (g.ok) return g;
    allErrors.push(...(g.errors || []));
  }
  if (groqKey) {
    const q = await callGroqProvider(groqKey, systemPrompt, userPrompt);
    if (q.ok) return q;
    allErrors.push(...(q.errors || []));
  }
  return { ok: false, status: 502, code: 'AI_UNAVAILABLE', message: allErrors.slice(0, 4).join(' | ') || 'AI providers unavailable.' };
}

async function fetchAuthorizedYouTube(videoId) {
  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  let title = null;
  let author = null;
  let transcript = '';
  let transcriptAvailable = false;

  try {
    const oRes = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (oRes.ok) {
      const meta = await oRes.json();
      title = meta.title || null;
      author = meta.author_name || null;
    }
  } catch (_) {}

  // Use authorized public caption library ONLY if installed in deployment; never bypass restrictions.
  try {
    const ytMod = require('youtube-transcript');
    const YoutubeTranscript = ytMod.YoutubeTranscript || ytMod.default || ytMod;
    if (YoutubeTranscript && typeof YoutubeTranscript.fetchTranscript === 'function') {
      const items = await YoutubeTranscript.fetchTranscript(videoId);
      if (Array.isArray(items) && items.length > 0) {
        transcript = items.map(it => {
          const sec = Math.floor((Number(it.offset) || 0) / 1000);
          const mm = String(Math.floor(sec / 60)).padStart(2, '0');
          const ss = String(sec % 60).padStart(2, '0');
          return `[${mm}:${ss}] ${String(it.text || '').trim()}`;
        }).join('\n');
        transcriptAvailable = transcript.trim().length > 0;
      }
    }
  } catch (_) {
    transcriptAvailable = false;
  }

  return { videoId, watchUrl, title, author, transcript, transcriptAvailable };
}

function safeParseJsonObject(raw) {
  const cleaned = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    const s = cleaned.indexOf('{');
    const e = cleaned.lastIndexOf('}');
    if (s >= 0 && e > s) {
      try { return JSON.parse(cleaned.slice(s, e + 1)); } catch (__) {}
    }
    return null;
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== 'POST') {
    res.statusCode = 405;
    return res.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED', message: 'POST only' }));
  }

  const limit = enforceLimits(req.headers['x-forwarded-for'] || req.socket?.remoteAddress);
  if (!limit.ok) {
    res.statusCode = limit.status;
    return res.end(JSON.stringify({ error: limit.code, message: limit.message }));
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'INVALID_JSON', message: 'Request body must be valid JSON.' }));
    }
  }
  body = body || {};
  const action = String(body.action || 'analyze_chunk');

  // ACTION 1: Authorized YouTube metadata & transcript check
  if (action === 'fetch_youtube') {
    const vid = engine.parseYouTubeVideoId(body.youtubeUrl);
    if (!vid) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'INVALID_YOUTUBE_URL', message: 'Please enter a valid YouTube URL.' }));
    }
    const meta = await fetchAuthorizedYouTube(vid);
    res.statusCode = 200;
    return res.end(JSON.stringify({
      ...meta,
      message: meta.transcriptAvailable
        ? 'Public transcript retrieved.'
        : 'Public captions/transcript could not be retrieved automatically. Paste the transcript or upload an SRT/VTT/TXT file to continue.'
    }));
  }

  // ACTION 2: Regenerate a single question during human review
  if (action === 'regenerate_question') {
    const sourceContext = String(body.sourceContext || '').trim().slice(0, 6000);
    const prevQ = String(body.previousQuestion || '').trim().slice(0, 1000);
    const subject = String(body.subject || 'General').slice(0, 60);
    const chapter = String(body.chapter || 'General').slice(0, 100);
    if (!sourceContext && !prevQ) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'MISSING_CONTEXT', message: 'Source context required to regenerate question.' }));
    }

    const sys = [
      'You are an educational CBT assessment specialist.',
      'Regenerate ONE unambiguous, factually grounded 4-option MCQ from the provided source context.',
      'Never invent facts outside the context. If uncertain, set correct_answer to "PENDING".',
      'Return strictly JSON: {"question":{"question_text":"","topic":"","subtopic":"","question_type":"Conceptual MCQ","options":[{"id":"A","text":""},{"id":"B","text":""},{"id":"C","text":""},{"id":"D","text":""}],"correct_answer":"A","explanation":"","difficulty":"Medium","importance":"Important","source_type":"AI-generated","source_timestamp":"","source_context":""}}'
    ].join(' ');
    const usr = `Subject: ${subject}\nChapter: ${chapter}\nPrevious question to replace: ${prevQ}\nSource context:\n${sourceContext}`;

    const aiRes = await runModularAI(sys, usr);
    if (!aiRes.ok) {
      res.statusCode = aiRes.status || 502;
      return res.end(JSON.stringify({ error: aiRes.code, message: aiRes.message }));
    }
    const parsed = safeParseJsonObject(aiRes.text);
    if (!parsed || !parsed.question) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ error: 'PARSE_ERROR', message: 'AI returned invalid JSON for regenerated question.' }));
    }
    const validated = engine.validateQuestionItem(
      { ...parsed.question, subject, chapter, source_reference: body.sourceReference || '' },
      new Set(),
      { subject, chapter, sourceText: sourceContext, sourceReference: body.sourceReference || '' }
    );
    res.statusCode = 200;
    return res.end(JSON.stringify({ provider: aiRes.provider, question: validated }));
  }

  // ACTION 3: Analyze transcript chunk (Lecture Mode or Question Practice Mode)
  if (action === 'analyze_chunk') {
    const mode = body.mode === 'practice' ? 'practice' : 'lecture';
    const exam = String(body.exam || 'CUET').slice(0, 40);
    const subjectHint = String(body.subject || 'Auto-detect').slice(0, 80);
    const chapterHint = String(body.chapter || 'Auto-detect').slice(0, 120);
    const sourceReference = String(body.sourceReference || 'Provided Transcript').slice(0, 240);
    const questionTypes = Array.isArray(body.questionTypes) && body.questionTypes.length
      ? body.questionTypes.slice(0, 7).map(String)
      : ['Conceptual MCQ', 'Numerical MCQ', 'Formula-based MCQ', 'Application-based MCQ', 'Assertion and Reason', 'Statement-based'];

    const chunkText = String(body.chunkText || '').trim();
    if (!chunkText) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'EMPTY_TRANSCRIPT', message: 'Transcript chunk is empty.' }));
    }
    if (chunkText.length > MAX_CHUNK_CHARS) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'CHUNK_TOO_LARGE', message: `Chunk exceeds ${MAX_CHUNK_CHARS} characters.` }));
    }

    const cacheKey = engine.hashContent(`${mode}|${exam}|${subjectHint}|${chapterHint}|${questionTypes.join(',')}|${chunkText}`);
    if (!body.forceRetry && chunkCache.has(cacheKey)) {
      res.statusCode = 200;
      return res.end(JSON.stringify({ cached: true, ...chunkCache.get(cacheKey) }));
    }

    const emphasized = engine.detectEmphasizedStatements(chunkText);

    const sys = [
      'You are an educational CBT intelligence engine for Ambition CBT Mode.',
      'Analyze ONLY the provided transcript text. Do NOT claim visual analysis or invent facts/timestamps not present.',
      'Wrap math formulas in LaTeX $...$ with JSON-escaped backslashes (\\\\frac).',
      mode === 'practice'
        ? 'QUESTION PRACTICE MODE: Extract original questions discussed by the teacher verbatim where possible with source_type="Extracted", preserving teacher solving method and formula. Do NOT invent missing options or answers—use "PENDING" if uncertain. Optionally include distinct variations labeled source_type="AI-generated".'
        : 'LECTURE MODE: Identify subject, chapter, topics, subtopics, definitions, formulas, numerical examples, concept comparisons, and revision points. Generate exam-ready questions across the requested question types with source_type="AI-generated".',
      'Return strictly valid JSON with schema:',
      '{"detected_subject":"","detected_chapter":"","topics":[{"topic":"","subtopics":[""],"revision_points":[""]}],"definitions":[{"term":"","definition":"","timestamp":""}],"formulas":[{"name":"","formula":"","units":"","timestamp":""}],"numerical_examples":[{"problem":"","solution_steps":"","answer":"","timestamp":""}],"questions":[{"question_text":"","subject":"","chapter":"","topic":"","subtopic":"","question_type":"","options":[{"id":"A","text":""},{"id":"B","text":""},{"id":"C","text":""},{"id":"D","text":""}],"correct_answer":"A","explanation":"","difficulty":"Medium","importance":"Important","source_type":"AI-generated","source_timestamp":"","source_context":""}]}'
    ].join(' ');

    const usr = [
      `Exam: ${exam}`,
      `Subject hint: ${subjectHint}`,
      `Chapter hint: ${chapterHint}`,
      `Requested Question Types: ${questionTypes.join(', ')}`,
      `Transcript Chunk (${body.chunkIndex || 1}/${body.totalChunks || 1}):`,
      chunkText
    ].join('\n');

    const aiRes = await runModularAI(sys, usr);
    if (!aiRes.ok) {
      res.statusCode = aiRes.status || 502;
      return res.end(JSON.stringify({ error: aiRes.code, message: aiRes.message }));
    }

    const parsed = safeParseJsonObject(aiRes.text);
    if (!parsed) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ error: 'PARSE_ERROR', message: 'Model returned malformed JSON. Retry this chunk.' }));
    }

    const resolvedSubject = (parsed.detected_subject && parsed.detected_subject !== 'Auto-detect')
      ? parsed.detected_subject
      : (subjectHint === 'Auto-detect' ? 'General' : subjectHint);
    const resolvedChapter = (parsed.detected_chapter && parsed.detected_chapter !== 'Auto-detect')
      ? parsed.detected_chapter
      : (chapterHint === 'Auto-detect' ? 'General' : chapterHint);

    const seen = new Set();
    const questions = (Array.isArray(parsed.questions) ? parsed.questions : []).map(q => {
      const validated = engine.validateQuestionItem(
        {
          ...q,
          subject: q.subject || resolvedSubject,
          chapter: q.chapter || resolvedChapter,
          source_type: mode === 'practice' ? (q.source_type === 'AI-generated' ? 'AI-generated' : 'Extracted') : 'AI-generated',
          source_reference: sourceReference
        },
        seen,
        {
          subject: resolvedSubject,
          chapter: resolvedChapter,
          sourceReference,
          sourceText: chunkText,
          requireTimestamp: mode === 'practice'
        }
      );
      const fp = engine.fingerprintQuestion(validated.question_text);
      if (fp) seen.add(fp);
      return validated;
    });

    const result = {
      provider: aiRes.provider,
      analysisScope: 'text_only',
      detectedSubject: resolvedSubject,
      detectedChapter: resolvedChapter,
      topics: Array.isArray(parsed.topics) ? parsed.topics : [],
      definitions: Array.isArray(parsed.definitions) ? parsed.definitions : [],
      formulas: Array.isArray(parsed.formulas) ? parsed.formulas : [],
      numericalExamples: Array.isArray(parsed.numerical_examples) ? parsed.numerical_examples : [],
      emphasizedStatements: emphasized,
      questions
    };

    chunkCache.set(cacheKey, result);
    res.statusCode = 200;
    return res.end(JSON.stringify(result));
  }

  res.statusCode = 400;
  return res.end(JSON.stringify({ error: 'UNKNOWN_ACTION', message: `Unsupported action: ${action}` }));
};

module.exports.config = { maxDuration: 60 };
