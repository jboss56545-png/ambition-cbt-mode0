'use strict';

const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_PER_MIN = 40;
const rateBuckets = new Map();
let cachedGeminiModels = null;

function checkRateLimit(ip) {
  const now = Date.now();
  const key = String(ip || 'local').split(',')[0].trim();
  const entry = rateBuckets.get(key) || { count: 0, resetAt: now + RATE_WINDOW_MS };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + RATE_WINDOW_MS;
  }
  entry.count += 1;
  rateBuckets.set(key, entry);
  return entry.count <= RATE_MAX_PER_MIN;
}

function parseYouTubeVideoId(url) {
  if (!url || typeof url !== 'string') return null;
  const patterns = [
    /(?:youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
    /(?:youtube\.com\/watch\?.*v=)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
    /(?:youtube\.com\/live\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
    /(?:youtube\.com\/embed\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
    /(?:youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i
  ];
  for (const re of patterns) {
    const m = url.trim().match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

function cleanSubtitles(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !/^WEBVTT/i.test(l) && !/^\d+$/.test(l) && !/-->/.test(l))
    .map(l => l.replace(/<[^>]+>/g, '').trim())
    .join(' ');
}

function splitFullTranscriptIntoChunks(fullText, chunkSize = 12000, overlap = 350) {
  const text = String(fullText || '').replace(/\s+/g, ' ').trim();
  if (!text) return [];
  if (text.length <= chunkSize) return [text];

  const chunks = [];
  let start = 0;
  const maxChunks = 25;

  while (start < text.length && chunks.length < maxChunks) {
    let end = Math.min(start + chunkSize, text.length);
    if (end < text.length) {
      const slice = text.slice(start, end);
      const breakPos = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('। '));
      if (breakPos > chunkSize * 0.6) end = start + breakPos + 1;
    }
    const piece = text.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1000);
  }
  return chunks;
}

async function fetchVideoMeta(videoId) {
  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  let title = 'YouTube Lecture';
  let author = '';
  try {
    const r = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`, {
      signal: AbortSignal.timeout(7000)
    });
    if (r.ok) {
      const d = await r.json();
      title = d.title || title;
      author = d.author_name || '';
    }
  } catch (_) {}
  return { videoId, watchUrl, title, author };
}

async function fetchAutoTranscript(videoId) {
  const supaKey = (process.env.SUPADATA_API_KEY || '').trim();
  if (supaKey) {
    try {
      const r = await fetch(`https://api.supadata.ai/v1/youtube/transcript?videoId=${encodeURIComponent(videoId)}&text=true`, {
        headers: { 'x-api-key': supaKey },
        signal: AbortSignal.timeout(15000)
      });
      if (r.ok) {
        const data = await r.json();
        const content = typeof data.content === 'string'
          ? data.content
          : Array.isArray(data.content) ? data.content.map(c => c.text || '').join(' ') : '';
        if (content.trim().length > 80) {
          return { ok: true, source: 'supadata_api', text: content.trim() };
        }
      }
    } catch (_) {}
  }

  try {
    const ytMod = require('youtube-transcript');
    const YoutubeTranscript = ytMod.YoutubeTranscript || ytMod.default || ytMod;
    if (YoutubeTranscript && typeof YoutubeTranscript.fetchTranscript === 'function') {
      const items = await YoutubeTranscript.fetchTranscript(videoId);
      if (Array.isArray(items) && items.length > 0) {
        const text = items.map(it => String(it.text || '').trim()).filter(Boolean).join(' ');
        if (text.length > 80) {
          return { ok: true, source: 'youtube_transcript_free', text };
        }
      }
    }
  } catch (_) {}

  return { ok: false, source: 'none', text: '' };
}

async function getLiveGeminiModels(apiKey) {
  if (cachedGeminiModels && cachedGeminiModels.length) return cachedGeminiModels;
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(7000)
    });
    if (!r.ok) return [];
    const data = await r.json();
    const valid = (data.models || [])
      .filter(m => m && m.name && Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent') &&
        /gemini/i.test(m.name) &&
        !/embedding|imagen|image|aqa|tts|audio|robotics|computer-use|veo|learnlm|live|vision/i.test(m.name))
      .map(m => m.name.replace(/^models\//, ''))
      .sort((a, b) => {
        const score = n => {
          if (/gemini-3.*flash/i.test(n) && !/lite/i.test(n)) return 1;
          if (/gemini-3.*flash/i.test(n)) return 2;
          if (/gemini-2\.5-flash/i.test(n) && !/lite/i.test(n)) return 3;
          if (/flash/i.test(n)) return 4;
          if (/pro/i.test(n)) return 5;
          return 6;
        };
        return score(a) - score(b);
      });
    if (valid.length) cachedGeminiModels = valid.slice(0, 6);
    return cachedGeminiModels || [];
  } catch (_) {
    return [];
  }
}

async function callAI(systemPrompt, userPrompt) {
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  if (!geminiKey && !groqKey) {
    return { ok: false, status: 500, code: 'NO_KEY', message: 'Add GEMINI_API_KEY or GROQ_API_KEY in Vercel.' };
  }

  const errors = [];
  if (geminiKey) {
    const live = await getLiveGeminiModels(geminiKey);
    const models = live.length ? live : ['gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-2.0-flash'];
    for (const model of models) {
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: { temperature: 0.1, maxOutputTokens: 8192, responseMimeType: 'application/json' }
          }),
          signal: AbortSignal.timeout(40000)
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok) {
          const text = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
          if (text) return { ok: true, provider: `gemini:${model}`, text };
        }
        errors.push(`${model}:${r.status}`);
        if (r.status === 401 || r.status === 403) break;
      } catch (e) {
        errors.push(`${model}:${e.name === 'AbortError' ? 'timeout' : 'err'}`);
      }
    }
  }

  if (groqKey) {
    try {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groqKey}` },
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          temperature: 0.1,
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
        return { ok: true, provider: 'groq:llama-3.3-70b', text: data.choices[0].message.content.trim() };
      }
      errors.push(`groq:${r.status}`);
    } catch (_) {
      errors.push('groq:err');
    }
  }

  return { ok: false, status: 502, code: 'AI_UNAVAILABLE', message: errors.slice(0, 4).join(' | ') || 'AI busy, retry.' };
}

function normalizeAndShuffle(rawQuestions) {
  const seen = new Set();
  const out = [];
  for (const item of (Array.isArray(rawQuestions) ? rawQuestions : [])) {
    if (!item || !item.q || !Array.isArray(item.options)) continue;
    const qText = String(item.q).trim();
    const fp = qText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 65);
    if (!fp || seen.has(fp)) continue;

    const cleanOpts = [];
    const optSeen = new Set();
    for (const o of item.options) {
      const c = String(o || '').trim().replace(/^[\(\[]?[A-Da-d][\)\].:-]\s*/, '');
      if (c && !optSeen.has(c.toLowerCase())) {
        optSeen.add(c.toLowerCase());
        cleanOpts.push(c);
      }
    }
    if (cleanOpts.length < 4) continue;
    const opts = cleanOpts.slice(0, 4);
    const correctIdx = (typeof item.ans === 'number' && item.ans >= 0 && item.ans < 4) ? item.ans : 0;
    const correctText = opts[correctIdx];

    for (let i = opts.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [opts[i], opts[j]] = [opts[j], opts[i]];
    }
    const newAns = opts.indexOf(correctText);

    seen.add(fp);
    out.push({
      q: qText,
      options: opts,
      ans: newAns >= 0 ? newAns : 0,
      topic: String(item.topic || 'Lecture Question').trim(),
      diff: ['easy', 'medium', 'hard'].includes(String(item.diff || '').toLowerCase())
        ? String(item.diff).toLowerCase()
        : 'medium',
      explain: String(item.explain || 'As solved/taught in the video lecture.').trim()
    });
  }
  return out;
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'POST') { res.statusCode = 405; return res.end(JSON.stringify({ error: 'POST only' })); }

  if (!checkRateLimit(req.headers['x-forwarded-for'] || req.socket?.remoteAddress)) {
    res.statusCode = 429;
    return res.end(JSON.stringify({ error: 'RATE_LIMITED', message: 'Thoda ruko, 1 minute baad try karo.' }));
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) {
      res.statusCode = 400; return res.end(JSON.stringify({ error: 'INVALID_JSON' }));
    }
  }
  body = body || {};
  const action = String(body.action || 'init');

  // STEP 1: Fetch FULL transcript & split into complete sequential chunks
  if (action === 'init') {
    const youtubeUrl = String(body.youtubeUrl || '').trim();
    const manualTranscript = cleanSubtitles(body.manualTranscript || '');
    let videoMeta = null;
    let fullText = manualTranscript;
    let transcriptSource = manualTranscript ? 'manual_input' : 'none';

    if (youtubeUrl) {
      const vid = parseYouTubeVideoId(youtubeUrl);
      if (!vid) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: 'INVALID_YOUTUBE_URL', message: 'Valid YouTube link daalo (youtu.be, watch, ya /live/).' }));
      }
      videoMeta = await fetchVideoMeta(vid);

      if (!fullText) {
        const auto = await fetchAutoTranscript(vid);
        if (auto.ok) {
          fullText = auto.text;
          transcriptSource = auto.source;
        } else {
          res.statusCode = 422;
          return res.end(JSON.stringify({
            error: 'TRANSCRIPT_UNAVAILABLE',
            videoMeta,
            message: 'Is video ke public captions auto-fetch nahi ho paaye. Strict video extraction ke liye transcript paste karo ya .txt/.srt file upload karo.'
          }));
        }
      }
    }

    if (!fullText) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'EMPTY_INPUT', message: 'YouTube link ya transcript daalo.' }));
    }

    const chunks = splitFullTranscriptIntoChunks(fullText, 12000, 350);
    res.statusCode = 200;
    return res.end(JSON.stringify({
      videoMeta,
      transcriptSource,
      totalChars: fullText.length,
      chunks
    }));
  }

  // STEP 2: Strict extraction on a single chunk (Zero invented questions)
  if (action === 'extract_chunk') {
    const mode = body.mode === 'lecture' ? 'lecture' : 'practice';
    const exam = String(body.exam || 'CUET UG').slice(0, 40);
    const title = String(body.title || '').slice(0, 200);
    const chunkText = String(body.chunkText || '').trim();
    const chunkIndex = Number(body.chunkIndex) || 1;
    const totalChunks = Number(body.totalChunks) || 1;

    if (!chunkText) {
      res.statusCode = 200;
      return res.end(JSON.stringify({ subject: 'General', chapter: title || 'Lecture', keyFormulas: [], keyPoints: [], questions: [] }));
    }

    const strictRules = mode === 'practice'
      ? [
          'STRICT EXTRACTION MODE (ZERO INVENTED QUESTIONS):',
          '1. Extract EVERY SINGLE question actually asked, dictated, or solved by the teacher in this transcript segment.',
          '2. DO NOT invent, fabricate, or add ANY extra questions of your own that are NOT explicitly discussed in the transcript.',
          '3. If this segment contains 0 questions (e.g., intro, motivation, or pure theory with no question), return "questions": [].',
          '4. If this segment contains 8 questions, extract ALL 8 faithfully in clear English (translate Hinglish/Hindi accurately while preserving numbers, units, and exact meaning).',
          '5. Preserve teacher options when spoken; if the teacher solved a direct question without reading all 4 options aloud, put the teacher\'s exact solved answer at index 0 and create 3 realistic distractors ONLY for the missing options—never invent a brand-new question.'
        ].join(' ')
      : [
          'STRICT VIDEO-GROUNDED CONCEPT MODE (ZERO OUTSIDE QUESTIONS):',
          '1. Convert ONLY the concepts, definitions, formulas, and solved numericals EXPLICITLY taught in this transcript segment into MCQs.',
          '2. DO NOT add general-knowledge or outside-syllabus questions not spoken in this segment.',
          '3. If this segment is just intro/chat/outro with no teachable concept, return "questions": [].',
          '4. Extract every distinct exam-worthy concept taught in this segment—no artificial cap.'
        ].join(' ');

    const systemPrompt = [
      'You are a strict lecture-to-CBT converter for Indian exams (CUET UG, NEET, JEE, CBSE).',
      strictRules,
      'Wrap math/physics formulas in LaTeX $...$ with JSON-escaped backslashes (\\\\frac, \\\\theta).',
      'Always place the CORRECT option at index 0 ("ans": 0) — the server shuffles options.',
      'Return ONLY valid JSON with exact schema:',
      '{"subject":"Physics","chapter":"Chapter Name","keyFormulas":["formula"],"keyPoints":["point"],"questions":[{"q":"Question text","options":["Correct opt","Wrong 1","Wrong 2","Wrong 3"],"ans":0,"topic":"Topic name","diff":"medium","explain":"Short explanation from lecture"}]}'
    ].join(' ');

    const userPrompt = [
      `Exam: ${exam}`,
      title ? `Lecture Title: ${title}` : '',
      `Transcript Segment ${chunkIndex} of ${totalChunks}:`,
      chunkText
    ].filter(Boolean).join('\n\n');

    const ai = await callAI(systemPrompt, userPrompt);
    if (!ai.ok) {
      res.statusCode = ai.status || 502;
      return res.end(JSON.stringify({ error: ai.code, message: ai.message }));
    }

    let parsed;
    try {
      const clean = ai.text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
      parsed = JSON.parse(clean);
    } catch (_) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ error: 'PARSE_ERROR', message: 'Chunk JSON parse failed.' }));
    }

    const questions = normalizeAndShuffle(parsed.questions);
    res.statusCode = 200;
    return res.end(JSON.stringify({
      provider: ai.provider,
      subject: String(parsed.subject || ''),
      chapter: String(parsed.chapter || ''),
      keyFormulas: Array.isArray(parsed.keyFormulas) ? parsed.keyFormulas.slice(0, 6) : [],
      keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints.slice(0, 6) : [],
      questions
    }));
  }

  res.statusCode = 400;
  return res.end(JSON.stringify({ error: 'UNKNOWN_ACTION', message: 'Invalid action.' }));
};

module.exports.config = { maxDuration: 60 };
