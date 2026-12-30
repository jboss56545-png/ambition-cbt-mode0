'use strict';

const assert = require('assert');
const engine = require('../lib/lecture2cbt-engine');

// 1. YouTube URL parsing
assert.strictEqual(engine.parseYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
assert.strictEqual(engine.parseYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=10'), 'dQw4w9WgXcQ');
assert.strictEqual(engine.parseYouTubeVideoId('https://youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
assert.strictEqual(engine.parseYouTubeVideoId('https://example.com/not-youtube'), null);

// 2. Subtitle parsing (SRT/VTT)
const srt = '1\n00:01:10,000 --> 00:01:14,000\nVery important formula F = ma\n';
const parsedSub = engine.parseSubtitleContent(srt);
assert.ok(parsedSub.includes('[00:01:10] Very important formula F = ma'));

// 3. Emphasis detection
const emp = engine.detectEmphasizedStatements(parsedSub);
assert.strictEqual(emp.length, 1);
assert.strictEqual(emp[0].importance, 'Very Important');
assert.strictEqual(emp[0].factuallyVerified, false);

// 4. Chunking long transcripts
const longText = 'Sentence about electrostatics and Coulomb law. '.repeat(400);
const chunks = engine.chunkTranscript(longText, 3000);
assert.ok(chunks.length >= 4);

// 5. Validation engine checks
const seen = new Set();
const validQ = engine.validateQuestionItem({
  question_text: 'According to Newton second law, force equals mass times acceleration. What is the SI unit of force?',
  options: [
    { id: 'A', text: 'Newton' },
    { id: 'B', text: 'Joule' },
    { id: 'C', text: 'Watt' },
    { id: 'D', text: 'Pascal' }
  ],
  correct_answer: 'A',
  explanation: 'Force F = m * a has SI unit kg*m/s^2 which is called Newton.',
  subject: 'Physics',
  chapter: 'Laws of Motion',
  topic: 'Newton Second Law'
}, seen, { sourceText: 'Newton second law force mass acceleration SI unit Newton' });

assert.strictEqual(validQ.validation_status, 'Passed');
assert.strictEqual(validQ.review_status, 'Pending Review');
seen.add(engine.fingerprintQuestion(validQ.question_text));

// Duplicate detection
const dupQ = engine.validateQuestionItem({ ...validQ }, seen, {});
assert.strictEqual(dupQ.validation_status, 'Pending');
assert.ok(dupQ.validation_reasons.some(r => /duplicate/i.test(r)));

// Missing options & unverified answer
const badQ = engine.validateQuestionItem({
  question_text: 'Calculate velocity if distance is 10m and time is 2s?',
  question_type: 'Numerical MCQ',
  options: [{ id: 'A', text: '5 m/s' }, { id: 'B', text: '5 m/s' }],
  correct_answer: 'PENDING',
  explanation: 'Check formula'
}, new Set(), {});
assert.strictEqual(badQ.validation_status, 'Pending');
assert.ok(badQ.validation_reasons.length >= 3);

// 6. Legacy CBT adapter
const legacy = engine.toLegacyCbtQuestion(validQ);
assert.strictEqual(legacy.options.length, 4);
assert.strictEqual(legacy.ans, 0);
assert.ok(legacy.q.includes('[AI-generated]'));

console.log('ALL LECTURE2CBT ENGINE TESTS PASSED');
