#!/usr/bin/env node
/*
 * Kiểm tra migration D1 mà không cần kết nối Cloudflare:
 *   node _system/tools/check-migrations.js
 *
 * - Nạp toàn bộ migrations/*.sql vào SQLite trong bộ nhớ.
 * - Kiểm tra bảng, cột, index, UNIQUE và CHECK constraints.
 * - Chặn các lệnh có thể xóa dữ liệu (DROP TABLE, DELETE FROM, ...).
 *
 * Yêu cầu: Node.js >= 22.5 (module node:sqlite).
 * Không đọc/ghi database thật.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..', '..');
const MIGRATIONS_DIR = path.join(ROOT, '_system', 'migrations');
const errors = [];

function fail(message) {
  errors.push(message);
}

function check(condition, message) {
  if (!condition) fail(message);
}

// 1. Đọc migration theo thứ tự tên file.
let files = [];
try {
  files = fs.readdirSync(MIGRATIONS_DIR)
    .filter(function (name) { return name.endsWith('.sql'); })
    .sort();
} catch (error) {
  fail('Không đọc được thư mục migrations: ' + error.message);
}

if (!files.length) fail('Chưa có file migration .sql nào.');

const db = new DatabaseSync(':memory:');

try {
  for (const file of files) {
    const sqlPath = path.join(MIGRATIONS_DIR, file);
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const withoutComments = sql.replace(/--[^\n]*/g, '');

    if (/\b(DROP\s+TABLE|DROP\s+COLUMN|DELETE\s+FROM|TRUNCATE)\b/i.test(withoutComments)) {
      fail(file + ': chứa lệnh có thể xóa dữ liệu. Migration phải là forward-only và không xóa lịch sử.');
      continue;
    }

    try {
      db.exec(sql);
    } catch (error) {
      fail(file + ': ' + error.message);
    }
  }

  if (!errors.length) {
    // 2. Bảng và cột bắt buộc.
    const columns = db.prepare('PRAGMA table_info(submissions)').all().map(function (row) {
      return row.name;
    });
    const requiredColumns = [
      'id', 'submission_id', 'exam_id', 'exam_title', 'student_name',
      'student_class', 'score', 'total_score', 'answers_json',
      'duration_seconds', 'submitted_at', 'exam_mode', 'exam_version',
      'payload_hash', 'timed_out', 'client_submitted_at'
    ];
    for (const name of requiredColumns) {
      check(columns.indexOf(name) >= 0, 'Thiếu cột submissions.' + name);
    }

    // 3. Index bắt buộc.
    const indexes = db.prepare('PRAGMA index_list(submissions)').all().map(function (row) {
      return row.name;
    });
    [
      'idx_submissions_exam_time',
      'idx_submissions_exam_score',
      'idx_submissions_class_time',
      'idx_submissions_name',
      'idx_submissions_time'
    ].forEach(function (name) {
      check(indexes.indexOf(name) >= 0, 'Thiếu index ' + name);
    });

    // 4. Insert tối thiểu: submitted_at phải tự sinh theo giờ server.
    db.prepare(
      'INSERT INTO submissions ' +
      '(submission_id, exam_id, exam_title, student_name, student_class, ' +
      ' score, total_score, answers_json, duration_seconds) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('sub-0001', 'toan_01', 'Đề Toán THPT số 1', 'Nguyễn Văn A', '12A1',
      8.5, 50, '{"0":2}', 2450);

    const inserted = db.prepare(
      'SELECT id, submitted_at, exam_mode, timed_out FROM submissions WHERE submission_id = ?'
    ).get('sub-0001');

    check(inserted && inserted.id === 1, 'Không đọc lại được bản ghi vừa insert.');
    check(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(inserted.submitted_at),
      'submitted_at không đúng định dạng ISO UTC: ' + inserted.submitted_at);
    check(inserted.exam_mode === 'practice', 'exam_mode mặc định phải là practice.');
    check(inserted.timed_out === 0, 'timed_out mặc định phải là 0.');

    // 5. UNIQUE submission_id.
    let uniqueFired = false;
    try {
      db.prepare(
        'INSERT INTO submissions ' +
        '(submission_id, exam_id, exam_title, score, total_score, answers_json) ' +
        'VALUES (?, ?, ?, ?, ?, ?)'
      ).run('sub-0001', 'toan_01', 'Đề Toán THPT số 1', 0, 50, '{}');
    } catch (error) {
      uniqueFired = true;
    }
    check(uniqueFired, 'UNIQUE(submission_id) không hoạt động.');

    // 6. CHECK constraints.
    const badRows = [
      ['sub-neg-score', -1, 10, 0, 0],
      ['sub-neg-total', 0, -1, 0, 0],
      ['sub-neg-duration', 0, 10, -1, 0],
      ['sub-bad-timeout', 0, 10, 0, 2]
    ];
    badRows.forEach(function (row) {
      let fired = false;
      try {
        db.prepare(
          'INSERT INTO submissions ' +
          '(submission_id, exam_id, exam_title, score, total_score, answers_json, duration_seconds, timed_out) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(row[0], 'toan_01', 'Đề', row[1], row[2], '{}', row[3], row[4]);
      } catch (error) {
        fired = true;
      }
      check(fired, 'CHECK constraint không chặn được dữ liệu sai: ' + row[0]);
    });

    // 7. Query plan cho các truy vấn chính.
    const plans = [
      ['exam_time', 'SELECT * FROM submissions WHERE exam_id = ? ORDER BY submitted_at DESC LIMIT 50', ['x'], 'idx_submissions_exam_time'],
      ['exam_score', 'SELECT * FROM submissions WHERE exam_id = ? ORDER BY score DESC, submitted_at DESC LIMIT 50', ['x'], 'idx_submissions_exam_score'],
      ['class_time', 'SELECT * FROM submissions WHERE student_class = ? ORDER BY submitted_at DESC LIMIT 50', ['x'], 'idx_submissions_class_time'],
      ['time', 'SELECT * FROM submissions ORDER BY submitted_at DESC LIMIT 50', [], 'idx_submissions_time']
    ];
    plans.forEach(function (item) {
      const planStmt = db.prepare('EXPLAIN QUERY PLAN ' + item[1]);
      const detail = planStmt.all(...item[2]).map(function (row) {
        return row.detail;
      }).join(' ');
      check(detail.indexOf(item[3]) >= 0, 'Query ' + item[0] + ' chưa dùng ' + item[3] + ': ' + detail);
    });

    // 8. Bảng lưu trữ + vòng lặp xóa/hoàn tác.
    const archiveColumns = db.prepare('PRAGMA table_info(submissions_archive)').all().map(function (row) {
      return row.name;
    });
    [
      'archive_id', 'batch_token', 'original_id', 'submission_id', 'exam_id',
      'exam_title', 'student_name', 'student_class', 'score', 'total_score',
      'answers_json', 'duration_seconds', 'submitted_at', 'exam_mode',
      'exam_version', 'payload_hash', 'timed_out', 'client_submitted_at',
      'archived_at', 'archived_reason'
    ].forEach(function (name) {
      check(archiveColumns.indexOf(name) >= 0, 'Thiếu cột submissions_archive.' + name);
    });

    const archiveIndexes = db.prepare('PRAGMA index_list(submissions_archive)').all().map(function (row) {
      return row.name;
    });
    [
      'idx_archive_batch',
      'idx_archive_submission',
      'idx_archive_time'
    ].forEach(function (name) {
      check(archiveIndexes.indexOf(name) >= 0, 'Thiếu index ' + name);
    });

    const batchToken = '11111111-2222-3333-4444-555555555555';
    const archiveColumnsSql =
      'batch_token, original_id, submission_id, exam_id, exam_title, ' +
      'student_name, student_class, score, total_score, answers_json, ' +
      'duration_seconds, submitted_at, exam_mode, exam_version, payload_hash, ' +
      'timed_out, client_submitted_at, archived_reason';
    const archiveSelectSql =
      '?, id, submission_id, exam_id, exam_title, ' +
      'student_name, student_class, score, total_score, answers_json, ' +
      'duration_seconds, submitted_at, exam_mode, exam_version, payload_hash, ' +
      'timed_out, client_submitted_at, ?';

    db.exec('BEGIN');
    db.prepare(
      'INSERT INTO submissions_archive (' + archiveColumnsSql + ') ' +
      'SELECT ' + archiveSelectSql + ' FROM submissions WHERE submission_id = ? LIMIT ?'
    ).run(batchToken, 'check-migrations', 'sub-0001', 1);
    db.prepare(
      'DELETE FROM submissions WHERE id IN ' +
      '(SELECT original_id FROM submissions_archive WHERE batch_token = ?)'
    ).run(batchToken);
    db.exec('COMMIT');

    const afterDelete = db.prepare(
      'SELECT COUNT(*) AS total FROM submissions WHERE submission_id = ?'
    ).get('sub-0001');
    check(afterDelete.total === 0, 'Xóa theo batch_token không xóa đúng bản ghi.');

    db.prepare(
      'INSERT OR IGNORE INTO submissions (' +
      'submission_id, exam_id, exam_title, student_name, student_class, ' +
      'score, total_score, answers_json, duration_seconds, submitted_at, ' +
      'exam_mode, exam_version, payload_hash, timed_out, client_submitted_at' +
      ') SELECT ' +
      'submission_id, exam_id, exam_title, student_name, student_class, ' +
      'score, total_score, answers_json, duration_seconds, submitted_at, ' +
      'exam_mode, exam_version, payload_hash, timed_out, client_submitted_at ' +
      'FROM submissions_archive WHERE batch_token = ? ORDER BY archive_id'
    ).run(batchToken);

    const restored = db.prepare(
      'SELECT student_name, score FROM submissions WHERE submission_id = ?'
    ).get('sub-0001');
    check(restored && restored.student_name === 'Nguyễn Văn A',
      'Hoàn tác không khôi phục đúng bản ghi.');
    check(restored && restored.score === 8.5, 'Hoàn tác làm sai điểm.');

    const stillArchived = db.prepare(
      'SELECT COUNT(*) AS total FROM submissions_archive WHERE batch_token = ?'
    ).get(batchToken);
    check(stillArchived.total === 1, 'Archive phải giữ lại bản ghi sau khi hoàn tác.');

    // 9. Bảng rate limit + UPSERT nguyên tử.
    const rateLimitColumns = db.prepare('PRAGMA table_info(rate_limits)').all().map(function (row) {
      return row.name;
    });
    ['bucket_key', 'count', 'window_start', 'expires_at'].forEach(function (name) {
      check(rateLimitColumns.indexOf(name) >= 0, 'Thiếu cột rate_limits.' + name);
    });

    const rateLimitIndexes = db.prepare('PRAGMA index_list(rate_limits)').all().map(function (row) {
      return row.name;
    });
    check(rateLimitIndexes.indexOf('idx_rate_limits_expires') >= 0,
      'Thiếu index idx_rate_limits_expires');

    const upsertRateLimit = db.prepare(
      'INSERT INTO rate_limits (bucket_key, count, window_start, expires_at) ' +
      'VALUES (?, 1, ?, ?) ' +
      'ON CONFLICT(bucket_key) DO UPDATE SET count = rate_limits.count + 1 ' +
      'RETURNING count'
    );
    const firstRateLimit = upsertRateLimit.get('submit:test:0', 0, 1000);
    check(firstRateLimit && firstRateLimit.count === 1,
      'UPSERT rate_limits lần đầu phải trả count=1.');
    const secondRateLimit = upsertRateLimit.get('submit:test:0', 0, 1000);
    check(secondRateLimit && secondRateLimit.count === 2,
      'UPSERT rate_limits lần hai phải trả count=2.');

    db.prepare('DELETE FROM rate_limits WHERE expires_at <= ?').run(1000);
    const remainingRateLimits = db.prepare('SELECT COUNT(*) AS total FROM rate_limits').get();
    check(remainingRateLimits.total === 0, 'Không dọn được bucket rate limit hết hạn.');

    // 10. Ngân hàng câu sai + ôn tập + SRS (0004).
    ['students', 'question_snapshots', 'wrong_questions', 'wrong_question_events', 'review_sessions']
      .forEach(function (name) {
        const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
        check(!!row, 'Thiếu bảng ' + name);
      });

    check(columns.indexOf('student_id') >= 0, 'Thiếu cột submissions.student_id');

    const wqColumns = db.prepare('PRAGMA table_info(wrong_questions)').all().map(function (row) {
      return row.name;
    });
    [
      'student_id', 'question_key', 'wrong_count', 'last_selected_answer_json',
      'first_wrong_at', 'last_wrong_at', 'last_attempt_at', 'last_outcome',
      'srs_ease', 'srs_interval_days', 'srs_repetitions', 'srs_lapses',
      'srs_state', 'srs_due_at', 'srs_last_reviewed_at', 'srs_last_event_key'
    ].forEach(function (name) {
      check(wqColumns.indexOf(name) >= 0, 'Thiếu cột wrong_questions.' + name);
    });

    const wqeColumns = db.prepare('PRAGMA table_info(wrong_question_events)').all().map(function (row) {
      return row.name;
    });
    [
      'event_key', 'student_id', 'question_key', 'session_id', 'source',
      'submission_id', 'selected_answer_json', 'correct_answer_json',
      'correct', 'outcome', 'is_mistake', 'rating', 'requested_rating',
      'duration_ms', 'created_at'
    ].forEach(function (name) {
      check(wqeColumns.indexOf(name) >= 0, 'Thiếu cột wrong_question_events.' + name);
    });

    const sessionColumns = db.prepare('PRAGMA table_info(review_sessions)').all().map(function (row) {
      return row.name;
    });
    [
      'id', 'student_id', 'mode', 'filters_json', 'total_questions',
      'answered_count', 'correct_count', 'wrong_count', 'started_at', 'completed_at'
    ].forEach(function (name) {
      check(sessionColumns.indexOf(name) >= 0, 'Thiếu cột review_sessions.' + name);
    });

    const expectedIndexes = {
      students: ['idx_students_class_name'],
      submissions: ['idx_submissions_student_time'],
      wrong_questions: [
        'idx_wq_student_due', 'idx_wq_student_subject', 'idx_wq_student_exam',
        'idx_wq_student_wrong_count', 'idx_wq_student_recent'
      ],
      wrong_question_events: ['idx_wqe_student_time', 'idx_wqe_student_question', 'idx_wqe_session'],
      review_sessions: ['idx_review_sessions_student']
    };
    Object.keys(expectedIndexes).forEach(function (table) {
      const names = db.prepare('PRAGMA index_list(' + table + ')').all().map(function (row) {
        return row.name;
      });
      expectedIndexes[table].forEach(function (name) {
        check(names.indexOf(name) >= 0, 'Thiếu index ' + table + '.' + name);
      });
    });

    // Trigger: event mới cập nhật wrong_questions; event trùng bị bỏ qua hoàn toàn.
    const qKey = 'a'.repeat(64);
    db.prepare(
      'INSERT INTO question_snapshots ' +
      '(question_key, question_type, points, subject_id, subject_name, question_json, correct_answer_json) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(qKey, 'single', 0.25, 'toan', 'Toán', '{"type":"single","options":["A","B"],"correct":0}', '0');

    const insertEvent = db.prepare(
      'INSERT OR IGNORE INTO wrong_question_events ' +
      '(event_key, student_id, question_key, source, submission_id, subject_id, subject_name, ' +
      ' exam_id, exam_title, selected_answer_json, correct_answer_json, correct, outcome, is_mistake, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );

    const t1 = '2026-01-01T10:00:00.000Z';
    const firstInsert = insertEvent.run('exam:sub-1:' + qKey, 'st-1', qKey, 'exam', 'sub-1',
      'toan', 'Toán', 'toan_01', 'Đề Toán', '1', '0', 0, 'wrong', 1, t1);
    check(firstInsert.changes === 1, 'Không chèn được event sai đầu tiên.');
    const row1 = db.prepare('SELECT * FROM wrong_questions WHERE student_id = ? AND question_key = ?').get('st-1', qKey);
    check(row1 && row1.wrong_count === 1 && row1.last_outcome === 'wrong', 'Trigger không tạo wrong_questions đúng sau event sai.');
    check(row1 && row1.question_type === 'single' && Math.abs(row1.points - 0.25) < 1e-9,
      'Trigger không lấy question_type/points từ snapshot.');

    const dupInsert = insertEvent.run('exam:sub-1:' + qKey, 'st-1', qKey, 'exam', 'sub-1',
      'toan', 'Toán', 'toan_01', 'Đề Toán', '1', '0', 0, 'wrong', 1, t1);
    check(dupInsert.changes === 0, 'event_key trùng phải bị INSERT OR IGNORE bỏ qua.');
    const rowAfterDup = db.prepare('SELECT wrong_count FROM wrong_questions WHERE student_id = ? AND question_key = ?').get('st-1', qKey);
    check(rowAfterDup && rowAfterDup.wrong_count === 1, 'Event trùng không được tăng wrong_count.');

    // Câu đúng trong bài thi chỉ cập nhật lần làm gần nhất, không đổi SRS/wrong_count.
    const reviewDue = '2026-02-01T10:00:00.000Z';
    db.prepare(
      'UPDATE wrong_questions SET wrong_count = 3, srs_state = ?, srs_repetitions = 3, ' +
      ' srs_interval_days = 25, srs_ease = 2.6, srs_due_at = ?, srs_last_reviewed_at = ?, srs_last_event_key = ? ' +
      'WHERE student_id = ? AND question_key = ?'
    ).run('mastered', reviewDue, t1, 'client:st-1:evt-old', 'st-1', qKey);
    const t2 = '2026-01-02T10:00:00.000Z';
    insertEvent.run('exam:sub-2:' + qKey, 'st-1', qKey, 'exam', 'sub-2',
      'toan', 'Toán', 'toan_01', 'Đề Toán', '0', '0', 1, 'correct', 0, t2);
    const row2 = db.prepare('SELECT * FROM wrong_questions WHERE student_id = ? AND question_key = ?').get('st-1', qKey);
    check(row2.wrong_count === 3 && row2.last_outcome === 'correct' && row2.last_attempt_at === t2,
      'Câu đúng bài thi phải cập nhật last_outcome/last_attempt_at, không tăng wrong_count.');
    check(row2.srs_state === 'mastered' && row2.srs_repetitions === 3 &&
      Math.abs(row2.srs_interval_days - 25) < 1e-9 && row2.srs_due_at === reviewDue,
      'Câu đúng bài thi không được đổi lịch SRS hay đánh dấu mastered.');

    // Câu sai trong bài thi đặt lại tiến độ SRS về learning, due ngay lúc nộp.
    const t3 = '2026-01-03T10:00:00.000Z';
    insertEvent.run('exam:sub-3:' + qKey, 'st-1', qKey, 'exam', 'sub-3',
      'toan', 'Toán', 'toan_01', 'Đề Toán', '1', '0', 0, 'wrong', 1, t3);
    const row3 = db.prepare('SELECT * FROM wrong_questions WHERE student_id = ? AND question_key = ?').get('st-1', qKey);
    check(row3.wrong_count === 4 && row3.last_outcome === 'wrong' && row3.last_wrong_at === t3,
      'Câu sai bài thi phải tăng wrong_count và cập nhật last_wrong_at.');
    check(row3.srs_state === 'learning' && row3.srs_repetitions === 0 &&
      row3.srs_interval_days === 0 && row3.srs_due_at === t3,
      'Câu sai bài thi phải đặt lại SRS về learning/reps=0/interval=0/due=created_at.');

    // Ôn thủ công: tăng wrong_count nếu sai nhưng KHÔNG đổi lịch SRS.
    db.prepare(
      'UPDATE wrong_questions SET srs_state = ?, srs_repetitions = 2, srs_interval_days = 6, ' +
      ' srs_due_at = ?, srs_last_reviewed_at = ? WHERE student_id = ? AND question_key = ?'
    ).run('review', reviewDue, t1, 'st-1', qKey);
    const t4 = '2026-01-04T10:00:00.000Z';
    insertEvent.run('client:st-1:evt-manual-1', 'st-1', qKey, 'manual', null,
      'toan', 'Toán', 'toan_01', 'Đề Toán', '1', '0', 0, 'wrong', 1, t4);
    const row4 = db.prepare('SELECT * FROM wrong_questions WHERE student_id = ? AND question_key = ?').get('st-1', qKey);
    check(row4.wrong_count === 5 && row4.srs_state === 'review' &&
      row4.srs_repetitions === 2 && row4.srs_interval_days === 6 && row4.srs_due_at === reviewDue,
      'Ôn thủ công không được thay đổi lịch SRS.');

    const t5 = '2026-01-05T10:00:00.000Z';
    insertEvent.run('client:st-1:evt-srs-1', 'st-1', qKey, 'srs', null,
      'toan', 'Toán', 'toan_01', 'Đề Toán', '0', '0', 1, 'correct', 0, t5);
    const row5 = db.prepare('SELECT * FROM wrong_questions WHERE student_id = ? AND question_key = ?').get('st-1', qKey);
    check(row5.wrong_count === 5 && row5.last_outcome === 'correct' && row5.srs_due_at === reviewDue,
      'Event SRS không được tự đổi wrong_count hay lịch SRS (API review tự cập nhật có kiểm soát).');

    // UNIQUE(student_id, question_key) và CHECK constraints của bảng mới.
    let wqUniqueFired = false;
    try {
      db.prepare(
        'INSERT INTO wrong_questions (student_id, question_key, srs_state) VALUES (?, ?, ?)'
      ).run('st-1', qKey, 'new');
    } catch (error) { wqUniqueFired = true; }
    check(wqUniqueFired, 'UNIQUE(student_id, question_key) không hoạt động.');

    const badWq = [
      ['st-bad-1', 'ease', 'INSERT INTO wrong_questions (student_id, question_key, srs_ease) VALUES (?, ?, 1.0)'],
      ['st-bad-2', 'state', "INSERT INTO wrong_questions (student_id, question_key, srs_state) VALUES (?, ?, 'done')"],
      ['st-bad-3', 'outcome', "INSERT INTO wrong_questions (student_id, question_key, last_outcome) VALUES (?, ?, 'maybe')"]
    ];
    badWq.forEach(function (item) {
      let fired = false;
      try {
        db.prepare(item[2]).run(item[0], qKey);
      } catch (error) { fired = true; }
      check(fired, 'CHECK constraint wrong_questions không chặn: ' + item[1]);
    });

    let badEventFired = false;
    try {
      db.prepare(
        'INSERT INTO wrong_question_events ' +
        '(event_key, student_id, question_key, source, correct, outcome, is_mistake, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run('client:st-1:evt-bad-source', 'st-1', qKey, 'unknown', 1, 'correct', 0, '2026-01-06T10:00:00.000Z');
    } catch (error) { badEventFired = true; }
    check(badEventFired, 'CHECK source của wrong_question_events không hoạt động.');

    let badSessionFired = false;
    try {
      db.prepare('INSERT INTO review_sessions (id, student_id, mode, total_questions) VALUES (?, ?, ?, ?)')
        .run('rev_bad', 'st-1', 'other', 1);
    } catch (error) { badSessionFired = true; }
    check(badSessionFired, 'CHECK mode của review_sessions không hoạt động.');

    if (!errors.length) {
      console.log('Đã nạp: ' + files.join(', '));
      console.log('Cột (' + columns.length + '): ' + columns.join(', '));
      console.log('Index: ' + indexes.join(', '));
      console.log('submitted_at mặc định: ' + inserted.submitted_at);
      console.log('Archive: ' + archiveColumns.length + ' cột, xóa/hoàn tác OK');
      console.log('Rate limits: ' + rateLimitColumns.length + ' cột, UPSERT/dọn hết hạn OK');
      console.log('Ngân hàng câu sai: ' + wqColumns.length + ' cột wrong_questions, trigger/UNIQUE/CHECK OK');
      console.log('KẾT QUẢ: OK');
    }
  }
} finally {
  db.close();
}

if (errors.length) {
  console.error('KẾT QUẢ: LỖI');
  errors.forEach(function (message) {
    console.error('- ' + message);
  });
  process.exitCode = 1;
}
