'use strict';

import {
  HttpError,
  clampInt,
  handleError,
  json,
  methodNotAllowed
} from '../_lib/http.js';
import { requireStudent } from '../_lib/student.js';
import { parseJsonColumn, rowToItem } from '../_lib/wrong-bank.js';
import { DAY_MS } from '../_lib/srs.js';

const SORTS = ['wrong_count', 'recent', 'due', 'random'];
const STATUSES = ['all', 'due', 'overdue', 'new', 'learning', 'review', 'mastered'];

function intParam(value, min, max, fallback) {
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  return clampInt(value, min, max, fallback);
}

function cleanFilterValue(value, label) {
  if (value === null || value === undefined) return '';
  const text = String(value).trim();
  if (text.length > 100) {
    throw new HttpError(400, 'INVALID_FILTER', 'Giá trị lọc ' + label + ' quá dài.');
  }
  return text;
}

function numberOrZero(value) {
  const n = Number(value);
  return isFinite(n) ? n : 0;
}

export async function onRequestGet(context) {
  try {
    const auth = await requireStudent(context);
    const env = context.env;
    const studentId = auth.student.id;
    const url = new URL(context.request.url);

    const subjectId = cleanFilterValue(url.searchParams.get('subject_id'), 'môn học');
    const examId = cleanFilterValue(url.searchParams.get('exam_id'), 'đề thi');

    let status = cleanFilterValue(url.searchParams.get('status'), 'trạng thái').toLowerCase();
    if (!status) status = 'all';
    if (STATUSES.indexOf(status) < 0) {
      throw new HttpError(400, 'INVALID_STATUS', 'Bộ lọc trạng thái không hợp lệ.');
    }
    const dueParam = String(url.searchParams.get('due') || '').toLowerCase();
    if (status === 'all' && (dueParam === '1' || dueParam === 'true')) status = 'due';

    const sort = (cleanFilterValue(url.searchParams.get('sort'), 'sắp xếp') || 'wrong_count').toLowerCase();
    if (SORTS.indexOf(sort) < 0) {
      throw new HttpError(400, 'INVALID_SORT', 'Kiểu sắp xếp không hợp lệ.');
    }
    const limit = intParam(url.searchParams.get('limit'), 1, 100, 50);
    const offset = intParam(url.searchParams.get('offset'), 0, 100000, 0);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const overdueIso = new Date(nowMs - DAY_MS).toISOString();

    const statsRow = await env.DB.prepare(
      'SELECT COUNT(*) AS total, ' +
      ' SUM(CASE WHEN srs_due_at <= ? THEN 1 ELSE 0 END) AS due_count, ' +
      ' SUM(CASE WHEN srs_due_at < ? THEN 1 ELSE 0 END) AS overdue_count, ' +
      ' SUM(CASE WHEN srs_last_reviewed_at IS NULL THEN 1 ELSE 0 END) AS new_count, ' +
      ' SUM(CASE WHEN srs_state = \'learning\' THEN 1 ELSE 0 END) AS learning_count, ' +
      ' SUM(CASE WHEN srs_state = \'review\' THEN 1 ELSE 0 END) AS review_count, ' +
      ' SUM(CASE WHEN srs_state = \'mastered\' THEN 1 ELSE 0 END) AS mastered_count ' +
      'FROM wrong_questions WHERE student_id = ?'
    ).bind(nowIso, overdueIso, studentId).first();

    const stats = {
      total: numberOrZero(statsRow && statsRow.total),
      due: numberOrZero(statsRow && statsRow.due_count),
      overdue: numberOrZero(statsRow && statsRow.overdue_count),
      new: numberOrZero(statsRow && statsRow.new_count),
      learning: numberOrZero(statsRow && statsRow.learning_count),
      review: numberOrZero(statsRow && statsRow.review_count),
      mastered: numberOrZero(statsRow && statsRow.mastered_count)
    };

    const subjectRows = await env.DB.prepare(
      'SELECT subject_id, subject_name, COUNT(*) AS count ' +
      'FROM wrong_questions WHERE student_id = ? ' +
      'GROUP BY subject_id, subject_name ORDER BY subject_name, subject_id'
    ).bind(studentId).all();
    const examRows = await env.DB.prepare(
      'SELECT exam_id, exam_title, subject_id, COUNT(*) AS count ' +
      'FROM wrong_questions WHERE student_id = ? ' +
      'GROUP BY exam_id, exam_title, subject_id ORDER BY exam_title, exam_id'
    ).bind(studentId).all();

    const facets = {
      subjects: (subjectRows && subjectRows.results ? subjectRows.results : []).map(function (row) {
        return {
          id: row.subject_id || '',
          name: row.subject_name || row.subject_id || '',
          count: numberOrZero(row.count)
        };
      }),
      exams: (examRows && examRows.results ? examRows.results : []).map(function (row) {
        return {
          id: row.exam_id || '',
          title: row.exam_title || row.exam_id || '',
          subject_id: row.subject_id || '',
          count: numberOrZero(row.count)
        };
      })
    };

    const where = ['w.student_id = ?'];
    const binds = [studentId];
    if (subjectId) {
      where.push('w.subject_id = ?');
      binds.push(subjectId);
    }
    if (examId) {
      where.push('w.exam_id = ?');
      binds.push(examId);
    }
    if (status === 'due') {
      where.push('w.srs_due_at <= ?');
      binds.push(nowIso);
    } else if (status === 'overdue') {
      where.push('w.srs_due_at < ?');
      binds.push(overdueIso);
    } else if (status === 'new') {
      where.push('w.srs_last_reviewed_at IS NULL');
    } else if (status === 'learning' || status === 'review' || status === 'mastered') {
      where.push('w.srs_state = ?');
      binds.push(status);
    }
    const whereSql = where.join(' AND ');

    let orderSql = 'w.wrong_count DESC, w.last_wrong_at DESC, w.id DESC';
    if (sort === 'recent') orderSql = 'w.last_wrong_at DESC, w.id DESC';
    else if (sort === 'due') orderSql = 'w.srs_due_at ASC, w.id ASC';
    else if (sort === 'random') orderSql = 'RANDOM()';

    const totalRow = await env.DB.prepare(
      'SELECT COUNT(*) AS total FROM wrong_questions w WHERE ' + whereSql
    ).bind(...binds).first();
    const filteredTotal = numberOrZero(totalRow && totalRow.total);

    const rowsResult = await env.DB.prepare(
      'SELECT w.*, s.question_json AS snapshot_question_json ' +
      'FROM wrong_questions w ' +
      'LEFT JOIN question_snapshots s ON s.question_key = w.question_key ' +
      'WHERE ' + whereSql + ' ORDER BY ' + orderSql + ' LIMIT ? OFFSET ?'
    ).bind(...binds, limit, offset).all();

    const items = (rowsResult && rowsResult.results ? rowsResult.results : []).map(function (row) {
      const question = parseJsonColumn(row.snapshot_question_json, null);
      return rowToItem(row, question, nowMs);
    });

    return json({
      ok: true,
      stats: stats,
      facets: facets,
      filtered_total: filteredTotal,
      limit: limit,
      offset: offset,
      items: items
    });
  } catch (error) {
    return handleError(error);
  }
}

export function onRequest() {
  return methodNotAllowed('GET');
}
