'use strict';

import {
  HttpError,
  handleError,
  json,
  methodNotAllowed,
  readJson
} from '../../_lib/http.js';
import { requireStudent } from '../../_lib/student.js';
import { scoreQuestion } from '../../_lib/scoring.js';
import { RATINGS } from '../../_lib/srs.js';
import {
  computeSrsUpdate,
  correctAnswerOf,
  gradeReviewAnswer,
  parseJsonColumn,
  rowToItem
} from '../../_lib/wrong-bank.js';

const MAX_BODY = 16 * 1024;
const MAX_DURATION_MS = 3600000;
const EVENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const QUESTION_KEY_PATTERN = /^[a-f0-9]{64}$/;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;

function parseDurationMs(value) {
  if (value === undefined || value === null || value === '') return 0;
  if (!Number.isInteger(value) || value < 0 || value > MAX_DURATION_MS) {
    throw new HttpError(400, 'INVALID_DURATION', 'Thời lượng làm câu không hợp lệ.');
  }
  return value;
}

/*
 * UPDATE SRS có điều kiện optimistic lock theo srs_last_event_key đã đọc.
 * Nếu một request khác (event_id khác) đã cập nhật câu này trước, câu lệnh
 * không khớp WHERE (changes = 0) và caller sẽ đọc lại trạng thái mới rồi
 * tính SM-2 tiếp thay vì ghi đè kết quả của request kia.
 */
function buildSrsUpdateStatement(env, srsResult, eventKey, studentId, questionKey, expectedLastEventKey, updatedAt) {
  return env.DB.prepare(
    'UPDATE wrong_questions SET ' +
    ' srs_ease = ?, srs_interval_days = ?, srs_repetitions = ?, srs_lapses = ?, ' +
    ' srs_state = ?, srs_due_at = ?, srs_last_reviewed_at = ?, ' +
    ' srs_last_event_key = ?, updated_at = ? ' +
    'WHERE student_id = ? AND question_key = ? ' +
    ' AND COALESCE(srs_last_event_key, \'\') = ? ' +
    ' AND COALESCE(srs_last_event_key, \'\') <> ?'
  ).bind(
    srsResult.ease_factor,
    srsResult.interval_days,
    srsResult.repetitions,
    srsResult.lapses,
    srsResult.state,
    srsResult.due_at,
    updatedAt,
    eventKey,
    updatedAt,
    studentId,
    questionKey,
    expectedLastEventKey || '',
    eventKey
  );
}

export async function onRequestPost(context) {
  try {
    const env = context.env || {};
    if (!env.DB) {
      throw new HttpError(503, 'DB_NOT_CONFIGURED', 'Database chưa được cấu hình.');
    }
    const auth = await requireStudent(context);
    const studentId = auth.student.id;

    const body = await readJson(context.request, MAX_BODY);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, 'INVALID_BODY', 'Body phải là một object JSON.');
    }

    const mode = body.mode === 'srs' ? 'srs' : (body.mode === 'manual' ? 'manual' : '');
    if (!mode) {
      throw new HttpError(400, 'INVALID_MODE', 'Chế độ ôn tập phải là manual hoặc srs.');
    }

    let questionKey = '';
    if (body.question_key !== undefined && body.question_key !== null && body.question_key !== '') {
      if (typeof body.question_key !== 'string' || !QUESTION_KEY_PATTERN.test(body.question_key)) {
        throw new HttpError(400, 'INVALID_QUESTION_KEY', 'Mã câu hỏi không hợp lệ.');
      }
      questionKey = body.question_key;
    } else if (body.question_id !== undefined && body.question_id !== null) {
      if (!Number.isInteger(body.question_id) || body.question_id <= 0) {
        throw new HttpError(400, 'INVALID_QUESTION_ID', 'Mã câu hỏi không hợp lệ.');
      }
      const byId = await env.DB.prepare(
        'SELECT question_key FROM wrong_questions WHERE id = ? AND student_id = ?'
      ).bind(body.question_id, studentId).first();
      if (!byId) {
        throw new HttpError(404, 'QUESTION_NOT_IN_BANK', 'Câu hỏi không có trong ngân hàng của bạn.');
      }
      questionKey = byId.question_key;
    } else {
      throw new HttpError(400, 'QUESTION_REQUIRED', 'Thiếu mã câu hỏi.');
    }

    const row = await env.DB.prepare(
      'SELECT * FROM wrong_questions WHERE student_id = ? AND question_key = ?'
    ).bind(studentId, questionKey).first();
    if (!row) {
      throw new HttpError(404, 'QUESTION_NOT_IN_BANK', 'Câu hỏi không có trong ngân hàng của bạn.');
    }

    const snapshot = await env.DB.prepare(
      'SELECT question_json FROM question_snapshots WHERE question_key = ?'
    ).bind(questionKey).first();
    const question = snapshot ? parseJsonColumn(snapshot.question_json, null) : null;
    if (!question) {
      throw new HttpError(404, 'QUESTION_NOT_FOUND', 'Không tìm thấy nội dung câu hỏi.');
    }

    let requestedRating = null;
    if (mode === 'srs') {
      requestedRating = typeof body.rating === 'string' ? body.rating.trim().toLowerCase() : '';
      if (RATINGS.indexOf(requestedRating) < 0) {
        throw new HttpError(400, 'INVALID_RATING', 'Mức đánh giá phải là again, hard hoặc good.');
      }
    }

    let displayEventId = '';
    if (body.event_id !== undefined && body.event_id !== null && body.event_id !== '') {
      if (typeof body.event_id !== 'string' || !EVENT_ID_PATTERN.test(body.event_id)) {
        throw new HttpError(400, 'INVALID_EVENT_ID', 'Mã sự kiện không hợp lệ.');
      }
      displayEventId = body.event_id;
    } else {
      displayEventId = crypto.randomUUID();
    }
    const eventKey = 'client:' + studentId + ':' + displayEventId;

    let sessionId = null;
    if (body.session_id !== undefined && body.session_id !== null && body.session_id !== '') {
      if (typeof body.session_id !== 'string' || !SESSION_ID_PATTERN.test(body.session_id)) {
        throw new HttpError(400, 'INVALID_SESSION_ID', 'Mã phiên ôn tập không hợp lệ.');
      }
      const session = await env.DB.prepare(
        'SELECT id FROM review_sessions WHERE id = ? AND student_id = ?'
      ).bind(body.session_id, studentId).first();
      if (!session) {
        throw new HttpError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy phiên ôn tập của bạn.');
      }
      sessionId = session.id;
    }

    const durationMs = parseDurationMs(body.duration_ms);
    const grading = gradeReviewAnswer(question, body.answer);
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();

    let srsResult = null;
    if (mode === 'srs') {
      srsResult = computeSrsUpdate(row, requestedRating, grading.correct, nowMs);
    }

    const selectedJson = JSON.stringify(grading.answer);
    const correctAnswerJson = JSON.stringify(correctAnswerOf(question));

    const statements = [];
    statements.push(env.DB.prepare(
      'INSERT OR IGNORE INTO wrong_question_events ' +
      '(event_key, student_id, question_key, session_id, source, submission_id, ' +
      ' subject_id, subject_name, exam_id, exam_title, question_index, ' +
      ' selected_answer_json, correct_answer_json, correct, outcome, is_mistake, ' +
      ' rating, requested_rating, duration_ms, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(
      eventKey,
      studentId,
      questionKey,
      sessionId,
      mode,
      row.subject_id || '',
      row.subject_name || '',
      row.exam_id || '',
      row.exam_title || '',
      Number(row.source_question_index) || 0,
      selectedJson,
      correctAnswerJson,
      grading.correct ? 1 : 0,
      grading.outcome,
      grading.is_mistake ? 1 : 0,
      srsResult ? srsResult.effective_rating : null,
      srsResult ? srsResult.requested_rating : null,
      durationMs,
      createdAt
    ));

    let srsStatementIndex = -1;
    if (srsResult) {
      srsStatementIndex = statements.length;
      statements.push(buildSrsUpdateStatement(
        env, srsResult, eventKey, studentId, questionKey,
        row.srs_last_event_key || '', createdAt
      ));
    }

    if (sessionId) {
      statements.push(env.DB.prepare(
        'UPDATE review_sessions SET ' +
        ' answered_count = (SELECT COUNT(*) FROM wrong_question_events WHERE session_id = review_sessions.id), ' +
        ' correct_count = (SELECT COUNT(*) FROM wrong_question_events WHERE session_id = review_sessions.id AND correct = 1), ' +
        ' wrong_count = (SELECT COUNT(*) FROM wrong_question_events WHERE session_id = review_sessions.id AND correct = 0) ' +
        'WHERE id = ? AND student_id = ?'
      ).bind(sessionId, studentId));
    }

    const results = await env.DB.batch(statements);
    const inserted = !!(results && results[0] && results[0].meta && Number(results[0].meta.changes) > 0);

    // Nếu event mới được ghi nhưng UPDATE SRS không khớp optimistic lock
    // (request khác đã cập nhật cùng câu), đọc lại trạng thái và áp dụng SM-2
    // tiếp từ trạng thái mới để không mất kết quả của event này.
    if (inserted && srsResult) {
      let srsApplied = !!(srsStatementIndex >= 0 && results[srsStatementIndex] &&
        results[srsStatementIndex].meta && Number(results[srsStatementIndex].meta.changes) > 0);
      for (let attempt = 0; !srsApplied && attempt < 6; attempt += 1) {
        const freshRow = await env.DB.prepare(
          'SELECT * FROM wrong_questions WHERE student_id = ? AND question_key = ?'
        ).bind(studentId, questionKey).first();
        if (!freshRow) break;
        const freshSrs = computeSrsUpdate(freshRow, requestedRating, grading.correct, nowMs);
        const retryResult = await buildSrsUpdateStatement(
          env, freshSrs, eventKey, studentId, questionKey,
          freshRow.srs_last_event_key || '', createdAt
        ).run();
        if (retryResult && retryResult.meta && Number(retryResult.meta.changes) > 0) {
          srsApplied = true;
        }
      }
    }

    const updated = await env.DB.prepare(
      'SELECT * FROM wrong_questions WHERE student_id = ? AND question_key = ?'
    ).bind(studentId, questionKey).first();

    let responseGrading;
    let responseSrs = null;
    if (inserted) {
      responseGrading = {
        answer: grading.answer,
        ratio: Math.round(grading.ratio * 100) / 100,
        correct: grading.correct,
        outcome: grading.outcome
      };
      if (srsResult && updated) {
        responseSrs = {
          applied: true,
          requested_rating: srsResult.requested_rating,
          effective_rating: srsResult.effective_rating,
          downgraded: srsResult.downgraded,
          ease_factor: Number(updated.srs_ease),
          interval_days: Number(updated.srs_interval_days),
          repetitions: Number(updated.srs_repetitions),
          lapses: Number(updated.srs_lapses),
          state: updated.srs_state,
          due_at: updated.srs_due_at,
          last_reviewed_at: updated.srs_last_reviewed_at || createdAt
        };
      }
    } else {
      // Gửi lại cùng event_id: trả đúng kết quả đã ghi nhận trước đó.
      const existingEvent = await env.DB.prepare(
        'SELECT * FROM wrong_question_events WHERE event_key = ?'
      ).bind(eventKey).first();
      if (!existingEvent) {
        throw new HttpError(500, 'EVENT_NOT_RECORDED', 'Không ghi nhận được lượt ôn tập.');
      }
      if (existingEvent.question_key !== questionKey || existingEvent.source !== mode) {
        throw new HttpError(409, 'EVENT_ID_CONFLICT', 'Mã sự kiện đã được dùng cho một câu trả lời khác.');
      }
      const storedAnswer = parseJsonColumn(existingEvent.selected_answer_json, null);
      const storedRatio = scoreQuestion(question, storedAnswer);
      responseGrading = {
        answer: storedAnswer,
        ratio: Math.round(storedRatio * 100) / 100,
        correct: !!existingEvent.correct,
        outcome: existingEvent.outcome
      };
      if (mode === 'srs') {
        responseSrs = {
          applied: true,
          requested_rating: existingEvent.requested_rating || requestedRating,
          effective_rating: existingEvent.rating || requestedRating,
          downgraded: !!(existingEvent.requested_rating && existingEvent.rating &&
            existingEvent.requested_rating !== existingEvent.rating),
          ease_factor: Number(updated.srs_ease),
          interval_days: Number(updated.srs_interval_days),
          repetitions: Number(updated.srs_repetitions),
          lapses: Number(updated.srs_lapses),
          state: updated.srs_state,
          due_at: updated.srs_due_at,
          last_reviewed_at: updated.srs_last_reviewed_at
        };
      }
    }

    let sessionPublic = null;
    if (sessionId) {
      const sessionRow = await env.DB.prepare(
        'SELECT * FROM review_sessions WHERE id = ? AND student_id = ?'
      ).bind(sessionId, studentId).first();
      if (sessionRow) {
        sessionPublic = {
          id: sessionRow.id,
          mode: sessionRow.mode,
          filters: parseJsonColumn(sessionRow.filters_json, {}),
          total_questions: Number(sessionRow.total_questions) || 0,
          answered_count: Number(sessionRow.answered_count) || 0,
          correct_count: Number(sessionRow.correct_count) || 0,
          wrong_count: Number(sessionRow.wrong_count) || 0,
          started_at: sessionRow.started_at,
          completed_at: sessionRow.completed_at || null
        };
      }
    }

    return json({
      ok: true,
      duplicate: !inserted,
      event_id: displayEventId,
      created_at: createdAt,
      grading: responseGrading,
      correct_answer: correctAnswerOf(question),
      srs: responseSrs,
      question: rowToItem(updated, question, nowMs),
      session: sessionPublic
    }, inserted ? 201 : 200);
  } catch (error) {
    return handleError(error);
  }
}

export function onRequest() {
  return methodNotAllowed('POST');
}
