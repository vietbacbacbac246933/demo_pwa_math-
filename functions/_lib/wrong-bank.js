/*
 * Ngân hàng câu hỏi sai — tiện ích dùng chung phía server.
 *
 * - Ghi nhận câu sai từ bài thi (idempotent theo event_key).
 * - Chấm điểm câu trả lời khi ôn tập thủ công / SRS.
 * - Chuẩn hóa dữ liệu trả về cho API.
 */
'use strict';

import { HttpError, nowIso } from './http.js';
import { hasAnyAnswer, normalizeAnswers, scoreQuestion } from './scoring.js';
import { QUESTION_SNAPSHOTS } from './question-content.js';
import { applySm2, srsStatus } from './srs.js';

const EXAM_EVENT_BATCH = 20;

export function parseJsonColumn(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch (error) {
    return fallback;
  }
}

export function correctAnswerOf(q) {
  if (!q) return null;
  if (q.type === 'single') return q.correct;
  if (q.type === 'multi') {
    return Array.isArray(q.correctList)
      ? q.correctList.slice().sort(function (a, b) { return a - b; })
      : [];
  }
  if (q.type === 'truefalse') {
    return Array.isArray(q.correctTF) ? q.correctTF.slice() : [];
  }
  if (q.type === 'shortanswer') {
    return String(q.correctAnswer == null ? '' : q.correctAnswer).trim();
  }
  return null;
}

export function outcomeOf(q, answer) {
  const ratio = scoreQuestion(q, answer);
  const answered = hasAnyAnswer(q, answer);
  const correct = ratio === 1;
  let outcome = 'correct';
  if (!correct) {
    if (!answered) outcome = 'unanswered';
    else if (ratio > 0) outcome = 'partial';
    else outcome = 'wrong';
  }
  return {
    ratio: ratio,
    correct: correct,
    answered: answered,
    outcome: outcome,
    is_mistake: !correct
  };
}

/*
 * Chuẩn hóa câu trả lời người học nhập trong màn ôn tập.
 * Dùng lại normalizeAnswers của module chấm điểm bằng cách đổi options
 * (mảng nội dung trong snapshot) thành số lượng phương án.
 */
export function normalizeReviewAnswer(q, raw) {
  if (!q) throw new HttpError(404, 'QUESTION_NOT_FOUND', 'Không tìm thấy nội dung câu hỏi.');
  const optionCount = Array.isArray(q.options) ? q.options.length : (Number(q.options) || 0);
  const keyQuestion = {
    type: q.type,
    options: optionCount
  };
  const normalized = normalizeAnswers([keyQuestion], { 0: raw });
  if (!Object.prototype.hasOwnProperty.call(normalized, '0')) {
    throw new HttpError(400, 'INVALID_ANSWER', 'Vui lòng chọn hoặc nhập câu trả lời.');
  }
  return normalized[0];
}

export function gradeReviewAnswer(q, raw) {
  const answer = normalizeReviewAnswer(q, raw);
  const info = outcomeOf(q, answer);
  return {
    answer: answer,
    ratio: info.ratio,
    correct: info.correct,
    outcome: info.outcome,
    is_mistake: info.is_mistake
  };
}

export function rowToItem(row, question, nowMs) {
  const q = question || null;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const status = srsStatus(row, now);
  return {
    id: row.id,
    question_key: row.question_key,
    question: q,
    subject_id: row.subject_id || '',
    subject_name: row.subject_name || '',
    exam_id: row.exam_id || '',
    exam_title: row.exam_title || '',
    source_question_index: row.source_question_index || 0,
    question_type: row.question_type || (q && q.type) || '',
    points: Number(row.points) || 1,
    correct_answer: correctAnswerOf(q),
    last_selected_answer: parseJsonColumn(row.last_selected_answer_json, null),
    wrong_count: Number(row.wrong_count) || 0,
    first_wrong_at: row.first_wrong_at || null,
    last_wrong_at: row.last_wrong_at || null,
    last_attempt_at: row.last_attempt_at || null,
    last_outcome: row.last_outcome || 'wrong',
    srs: {
      ease_factor: Number(row.srs_ease),
      interval_days: Number(row.srs_interval_days),
      repetitions: Number(row.srs_repetitions),
      lapses: Number(row.srs_lapses),
      state: row.srs_state || 'new',
      due_at: row.srs_due_at,
      last_reviewed_at: row.srs_last_reviewed_at || null
    },
    status: {
      due: status.due,
      overdue: status.overdue,
      is_new: status.is_new,
      due_in_days: status.due_in_days
    }
  };
}

export function extractWrongRowSrs(row) {
  return {
    ease_factor: Number(row && row.srs_ease),
    interval_days: Number(row && row.srs_interval_days),
    repetitions: Number(row && row.srs_repetitions),
    lapses: Number(row && row.srs_lapses)
  };
}

/*
 * Áp dụng SM-2 cho một câu trong ngân hàng của học sinh.
 * Trả về kết quả applySm2 + các cột cần UPDATE (không ghi DB ở đây).
 */
export function computeSrsUpdate(row, requestedRating, correct, nowMs) {
  const result = applySm2(extractWrongRowSrs(row), requestedRating, {
    correct: correct,
    nowMs: nowMs
  });
  return result;
}

function snapshotInsertStatement(env, exam, index, key, q, createdAt, subject) {
  const subjectId = subject ? subject.id : (exam.subjectId || '');
  const subjectName = subject ? subject.name : (exam.subjectName || '');
  return env.DB.prepare(
    'INSERT OR IGNORE INTO question_snapshots ' +
    '(question_key, question_type, points, subject_id, subject_name, ' +
    ' source_exam_id, source_exam_title, source_question_index, ' +
    ' question_json, correct_answer_json, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(
    key,
    String(q.type || ''),
    (function () {
      const pts = Number(q.points);
      return isFinite(pts) && pts > 0 ? Math.min(pts, 100) : 1;
    })(),
    subjectId,
    subjectName,
    exam.id,
    exam.title || '',
    index,
    JSON.stringify(q),
    JSON.stringify(correctAnswerOf(q)),
    createdAt
  );
}

function examEventInsertStatement(env, item, context) {
  const eventKey = 'exam:' + context.submissionId + ':' + item.key;
  const selectedJson = JSON.stringify(item.answer === undefined ? null : item.answer);
  return env.DB.prepare(
    'INSERT OR IGNORE INTO wrong_question_events ' +
    '(event_key, student_id, question_key, session_id, source, submission_id, ' +
    ' subject_id, subject_name, exam_id, exam_title, question_index, ' +
    ' selected_answer_json, correct_answer_json, correct, outcome, is_mistake, ' +
    ' rating, requested_rating, duration_ms, created_at) ' +
    'VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?)'
  ).bind(
    eventKey,
    context.studentId,
    item.key,
    'exam',
    context.submissionId,
    context.exam.subjectId || '',
    context.exam.subjectName || '',
    context.exam.id,
    context.exam.title || '',
    item.index,
    selectedJson,
    JSON.stringify(correctAnswerOf(item.q)),
    item.outcome === 'correct' ? 1 : 0,
    item.outcome,
    item.isMistake ? 1 : 0,
    context.createdAt
  );
}

/*
 * Ghi nhận kết quả bài thi vào ngân hàng câu sai.
 *
 * - Câu đúng: chỉ tạo event nếu học sinh đã có câu này trong ngân hàng
 *   (để cập nhật lần làm gần nhất; KHÔNG tăng wrong_count, KHÔNG đổi SRS).
 * - Câu sai/đúng một phần/chưa trả lời: tạo event (trigger tự tăng
 *   wrong_count và đặt lại tiến độ SRS về learning).
 * - Câu trùng nội dung trong cùng một bài được gộp làm một event (chọn
 *   lần làm sai nhất) để không tăng wrong_count hai lần.
 * - event_key = exam:<submission_id>:<question_key> bảo đảm gọi lại cùng
 *   một submission không ghi trùng.
 */
export async function processSubmissionWrongQuestions(env, context) {
  const exam = context.exam;
  const studentId = context.studentId;
  const snapshots = QUESTION_SNAPSHOTS[exam.id] || [];

  const grouped = new Map();
  for (let index = 0; index < snapshots.length; index += 1) {
    const snap = snapshots[index];
    if (!snap || !snap.key || !snap.q) continue;
    const q = snap.q;
    const answer = context.answers ? context.answers[index] : undefined;
    const info = outcomeOf(q, answer);
    const candidate = {
      key: snap.key,
      q: q,
      index: index,
      answer: answer,
      ratio: info.ratio,
      outcome: info.outcome,
      isMistake: info.is_mistake
    };
    const prev = grouped.get(snap.key);
    if (!prev || (candidate.isMistake && (!prev.isMistake || candidate.ratio < prev.ratio))) {
      grouped.set(snap.key, candidate);
    }
  }
  if (!grouped.size) {
    return { questions: 0, mistakes: 0, recorded: 0 };
  }

  // Danh sách câu đã có trong ngân hàng của học sinh (để cập nhật câu đúng).
  const existingRows = await env.DB.prepare(
    'SELECT question_key FROM wrong_questions WHERE student_id = ?'
  ).bind(studentId).all();
  const existing = new Set(
    (existingRows && Array.isArray(existingRows.results) ? existingRows.results : [])
      .map(function (row) { return row.question_key; })
  );

  const items = Array.from(grouped.values()).filter(function (item) {
    return item.isMistake || existing.has(item.key);
  });
  if (!items.length) {
    return { questions: grouped.size, mistakes: 0, recorded: 0 };
  }

  const createdAt = context.createdAt || nowIso();
  const subject = { id: exam.subjectId || '', name: exam.subjectName || '' };
  let recorded = 0;
  let mistakes = 0;
  for (const item of items) if (item.isMistake) mistakes += 1;

  for (let offset = 0; offset < items.length; offset += EXAM_EVENT_BATCH) {
    const chunk = items.slice(offset, offset + EXAM_EVENT_BATCH);
    const statements = [];
    const isEvent = [];
    chunk.forEach(function (item) {
      statements.push(snapshotInsertStatement(
        env, exam, item.index, item.key, item.q, createdAt, subject
      ));
      isEvent.push(false);
      statements.push(examEventInsertStatement(env, item, {
        exam: exam,
        studentId: studentId,
        submissionId: context.submissionId,
        createdAt: createdAt
      }));
      isEvent.push(true);
    });
    const results = await env.DB.batch(statements);
    results.forEach(function (result, index) {
      if (!isEvent[index]) return;
      if (result && result.meta && Number(result.meta.changes) > 0) recorded += 1;
    });
  }

  return { questions: grouped.size, mistakes: mistakes, recorded: recorded };
}
