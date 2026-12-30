'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Lecture2CBTEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const EMPHASIS_REGEX = /\b(important|very important|remember|exam point of view|frequently asked|pyq|must know|high yield|note this|guaranteed)\b/i;
  const AMBIGUOUS_OPT_REGEX = /^(all of the above|none of the above|both a and b|both b and c|cannot be determined|all of these|none of these)$/i;
  const NUMERICAL_REGEX = /(\d+\s*(m\/s|km\/h|kg|mol|ohm|volt|amp|hz|nm|cm|mm|j|kj|pa|atm|k|°c|%|=)|calculate|find the value|numerical|compute|determine the magnitude)/i;

  function normalizeText(str) {
    return String(str == null ? '' : str).replace(/\s+/g, ' ').trim();
  }

  function hashContent(str) {
    const s = String(str || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'l2c_' + (h >>> 0).toString(16);
  }

  function parseYouTubeVideoId(url) {
    if (!url || typeof url !== 'string') return null;
    const trimmed = url.trim();
    const patterns = [
      /(?:youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/,
      /(?:youtube\.com\/watch\?.*v=)([A-Za-z0-9_-]{11})(?:[?&/]|$)/,
      /(?:youtube\.com\/embed\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/,
      /(?:youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/
    ];
    for (const re of patterns) {
      const m = trimmed.match(re);
      if (m && m[1]) return m[1];
    }
    return null;
  }

  function parseSubtitleContent(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const lines = raw.replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let currentTs = '';
    for (const line of lines) {
      const t = line.trim();
      if (!t || /^WEBVTT/i.test(t) || /^NOTE\b/i.test(t) || /^\d+$/.test(t)) continue;
      const tsMatch = t.match(/^(\d{1,2}:\d{2}(?::\d{2})?)[.,]\d{3}\s*-->/);
      if (tsMatch) {
        currentTs = tsMatch[1];
        continue;
      }
      const cleaned = t.replace(/<[^>]+>/g, '').trim();
      if (cleaned) {
        out.push(currentTs ? `[${currentTs}] ${cleaned}` : cleaned);
      }
    }
    return out.join('\n');
  }

  function chunkTranscript(text, maxChars) {
    const limit = Math.max(2000, Number(maxChars) || 14000);
    const cleaned = String(text || '').trim();
    if (!cleaned) return [];
    if (cleaned.length <= limit) return [cleaned];

    const chunks = [];
    let start = 0;
    while (start < cleaned.length) {
      let end = Math.min(start + limit, cleaned.length);
      if (end < cleaned.length) {
        const slice = cleaned.slice(start, end);
        const breakPos = Math.max(slice.lastIndexOf('\n\n'), slice.lastIndexOf('\n'), slice.lastIndexOf('. '));
        if (breakPos > limit * 0.45) {
          end = start + breakPos + 1;
        }
      }
      const part = cleaned.slice(start, end).trim();
      if (part) chunks.push(part);
      start = end;
    }
    return chunks;
  }

  function detectEmphasizedStatements(transcript) {
    const segments = String(transcript || '')
      .split(/\n+|(?<=[.!?])\s+/)
      .map(s => s.trim())
      .filter(s => s.length >= 12);

    const results = [];
    const seen = new Set();
    for (const seg of segments) {
      if (!EMPHASIS_REGEX.test(seg)) continue;
      const tsMatch = seg.match(/\[(\d{1,2}:\d{2}(?::\d{2})?)\]/);
      const statement = seg.replace(/^\[[^\]]+\]\s*/, '').trim();
      const key = statement.toLowerCase().slice(0, 80);
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        statement,
        timestamp: tsMatch ? tsMatch[1] : null,
        importance: /very important|frequently asked|pyq|guaranteed/i.test(seg) ? 'Very Important' : 'Important',
        factuallyVerified: false
      });
      if (results.length >= 40) break;
    }
    return results;
  }

  function tokenize(text) {
    return normalizeText(text)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 3);
  }

  function fingerprintQuestion(text) {
    return tokenize(text).slice(0, 16).join(' ');
  }

  function checkSourceRelevance(questionText, sourceText) {
    const srcTokens = new Set(tokenize(sourceText));
    if (srcTokens.size === 0) return { relevant: true, overlapRatio: 0 };
    const qTokens = tokenize(questionText);
    if (qTokens.length === 0) return { relevant: false, overlapRatio: 0 };
    let hits = 0;
    for (const t of qTokens) {
      if (srcTokens.has(t)) hits++;
    }
    const ratio = hits / qTokens.length;
    return { relevant: ratio >= 0.15, overlapRatio: Number(ratio.toFixed(2)) };
  }

  function validateQuestionItem(item, existingFingerprints, opts) {
    const options = opts || {};
    const reasons = [];
    const qText = normalizeText(item.question_text || item.q);
    const rawOpts = Array.isArray(item.options) ? item.options : [];
    const letters = ['A', 'B', 'C', 'D'];

    const normOpts = rawOpts.map((o, idx) => {
      if (typeof o === 'string') {
        return { id: letters[idx] || String(idx + 1), text: normalizeText(o).replace(/^[\(\[]?[A-Da-d][\)\].:-]\s*/, '') };
      }
      return {
        id: String((o && o.id) || letters[idx] || (idx + 1)).toUpperCase(),
        text: normalizeText(o && o.text).replace(/^[\(\[]?[A-Da-d][\)\].:-]\s*/, '')
      };
    }).filter(o => o.text.length > 0);

    if (!qText || qText.length < 10) reasons.push('Question statement is missing or too short.');
    if (normOpts.length !== 4) reasons.push(`Expected 4 valid options, found ${normOpts.length}.`);

    const lowerOpts = normOpts.map(o => o.text.toLowerCase());
    if (new Set(lowerOpts).size !== lowerOpts.length) {
      reasons.push('Duplicate options detected.');
    }

    const ansId = String(item.correct_answer || '').trim().toUpperCase();
    const validIds = normOpts.map(o => o.id);
    let resolvedAnswer = 'PENDING';
    if (validIds.includes(ansId)) {
      resolvedAnswer = ansId;
    } else if (typeof item.ans === 'number' && item.ans >= 0 && item.ans < normOpts.length) {
      resolvedAnswer = normOpts[item.ans].id;
    } else {
      reasons.push('Correct answer is missing or unverified.');
    }

    const fp = fingerprintQuestion(qText);
    if (fp && existingFingerprints && existingFingerprints.has(fp)) {
      reasons.push('Duplicate question detected in current batch.');
    }

    const explanation = normalizeText(item.explanation || item.explain);
    if (explanation.length < 8) {
      reasons.push('Step-by-step explanation is missing.');
    }

    const qType = normalizeText(item.question_type || 'Conceptual MCQ');
    if (qType.toLowerCase().includes('numerical') || NUMERICAL_REGEX.test(qText)) {
      if (!/\d/.test(explanation)) {
        reasons.push('Numerical question requires explicit calculation steps for verification.');
      }
    }

    const ambiguousCount = normOpts.filter(o => AMBIGUOUS_OPT_REGEX.test(o.text)).length;
    if (ambiguousCount >= 2 || /\b(sometimes|maybe|usually true|arguably)\b/i.test(qText)) {
      reasons.push('Potentially ambiguous wording or conflicting catch-all options.');
    }

    if (options.sourceText) {
      const rel = checkSourceRelevance(qText + ' ' + normOpts.map(o => o.text).join(' '), options.sourceText);
      if (!rel.relevant) {
        reasons.push('Low lexical relevance to provided transcript; verify against source.');
      }
    }

    const subject = normalizeText(item.subject || options.subject || 'General');
    const chapter = normalizeText(item.chapter || options.chapter || 'General');
    const topic = normalizeText(item.topic || 'Core Concept');
    if (!subject || subject.toLowerCase() === 'unknown') reasons.push('Subject classification needs review.');

    const sourceType = item.source_type === 'Extracted' ? 'Extracted' : 'AI-generated';
    const sourceTimestamp = normalizeText(item.source_timestamp || '') || null;
    if (sourceType === 'Extracted' && options.requireTimestamp && !sourceTimestamp) {
      reasons.push('Source timestamp missing for extracted question.');
    }

    const passed = reasons.length === 0;
    const reviewStatus = (item.review_status === 'Approved' || item.review_status === 'Rejected')
      ? item.review_status
      : 'Pending Review';

    return {
      question_id: item.question_id || ('l2c_q_' + Math.random().toString(36).slice(2, 10)),
      question_text: qText,
      subject,
      chapter,
      topic,
      subtopic: normalizeText(item.subtopic || ''),
      question_type: qType,
      options: normOpts.slice(0, 4),
      correct_answer: resolvedAnswer,
      explanation,
      difficulty: ['Easy', 'Medium', 'Hard'].includes(item.difficulty) ? item.difficulty : 'Medium',
      importance: ['Normal', 'Important', 'Very Important'].includes(item.importance) ? item.importance : 'Normal',
      source_type: sourceType,
      source_timestamp: sourceTimestamp,
      source_reference: normalizeText(item.source_reference || options.sourceReference || ''),
      source_context: normalizeText(item.source_context || ''),
      validation_status: passed ? 'Passed' : 'Pending',
      validation_reasons: reasons,
      confidence: 'Not Available',
      review_status: reviewStatus
    };
  }

  function toLegacyCbtQuestion(q) {
    const letters = ['A', 'B', 'C', 'D'];
    const idx = Math.max(0, letters.indexOf(String(q.correct_answer || 'A').toUpperCase()));
    const opts = (q.options || []).map(o => (typeof o === 'string' ? o : o.text));
    while (opts.length < 4) opts.push('None of the above');
    const tag = `[${q.source_type}${q.source_timestamp ? ' @ ' + q.source_timestamp : ''}]`;
    return {
      q: `${tag} ${q.question_text}`,
      options: opts.slice(0, 4),
      ans: idx,
      topic: q.topic || q.chapter || 'Lecture2CBT',
      diff: String(q.difficulty || 'Medium').toLowerCase(),
      explain: q.explanation || '',
      l2cMeta: {
        question_id: q.question_id,
        subject: q.subject,
        chapter: q.chapter,
        subtopic: q.subtopic,
        question_type: q.question_type,
        importance: q.importance,
        source_type: q.source_type,
        source_timestamp: q.source_timestamp,
        source_reference: q.source_reference
      }
    };
  }

  return {
    normalizeText,
    hashContent,
    parseYouTubeVideoId,
    parseSubtitleContent,
    chunkTranscript,
    detectEmphasizedStatements,
    fingerprintQuestion,
    checkSourceRelevance,
    validateQuestionItem,
    toLegacyCbtQuestion
  };
});
