'use strict';

import {
  HttpError,
  clampInt,
  handleError,
  json,
  methodNotAllowed,
  nowIso,
  readJson
} from '../../_lib/http.js';
import { requireStudent } from '../../_lib/student.js';
import { parseJsonColumn } from '../../_lib/wrong-bank.js';

const MAX_BODY = 8 * 1024;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;
const FILTER_KEYS = ['subject_id', 'exam_id', 'sort', 'count', 'include_due', 'include_new', 'status'];

function intParam(value, min, max, fallback) {
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  return clampInt(value, min, max, fallback);
}

function sessionPublic(row) {
  return {
    id: row.id,
    mode: row.mode,
    filters: parseJsonColumn(row.filters_json, {}),
    total_questions: Number(row.total_questions) || 0,
    answered_count: Number(row.answered_count) || 0,
    correct_count: Number(row.correct_count) || 0,
    wrong_count: Number(row.wrong_count) || 0,
    started_at: row.started_at,
    completed_at: row.completed_at || null
  };
}

function cleanFilters(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'INVALID_FILTERS', 'Bộ lọc phiên ôn tập phải là một object.');
  }
  const result = {};
  FILTER_KEYS.forEach(function (key) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) return;
    const item = value[key];
    if (typeof item === 'string') result[key] = item.slice(0, 100);
    else if (typeof item === 'number' && isFinite(item)) result[key] = item;
    else if (typeof item === 'boolean') result[key] = item;
  });
  return result;
}

export async function onRequestGet(context) {
  try {
    const auth = await requireStudent(context);
    const url = new URL(context.request.url);
    const limit = intParam(url.searchParams.get('limit'), 1, 50, 20);
    const result = await context.env.DB.prepare(
      'SELECT * FROM review_sessions WHERE student_id = ? ' +
      'ORDER BY started_at DESC, rowid DESC LIMIT ?'
    ).bind(auth.student.id, limit).all();
    const sessions = (result && result.results ? result.results : []).map(sessionPublic);
    return json({ ok: true, sessions: sessions });
  } catch (error) {
    return handleError(error);
  }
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

    if (body.action === 'complete') {
      if (typeof body.session_id !== 'string' || !SESSION_ID_PATTERN.test(body.session_id)) {
        throw new HttpError(400, 'INVALID_SESSION_ID', 'Mã phiên ôn tập không hợp lệ.');
      }
      const completedAt = nowIso();
      const update = await env.DB.prepare(
        'UPDATE review_sessions SET completed_at = COALESCE(completed_at, ?) ' +
        'WHERE id = ? AND student_id = ?'
      ).bind(completedAt, body.session_id, studentId).run();
      if (!update || !update.meta || Number(update.meta.changes) === 0) {
        const exists = await env.DB.prepare(
          'SELECT id FROM review_sessions WHERE id = ? AND student_id = ?'
        ).bind(body.session_id, studentId).first();
        if (!exists) {
          throw new HttpError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy phiên ôn tập của bạn.');
        }
      }
      const row = await env.DB.prepare(
        'SELECT * FROM review_sessions WHERE id = ? AND student_id = ?'
      ).bind(body.session_id, studentId).first();
      return json({ ok: true, session: sessionPublic(row) });
    }

    const mode = body.mode === 'srs' ? 'srs' : (body.mode === 'manual' ? 'manual' : '');
    if (!mode) {
      throw new HttpError(400, 'INVALID_MODE', 'Chế độ ôn tập phải là manual hoặc srs.');
    }
    let totalQuestions = body.total_questions;
    if (typeof totalQuestions !== 'number' || !Number.isInteger(totalQuestions) ||
        totalQuestions < 0 || totalQuestions > 500) {
      throw new HttpError(400, 'INVALID_TOTAL', 'Số câu của phiên ôn tập không hợp lệ.');
    }
    const filters = cleanFilters(body.filters);
    const filtersJson = JSON.stringify(filters);
    if (filtersJson.length > 2000) {
      throw new HttpError(400, 'INVALID_FILTERS', 'Bộ lọc phiên ôn tập quá lớn.');
    }

    const id = 'rev_' + crypto.randomUUID();
    const now = nowIso();
    await env.DB.prepare(
      'INSERT INTO review_sessions ' +
      '(id, student_id, mode, filters_json, total_questions, answered_count, correct_count, wrong_count, started_at) ' +
      'VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?)'
    ).bind(id, studentId, mode, filtersJson, totalQuestions, now).run();

    const row = await env.DB.prepare(
      'SELECT * FROM review_sessions WHERE id = ? AND student_id = ?'
    ).bind(id, studentId).first();
    return json({ ok: true, session: sessionPublic(row) }, 201);
  } catch (error) {
    return handleError(error);
  }
}

export function onRequest() {
  return methodNotAllowed('GET, POST');
}
