'use strict';

import {
  HttpError,
  clampInt,
  handleError,
  json,
  methodNotAllowed
} from '../../_lib/http.js';
import { requireStudent } from '../../_lib/student.js';
import { parseJsonColumn } from '../../_lib/wrong-bank.js';

const QUESTION_KEY_PATTERN = /^[a-f0-9]{64}$/;

function intParam(value, min, max, fallback) {
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  return clampInt(value, min, max, fallback);
}

export async function onRequestGet(context) {
  try {
    const auth = await requireStudent(context);
    const env = context.env;
    const url = new URL(context.request.url);
    const questionKey = String(url.searchParams.get('question_key') || '').trim();
    if (questionKey && !QUESTION_KEY_PATTERN.test(questionKey)) {
      throw new HttpError(400, 'INVALID_QUESTION_KEY', 'Mã câu hỏi không hợp lệ.');
    }
    const limit = intParam(url.searchParams.get('limit'), 1, 100, 50);

    const where = ['student_id = ?'];
    const binds = [auth.student.id];
    if (questionKey) {
      where.push('question_key = ?');
      binds.push(questionKey);
    }

    const result = await env.DB.prepare(
      'SELECT id, event_key, question_key, session_id, source, submission_id, ' +
      ' subject_id, subject_name, exam_id, exam_title, question_index, ' +
      ' selected_answer_json, correct_answer_json, correct, outcome, is_mistake, ' +
      ' rating, requested_rating, duration_ms, created_at ' +
      'FROM wrong_question_events WHERE ' + where.join(' AND ') + ' ' +
      'ORDER BY created_at DESC, id DESC LIMIT ?'
    ).bind(...binds, limit).all();

    const items = (result && result.results ? result.results : []).map(function (row) {
      return {
        id: row.id,
        question_key: row.question_key,
        session_id: row.session_id || null,
        source: row.source,
        submission_id: row.submission_id || null,
        subject_id: row.subject_id || '',
        subject_name: row.subject_name || '',
        exam_id: row.exam_id || '',
        exam_title: row.exam_title || '',
        question_index: Number(row.question_index) || 0,
        selected_answer: parseJsonColumn(row.selected_answer_json, null),
        correct_answer: parseJsonColumn(row.correct_answer_json, null),
        correct: !!row.correct,
        outcome: row.outcome,
        is_mistake: !!row.is_mistake,
        rating: row.rating || null,
        requested_rating: row.requested_rating || null,
        duration_ms: Number(row.duration_ms) || 0,
        created_at: row.created_at
      };
    });

    return json({
      ok: true,
      limit: limit,
      items: items
    });
  } catch (error) {
    return handleError(error);
  }
}

export function onRequest() {
  return methodNotAllowed('GET');
}
