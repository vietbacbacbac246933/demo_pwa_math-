#!/usr/bin/env node
/*
 * Kiểm tra thuần logic SRS (SM-2 biến thể) + chấm điểm ôn tập + snapshot câu hỏi.
 * Không cần mạng, không cần Wrangler:
 *   node _system/tools/test-srs.js
 */
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..', '..');
let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log('  ok   ' + name);
  } else {
    failed += 1;
    failures.push(name + (detail ? ' — ' + detail : ''));
    console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
  }
}

async function main() {
  const srs = await import(pathToFileURL(path.join(ROOT, 'functions', '_lib', 'srs.js')).href);
  const wb = await import(pathToFileURL(path.join(ROOT, 'functions', '_lib', 'wrong-bank.js')).href);
  const content = await import(pathToFileURL(path.join(ROOT, 'functions', '_lib', 'question-content.js')).href);
  const examData = await import(pathToFileURL(path.join(ROOT, 'functions', '_lib', 'exam-data.js')).href);

  const NOW = Date.parse('2026-06-01T00:00:00.000Z');
  const initial = { ease_factor: 2.5, interval_days: 0, repetitions: 0, lapses: 0 };

  console.log('\n== SM-2: Good / Hard / Again ==');

  const g1 = srs.applySm2(initial, 'good', { correct: true, nowMs: NOW });
  check('Good lần 1: repetitions=1, interval=1 ngày', g1.repetitions === 1 && g1.interval_days === 1);
  check('Good lần 1: chưa mastered', g1.state === 'learning' && g1.state !== 'mastered');
  check('Good lần 1: due = now + 1 ngày', Date.parse(g1.due_at) === NOW + srs.DAY_MS);
  check('Good lần 1: ease giữ 2.5', g1.ease_factor === 2.5);

  const g2 = srs.applySm2(g1, 'good', { correct: true, nowMs: NOW });
  check('Good lần 2: interval=6 ngày, state=review', g2.repetitions === 2 && g2.interval_days === 6 && g2.state === 'review');
  check('Good lần 2: chưa mastered', g2.state !== 'mastered');

  const g3 = srs.applySm2(g2, 'good', { correct: true, nowMs: NOW });
  check('Good lần 3: interval=6*2.5=15 ngày', g3.repetitions === 3 && g3.interval_days === 15);
  check('Good lần 3: 15 < 21 nên chưa mastered', g3.state === 'review');

  const g4 = srs.applySm2(g3, 'good', { correct: true, nowMs: NOW });
  check('Good lần 4: interval=37.5 ngày, mastered', g4.repetitions === 4 && g4.interval_days === 37.5 && g4.state === 'mastered');
  check('Good lần 4: due = now + 37.5 ngày', Date.parse(g4.due_at) === NOW + Math.round(37.5 * srs.DAY_MS));

  const h1 = srs.applySm2(initial, 'hard', { correct: true, nowMs: NOW });
  check('Hard lần 1: interval=0.5 ngày, ease=2.35', h1.repetitions === 1 && h1.interval_days === 0.5 && h1.ease_factor === 2.35);
  check('Hard lần 1: state=learning', h1.state === 'learning');
  const h2 = srs.applySm2(h1, 'hard', { correct: true, nowMs: NOW });
  check('Hard lần 2: interval tối thiểu 1 ngày', h2.repetitions === 2 && h2.interval_days === 1 && h2.ease_factor === 2.2);

  const a1 = srs.applySm2(g4, 'good', { correct: false, nowMs: NOW });
  check('Sai dù chọn Good: effective=again, downgraded=true', a1.effective_rating === 'again' && a1.requested_rating === 'good' && a1.downgraded === true);
  check('Again: reset repetitions=0, tăng lapses, state=learning', a1.repetitions === 0 && a1.lapses === 1 && a1.state === 'learning');
  check('Again: ease giảm 0.2', Math.abs(a1.ease_factor - 2.3) < 1e-9);
  check('Again: hẹn lại sau 10 phút', Date.parse(a1.due_at) === NOW + 10 * 60 * 1000);
  check('Again: interval lưu 0.01 ngày', a1.interval_days === 0.01);

  let low = initial;
  for (let i = 0; i < 10; i += 1) low = srs.applySm2(low, 'again', { correct: false, nowMs: NOW });
  check('Ease không giảm dưới 1.3', low.ease_factor === 1.3);
  check('Lapses tăng đủ 10 lần', low.lapses === 10);

  const high = { ease_factor: 2.95, interval_days: 10, repetitions: 2, lapses: 0 };
  const clamped = srs.applySm2(high, 'good', { correct: true, nowMs: NOW });
  check('Ease không vượt quá 3.0', clamped.ease_factor <= 3.0);

  console.log('\n== Trạng thái due / overdue / new ==');
  const newRow = { srs_due_at: new Date(NOW).toISOString(), srs_last_reviewed_at: null };
  const stNew = srs.srsStatus(newRow, NOW);
  check('Câu mới: is_new=true, due=true, overdue=false', stNew.is_new === true && stNew.due === true && stNew.overdue === false);

  const dueRow = { srs_due_at: new Date(NOW - 60 * 60 * 1000).toISOString(), srs_last_reviewed_at: new Date(NOW - 2 * srs.DAY_MS).toISOString() };
  const stDue = srs.srsStatus(dueRow, NOW);
  check('Quá hạn 1 giờ: due=true, overdue=false', stDue.due === true && stDue.overdue === false && stDue.is_new === false);

  const overdueRow = { srs_due_at: new Date(NOW - 25 * 60 * 60 * 1000).toISOString(), srs_last_reviewed_at: new Date(NOW - 3 * srs.DAY_MS).toISOString() };
  const stOver = srs.srsStatus(overdueRow, NOW);
  check('Quá hạn 25 giờ: due=true, overdue=true', stOver.due === true && stOver.overdue === true);

  const futureRow = { srs_due_at: new Date(NOW + 2 * srs.DAY_MS).toISOString(), srs_last_reviewed_at: new Date(NOW - srs.DAY_MS).toISOString() };
  const stFuture = srs.srsStatus(futureRow, NOW);
  check('Chưa đến hạn: due=false, overdue=false', stFuture.due === false && stFuture.overdue === false);

  console.log('\n== Chấm điểm / chuẩn hóa câu trả lời ôn tập ==');
  const singleQ = { type: 'single', options: ['A', 'B', 'C', 'D'], correct: 2 };
  check('Single đúng', wb.gradeReviewAnswer(singleQ, 2).correct === true);
  check('Single sai', wb.gradeReviewAnswer(singleQ, 1).outcome === 'wrong');
  check('Single ngoài phạm vi bị từ chối', (function () {
    try { wb.normalizeReviewAnswer(singleQ, 9); return false; } catch (error) { return error.status === 400; }
  })());

  const multiQ = { type: 'multi', options: ['A', 'B', 'C', 'D'], correctList: [0, 2] };
  const multiGraded = wb.gradeReviewAnswer(multiQ, [2, 0]);
  check('Multi đúng không phụ thuộc thứ tự', multiGraded.correct === true && multiGraded.answer.join(',') === '0,2');
  check('Multi chỉ đúng một phần bị tính sai', wb.gradeReviewAnswer(multiQ, [0]).outcome === 'wrong');

  const tfQ = { type: 'truefalse', options: ['a', 'b', 'c', 'd'], correctTF: [true, false, true, false], tfScoring: 'partial' };
  const tfGraded = wb.gradeReviewAnswer(tfQ, [true, true, true, null]);
  check('TrueFalse partial: 2/4 đúng theo bảng [0, 0.1, 0.25, 0.5, 1] => 0.25', tfGraded.correct === false && tfGraded.ratio === 0.25 && tfGraded.outcome === 'partial');
  check('TrueFalse equal dùng tỉ lệ 3/4', wb.gradeReviewAnswer(Object.assign({}, tfQ, { tfScoring: 'equal' }), [true, false, false, false]).ratio === 0.75);

  const shortQ = { type: 'shortanswer', options: [], correctAnswer: '7.35' };
  check('ShortAnswer chấp nhận dấu phẩy thập phân', wb.gradeReviewAnswer(shortQ, '7,35').correct === true);
  check('ShortAnswer sai', wb.gradeReviewAnswer(shortQ, '7.36').outcome === 'wrong');

  console.log('\n== Snapshot câu hỏi & question_key ==');
  const examIds = Object.keys(examData.EXAMS);
  check('Có snapshot cho mọi đề', examIds.every(function (id) {
    return Array.isArray(content.QUESTION_SNAPSHOTS[id]) &&
      content.QUESTION_SNAPSHOTS[id].length === examData.EXAMS[id].questionCount;
  }));
  let allKeysValid = true;
  let allContentPresent = true;
  let totalQuestions = 0;
  const keyToCanonical = new Map();
  let keyCollision = false;
  examIds.forEach(function (id) {
    content.QUESTION_SNAPSHOTS[id].forEach(function (snap) {
      totalQuestions += 1;
      if (!snap || !/^[a-f0-9]{64}$/.test(snap.key)) allKeysValid = false;
      if (!snap || !snap.q || typeof snap.q.question !== 'string' || !snap.q.question) allContentPresent = false;
      if (snap && snap.key) {
        const canonical = JSON.stringify(snap.q);
        if (keyToCanonical.has(snap.key) && keyToCanonical.get(snap.key) !== canonical) {
          // Cùng key nhưng khác points là hợp lệ vì points không nằm trong key.
          const a = JSON.parse(keyToCanonical.get(snap.key));
          const b = JSON.parse(canonical);
          delete a.points; delete b.points;
          if (JSON.stringify(a) !== JSON.stringify(b)) keyCollision = true;
        } else {
          keyToCanonical.set(snap.key, canonical);
        }
      }
    });
  });
  check('Mọi question_key là SHA-256 hex 64 ký tự', allKeysValid);
  check('Mọi snapshot có nội dung câu hỏi', allContentPresent);
  check('Không có hai câu khác nội dung trùng question_key', !keyCollision);
  check('Tổng số câu snapshot > 0', totalQuestions > 0, 'total=' + totalQuestions);

  console.log('\nKết quả: ' + passed + ' đạt, ' + failed + ' lỗi.');
  if (failed) {
    failures.forEach(function (message) { console.log('  - ' + message); });
    process.exitCode = 1;
  }
}

main().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
