'use strict';

const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_PER_MIN = 15;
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

function smartSampleTranscript(fullText, maxChars = 18000) {
  const text = String(fullText || '').replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return text;

  const emphasisRegex = /\b(important|very important|formula|remember|exam|pyq|numerical|question|sawal|answer|law|unit|derived)\b/i;
  const sentences = text.split(/(?<=[.!?।])\s+/);
  const priority = [];
  let pLen = 0;
  for (const s of sentences) {
    if (emphasisRegex.test(s) && pLen < 4500) {
      priority.push(s);
      pLen += s.length + 1;
    }
  }

  const rem = Math.max(4000, maxChars - pLen - 200);
  const startLen = Math.floor(rem * 0.40);
  const midLen = Math.floor(rem * 0.35);
  const endLen = Math.floor(rem * 0.25);

  const midStart = Math.max(startLen, Math.floor((text.length - midLen) / 2));
  const endStart = Math.max(midStart + midLen, text.length - endLen);

  return [
    '[PART 1 - START]: ' + text.slice(0, startLen),
    '[PART 2 - MIDDLE]: ' + text.slice(midStart, midStart + midLen),
    '[PART 3 - END / QUESTIONS]: ' + text.slice(endStart),
    priority.length ? '[HIGHLIGHTED KEY POINTS]: ' + priority.join(' ') : ''
  ].filter(Boolean).join('\n\n');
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
        if (content.trim().length > 100) {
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
        if (text.length > 100) {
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
            generationConfig: { temperature: 0.2, maxOutputTokens: 8192, responseMimeType: 'application/json' }
          }),
          signal: AbortSignal.timeout(35000)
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
          temperature: 0.2,
          max_tokens: 6144,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ]
        }),
        signal: AbortSignal.timeout(25000)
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
    const fp = qText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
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
      topic: String(item.topic || 'Core Concept').trim(),
      diff: ['easy', 'medium', 'hard'].includes(String(item.diff || '').toLowerCase())
        ? String(item.diff).toLowerCase()
        : 'medium',
      explain: String(item.explain || 'Based on lecture concepts.').trim()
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

  const mode = body.mode === 'practice' ? 'practice' : 'lecture';
  const exam = String(body.exam || 'CUET UG').slice(0, 40);
  const count = Math.min(30, Math.max(5, parseInt(body.count, 10) || 15));
  const youtubeUrl = String(body.youtubeUrl || '').trim();
  const manualTranscript = cleanSubtitles(body.manualTranscript || '');
  const topicFallback = Boolean(body.topicFallback);

  let videoMeta = null;
  let sourceText = manualTranscript;
  let transcriptSource = manualTranscript ? 'manual_input' : 'none';

  if (youtubeUrl) {
    const vid = parseYouTubeVideoId(youtubeUrl);
    if (!vid) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'INVALID_YOUTUBE_URL', message: 'Valid YouTube link daalo (youtu.be ya youtube.com).' }));
    }
    videoMeta = await fetchVideoMeta(vid);

    if (!sourceText && !topicFallback) {
      const auto = await fetchAutoTranscript(vid);
      if (auto.ok) {
        sourceText = auto.text;
        transcriptSource = auto.source;
      } else {
        res.statusCode = 422;
        return res.end(JSON.stringify({
          error: 'TRANSCRIPT_UNAVAILABLE',
          videoMeta,
          message: 'Is video ke public captions auto-fetch nahi ho paaye. Aap transcript paste kar sakte hain ya video ke chapter/title se AI practice test bana sakte hain.'
        }));
      }
    }
  }

  if (!sourceText && !topicFallback) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: 'EMPTY_INPUT', message: 'YouTube link ya transcript daalo.' }));
  }

  const sampled = sourceText ? smartSampleTranscript(sourceText, 18000) : '';
  const systemPrompt = [
    'You are an expert Indian exam paper setter (CUET UG, NEET, JEE, CBSE).',
    'Generate high-yield, unambiguous 4-option MCQs in English (even if transcript is Hinglish/Hindi).',
    'Wrap math/physics formulas in LaTeX $...$ with JSON-escaped backslashes (\\\\frac, \\\\theta).',
    'Put the CORRECT option at index 0 ("ans": 0) — the server will shuffle options.',
    'Return ONLY valid JSON with exact schema:',
    '{"subject":"Physics","chapter":"Chapter Name","keyFormulas":["formula 1","formula 2"],"keyPoints":["point 1","point 2"],"questions":[{"q":"Question text","options":["Correct opt","Wrong 1","Wrong 2","Wrong 3"],"ans":0,"topic":"Topic name","diff":"medium","explain":"Short 1-2 line explanation"}]}'
  ].join(' ');

  const userPrompt = topicFallback
    ? `Exam: ${exam}\nMode: ${mode}\nGenerate ${count} exam-level MCQs based strictly on this topic/title (captions were unavailable): "${videoMeta?.title || body.customTopic || 'General Science'}".`
    : [
        `Exam: ${exam}`,
        `Mode: ${mode === 'practice' ? 'Extract questions discussed in lecture + create similar practice variations' : 'Generate conceptual, formula-based, and numerical MCQs covering the whole lecture'}`,
        `Target Question Count: ${count}`,
        videoMeta?.title ? `Lecture Title: ${videoMeta.title}` : '',
        `Transcript:\n${sampled}`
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
    return res.end(JSON.stringify({ error: 'PARSE_ERROR', message: 'AI response parse nahi hua. Ek baar aur try karo.' }));
  }

  const questions = normalizeAndShuffle(parsed.questions);
  if (!questions.length) {
    res.statusCode = 502;
    return res.end(JSON.stringify({ error: 'NO_QUESTIONS', message: 'Questions generate nahi ho paaye. Dubara try karo.' }));
  }

  res.statusCode = 200;
  return res.end(JSON.stringify({
    videoMeta,
    transcriptSource: topicFallback ? 'topic_fallback' : transcriptSource,
    provider: ai.provider,
    subject: String(parsed.subject || 'General'),
    chapter: String(parsed.chapter || videoMeta?.title || 'Lecture Test'),
    keyFormulas: Array.isArray(parsed.keyFormulas) ? parsed.keyFormulas.slice(0, 8) : [],
    keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints.slice(0, 8) : [],
    questions
  }));
};

module.exports.config = { maxDuration: 60 };
