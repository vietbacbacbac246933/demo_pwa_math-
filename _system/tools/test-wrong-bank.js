#!/usr/bin/env node
/*
 * Kiểm thử tích hợp Ngân hàng câu sai + Ôn thủ công + SRS trên Wrangler local.
 * Yêu cầu: đã chạy `npx wrangler d1 migrations apply results-db --local`
 * và `npx wrangler pages dev . --port 8788` (hoặc TEST_BASE_URL).
 *
 *   node _system/tools/test-wrong-bank.js
 *
 * Chỉ ghi vào D1 local; mọi học sinh dùng tên/lớp/token riêng cho lần chạy.
 * Không in token hay nội dung bài làm.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BASE = (process.env.TEST_BASE_URL || 'http://127.0.0.1:8788').replace(/\/+$/, '');
const ROOT = path.resolve(__dirname, '..', '..');
const IS_LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(new URL(BASE).hostname);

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

function section(name) {
  console.log('\n== ' + name + ' ==');
}

function loadGenerated(rel, names) {
  let source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  names.forEach(function (name) {
    source = source.replace(new RegExp('export const ' + name + ' ='), 'const ' + name + ' =');
  });
  // eslint-disable-next-line no-new-func
  return new Function(source + '\nreturn { ' + names.map(function (n) {
    return n + ': ' + n;
  }).join(', ') + ' };')();
}

const { EXAMS, EXAM_LIST } = loadGenerated('functions/_lib/exam-data.js', ['EXAMS', 'EXAM_LIST']);
const { QUESTION_SNAPSHOTS } = loadGenerated('functions/_lib/question-content.js', ['QUESTION_SNAPSHOTS']);

function uuid() {
  return crypto.randomUUID();
}

function tokenOf() {
  return 'stu_' + crypto.randomBytes(32).toString('base64url');
}

function makeTokenEventId(prefix) {
  return (prefix + '_' + crypto.randomBytes(9).toString('hex')).slice(0, 60);
}

async function api(pathname, options) {
  const opts = options || {};
  const headers = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers['X-Student-Token'] = opts.token;
  if (opts.authorization) headers.Authorization = opts.authorization;
  const response = await fetch(BASE + pathname, {
    method: opts.method || 'GET',
    headers: headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (error) {}
  return {
    status: response.status,
    ok: response.ok,
    text: text,
    json: json,
    code: json && json.error ? json.error.code : ''
  };
}

function correctAnswerFor(q) {
  if (q.type === 'single') return q.correct;
  if (q.type === 'multi') return q.correctList.slice();
  if (q.type === 'truefalse') return q.correctTF.slice();
  if (q.type === 'shortanswer') return q.correctAnswer;
  return '';
}

function optionCountOf(q) {
  return Array.isArray(q.options) ? q.options.length : (Number(q.options) || 0);
}

function wrongAnswerFor(q) {
  if (q.type === 'single') return (q.correct + 1) % optionCountOf(q);
  if (q.type === 'multi') {
    for (let i = 0; i < optionCountOf(q); i += 1) {
      if (q.correctList.indexOf(i) < 0) return [i];
    }
    return [0];
  }
  if (q.type === 'truefalse') return q.correctTF.map(function (v) { return !v; });
  if (q.type === 'shortanswer') {
    const text = String(q.correctAnswer);
    return text === '999999' ? '888888' : '999999';
  }
  return '';
}

function allAnswers(exam, correct) {
  const answers = {};
  exam.questions.forEach(function (q, index) {
    answers[index] = correct ? correctAnswerFor(q) : wrongAnswerFor(q);
  });
  return answers;
}

function newSubmission(examId, answers, name, className, token) {
  const body = {
    submission_id: uuid(),
    exam_id: examId,
    student_name: name,
    student_class: className,
    answers: answers,
    duration_seconds: 600,
    timed_out: false
  };
  if (token) body.student_token = token;
  return body;
}

async function getBank(token, query) {
  return api('/api/wrong-questions' + (query ? '?' + query : ''), { token: token });
}

async function main() {
  console.log('Kiểm thử ngân hàng câu sai: ' + BASE);
  if (!IS_LOCAL) {
    console.log('CẢNH BÁO: test-wrong-bank chỉ dành cho dev server local.');
  }

  const runId = Date.now().toString(36).toUpperCase();
  const className = ('WB' + runId).slice(0, 20);
  const examId = EXAMS.toan_02 ? 'toan_02' : EXAM_LIST[0].id;
  const exam = EXAMS[examId];
  const snapshots = QUESTION_SNAPSHOTS[examId] || [];
  const uniqueKeys = new Set(snapshots.map(function (s) { return s.key; }));
  const expectedQuestions = uniqueKeys.size;

  const tokenA = tokenOf();
  const tokenB = tokenOf();
  const tokenE = tokenOf();
  const nameA = 'Học sinh A ' + runId;
  const nameB = 'Học sinh B ' + runId;
  const nameE = 'Học sinh E ' + runId;

  /* ---------------------------------------------------------------- */
  section('Kiểm tra công khai & xác thực hồ sơ');

  const health = await api('/api/health');
  check('GET /api/health trả 200', health.status === 200 && health.json && health.json.ok === true);
  const examsPublic = await api('/api/exams');
  check('GET /api/exams vẫn hoạt động, không lộ đáp án',
    examsPublic.status === 200 && examsPublic.json && Array.isArray(examsPublic.json.exams) &&
    examsPublic.text.indexOf('"correct"') < 0 && examsPublic.text.indexOf('correctList') < 0);

  const bankNoToken = await api('/api/wrong-questions');
  check('GET ngân hàng thiếu token trả 401', bankNoToken.status === 401 && bankNoToken.code === 'STUDENT_AUTH_REQUIRED');
  const bankBadToken = await api('/api/wrong-questions', { token: 'bad-token' });
  check('GET ngân hàng token sai định dạng trả 401', bankBadToken.status === 401 && bankBadToken.code === 'STUDENT_AUTH_INVALID');
  const tokenUnregistered = tokenOf();
  const bankUnregistered = await api('/api/wrong-questions', { token: tokenUnregistered });
  check('GET ngân hàng token hợp lệ nhưng chưa đăng ký trả 401 STUDENT_NOT_REGISTERED',
    bankUnregistered.status === 401 && bankUnregistered.code === 'STUDENT_NOT_REGISTERED');

  const regNoToken = await api('/api/student/register', {
    method: 'POST',
    body: { student_name: 'X', student_class: 'Y' }
  });
  check('POST đăng ký thiếu token trả 401', regNoToken.status === 401);

  const regA = await api('/api/student/register', {
    method: 'POST',
    token: tokenA,
    body: { student_name: nameA, student_class: className }
  });
  check('Đăng ký học sinh A trả 201 created=true',
    regA.status === 201 && regA.json && regA.json.created === true && regA.json.student &&
    regA.json.student.student_name === nameA && regA.json.student.student_class === className);
  const regA2 = await api('/api/student/register', {
    method: 'POST',
    token: tokenA,
    body: { student_name: nameA, student_class: className }
  });
  check('Đăng ký lại cùng token trả 200 created=false',
    regA2.status === 200 && regA2.json && regA2.json.created === false);
  check('Không lộ token_hash/token trong phản hồi đăng ký', regA.text.indexOf('token_hash') < 0 && regA.text.indexOf(tokenA) < 0);

  const meA = await api('/api/student/me', { token: tokenA });
  check('GET /api/student/me trả đúng hồ sơ A',
    meA.status === 200 && meA.json && meA.json.student && meA.json.student.student_name === nameA);

  await api('/api/student/register', {
    method: 'POST', token: tokenB, body: { student_name: nameB, student_class: className }
  });
  await api('/api/student/register', {
    method: 'POST', token: tokenE, body: { student_name: nameE, student_class: className }
  });

  /* ---------------------------------------------------------------- */
  section('Tự động lưu câu sai sau khi nộp bài');

  const wrongAll = allAnswers(exam, false);
  const correctAll = allAnswers(exam, true);

  const submitA = await api('/api/submit', {
    method: 'POST',
    body: newSubmission(examId, wrongAll, nameA, className, tokenA)
  });
  check('Nộp bài sai toàn bộ với token A trả 201', submitA.status === 201 && submitA.json && submitA.json.ok === true,
    'status=' + submitA.status);
  check('wrong_recorded = số câu sai duy nhất', submitA.json && submitA.json.wrong_recorded === expectedQuestions,
    'got=' + (submitA.json && submitA.json.wrong_recorded) + ', expected=' + expectedQuestions);
  check('Phản hồi /api/submit không lộ đáp án đúng',
    submitA.text.indexOf('"correct"') < 0 && submitA.text.indexOf('correctList') < 0);
  check('Không trả lại student_token khi client đã gửi token',
    submitA.json && submitA.json.student_token === undefined);

  const bankA1 = await getBank(tokenA, 'limit=100&sort=wrong_count');
  check('Ngân hàng A có đúng số câu sai', bankA1.status === 200 && bankA1.json &&
    bankA1.json.filtered_total === expectedQuestions && bankA1.json.stats.total === expectedQuestions &&
    bankA1.json.items.length === expectedQuestions,
    'total=' + (bankA1.json && bankA1.json.filtered_total));
  check('Thống kê ban đầu: tất cả là câu mới/đến hạn',
    bankA1.json && bankA1.json.stats.new === expectedQuestions &&
    bankA1.json.stats.due === expectedQuestions && bankA1.json.stats.mastered === 0 &&
    bankA1.json.stats.overdue === 0);
  check('Facets có môn và đề của câu sai',
    bankA1.json && bankA1.json.facets && bankA1.json.facets.subjects.some(function (s) {
      return s.id === exam.subjectId && s.count === expectedQuestions;
    }) && bankA1.json.facets.exams.some(function (e) {
      return e.id === examId && e.count === expectedQuestions;
    }));

  const firstItem = bankA1.json.items[0];
  check('Item có snapshot nội dung, đáp án đúng, SRS và trạng thái',
    !!(firstItem && firstItem.question && typeof firstItem.question.question === 'string' &&
      firstItem.question.question.length > 0 &&
      firstItem.correct_answer !== undefined &&
      firstItem.srs && firstItem.status &&
      firstItem.wrong_count === 1 && firstItem.last_outcome === 'wrong' &&
      firstItem.status.is_new === true && firstItem.status.due === true));

  // Học sinh B nộp bài bỏ trống: mọi câu là chưa trả lời => vẫn là câu sai, tách riêng khỏi A.
  const submitB = await api('/api/submit', {
    method: 'POST',
    body: newSubmission(examId, {}, nameB, className, tokenB)
  });
  check('Nộp bài bỏ trống với token B trả 201 và ghi nhận đủ câu chưa trả lời',
    submitB.status === 201 && submitB.json && submitB.json.wrong_recorded === expectedQuestions);
  const bankB1 = await getBank(tokenB, 'limit=100');
  check('Ngân hàng B có đúng số câu của B', bankB1.json && bankB1.json.stats.total === expectedQuestions);
  check('Câu bỏ trống có outcome unanswered, last_selected_answer=null',
    bankB1.json && bankB1.json.items.every(function (item) {
      return item.last_outcome === 'unanswered' && item.last_selected_answer === null && item.wrong_count === 1;
    }));
  const bankA1b = await getBank(tokenA, 'limit=100');
  check('Dữ liệu A không bị ảnh hưởng bởi B',
    bankA1b.json && bankA1b.json.stats.total === expectedQuestions &&
    bankA1b.json.items.every(function (item) { return item.last_outcome === 'wrong'; }));

  const bankE0 = await getBank(tokenE);
  check('Học sinh E chưa nộp bài có ngân hàng rỗng',
    bankE0.status === 200 && bankE0.json && bankE0.json.stats.total === 0 && bankE0.json.filtered_total === 0);
  check('Học sinh E không đọc được câu của A',
    bankE0.json && Array.isArray(bankE0.json.items) && bankE0.json.items.length === 0);

  /* ---------------------------------------------------------------- */
  section('Chống trùng lượt nộp & trừ điểm danh sách câu');

  const dupBody = newSubmission(examId, wrongAll, nameA, className, tokenA);
  const firstDupSubmit = await api('/api/submit', { method: 'POST', body: dupBody });
  const beforeDupTotal = await getBank(tokenA, 'limit=100');
  const secondDupSubmit = await api('/api/submit', { method: 'POST', body: dupBody });
  check('Gửi lại cùng submission_id trả 200 duplicate=true, wrong_recorded=0',
    secondDupSubmit.status === 200 && secondDupSubmit.json && secondDupSubmit.json.duplicate === true &&
    secondDupSubmit.json.wrong_recorded === 0,
    'status=' + secondDupSubmit.status);
  const afterDupTotal = await getBank(tokenA, 'limit=100');
  check('Gửi lại cùng submission không nhân đôi ngân hàng hay wrong_count',
    firstDupSubmit.status === 201 && afterDupTotal.json.stats.total === expectedQuestions &&
    beforeDupTotal.json.items.every(function (before) {
      const after = afterDupTotal.json.items.find(function (x) { return x.question_key === before.question_key; });
      return after && after.wrong_count === before.wrong_count;
    }));

  /* ---------------------------------------------------------------- */
  section('Làm lại đề đúng: chỉ cập nhật lần làm gần nhất, không tăng sai/không đổi SRS');

  const beforeRetake = await getBank(tokenA, 'limit=100');
  const beforeMap = new Map(beforeRetake.json.items.map(function (item) { return [item.question_key, item]; }));
  const retake = await api('/api/submit', {
    method: 'POST',
    body: newSubmission(examId, correctAll, nameA, className, tokenA)
  });
  check('Nộp lại đề đúng toàn bộ trả 201', retake.status === 201 && retake.json && retake.json.duplicate === false);
  const afterRetake = await getBank(tokenA, 'limit=100');
  const afterRetakeMap = new Map(afterRetake.json.items.map(function (item) { return [item.question_key, item]; }));
  check('Làm lại đúng không tăng tổng câu sai', afterRetake.json.stats.total === expectedQuestions);
  check('Mọi câu chuyển last_outcome=correct, không tăng wrong_count, không reset SRS',
    afterRetake.json.items.every(function (item) {
      const before = beforeMap.get(item.question_key);
      return before && item.last_outcome === 'correct' && item.wrong_count === before.wrong_count &&
        item.srs.state === before.srs.state && item.srs.repetitions === before.srs.repetitions &&
        item.srs.due_at === before.srs.due_at && item.srs.last_reviewed_at === before.srs.last_reviewed_at;
    }));
  check('last_attempt_at được cập nhật sau khi làm lại',
    afterRetake.json.items.every(function (item) {
      const before = beforeMap.get(item.question_key);
      return before && item.last_attempt_at && item.last_attempt_at >= before.last_attempt_at;
    }));

  /* ---------------------------------------------------------------- */
  section('Bộ lọc, sắp xếp, phân trang ngân hàng');

  const bySubject = await getBank(tokenA, 'subject_id=' + encodeURIComponent(exam.subjectId) + '&limit=100');
  check('Lọc theo môn trả đúng câu của môn',
    bySubject.status === 200 && bySubject.json.filtered_total === expectedQuestions &&
    bySubject.json.items.every(function (item) { return item.subject_id === exam.subjectId; }));
  const byExam = await getBank(tokenA, 'exam_id=' + encodeURIComponent(examId) + '&limit=100');
  check('Lọc theo đề trả đúng câu của đề',
    byExam.status === 200 && byExam.json.filtered_total === expectedQuestions &&
    byExam.json.items.every(function (item) { return item.exam_id === examId; }));
  const otherSubject = await getBank(tokenA, 'subject_id=khong_ton_tai');
  check('Lọc môn không có trả rỗng', otherSubject.status === 200 && otherSubject.json.filtered_total === 0);

  const sortRecent = await getBank(tokenA, 'sort=recent&limit=100');
  const recentTimes = sortRecent.json.items.map(function (item) { return item.last_wrong_at || ''; });
  check('sort=recent sắp xếp giảm dần theo last_wrong_at',
    sortRecent.status === 200 && recentTimes.every(function (value, i) {
      return i === 0 || recentTimes[i - 1] >= value;
    }));
  const sortDue = await getBank(tokenA, 'sort=due&limit=100');
  const dueTimes = sortDue.json.items.map(function (item) { return item.srs.due_at || ''; });
  check('sort=due sắp xếp tăng dần theo hạn ôn',
    sortDue.status === 200 && dueTimes.every(function (value, i) {
      return i === 0 || dueTimes[i - 1] <= value;
    }));

  const page1 = await getBank(tokenA, 'limit=5&offset=0&sort=wrong_count');
  const page2 = await getBank(tokenA, 'limit=5&offset=5&sort=wrong_count');
  const pageKeys1 = (page1.json && page1.json.items || []).map(function (item) { return item.question_key; });
  const pageKeys2 = (page2.json && page2.json.items || []).map(function (item) { return item.question_key; });
  check('Phân trang limit/offset trả đúng số lượng và không trùng',
    page1.status === 200 && page2.status === 200 &&
    page1.json.items.length === 5 && page2.json.items.length === 5 &&
    page1.json.filtered_total === expectedQuestions &&
    pageKeys1.every(function (key) { return pageKeys2.indexOf(key) < 0; }));

  const sortedWrong = await getBank(tokenA, 'sort=wrong_count&limit=100');
  const wrongCounts = sortedWrong.json.items.map(function (item) { return item.wrong_count; });
  check('sort=wrong_count sắp xếp giảm dần', wrongCounts.every(function (value, i) {
    return i === 0 || wrongCounts[i - 1] >= value;
  }));

  const badStatus = await getBank(tokenA, 'status=khong_hop_le');
  check('status không hợp lệ trả 400', badStatus.status === 400 && badStatus.code === 'INVALID_STATUS');
  const badSort = await getBank(tokenA, 'sort=khong_hop_le');
  check('sort không hợp lệ trả 400', badSort.status === 400 && badSort.code === 'INVALID_SORT');
  const overdueFilter = await getBank(tokenA, 'status=overdue');
  check('Bộ lọc overdue hoạt động (chưa có câu quá hạn 24h)',
    overdueFilter.status === 200 && overdueFilter.json.filtered_total === 0);
  const newFilter = await getBank(tokenA, 'status=new&limit=100');
  check('Bộ lọc new trả các câu chưa ôn SRS',
    newFilter.status === 200 && newFilter.json.filtered_total === expectedQuestions &&
    newFilter.json.items.every(function (item) { return item.status.is_new === true; }));

  /* ---------------------------------------------------------------- */
  section('Ôn thủ công: phiên, chấm điểm, lịch sử, chống gửi trùng');

  const itemsA = afterRetake.json.items;
  const singleItems = itemsA.filter(function (item) { return item.question && item.question.type === 'single'; });
  check('Có đủ câu trắc nghiệm một đáp án để kiểm thử', singleItems.length >= 8, 'count=' + singleItems.length);

  const q1 = singleItems[0];
  const q1Wrong = wrongAnswerFor(q1.question);
  const q1Correct = correctAnswerFor(q1.question);
  const q2 = singleItems[1];
  const q2Correct = correctAnswerFor(q2.question);

  const reviewNoToken = await api('/api/wrong-questions/review', {
    method: 'POST', body: { mode: 'manual', question_key: q1.question_key, answer: q1Correct }
  });
  check('POST review thiếu token trả 401', reviewNoToken.status === 401);

  const createManual = await api('/api/review/sessions', {
    method: 'POST',
    token: tokenA,
    body: { mode: 'manual', total_questions: 2, filters: { subject_id: exam.subjectId, exam_id: examId, sort: 'wrong_count', count: '10' } }
  });
  check('Tạo phiên ôn thủ công trả 201', createManual.status === 201 && createManual.json &&
    createManual.json.session && /^rev_/.test(createManual.json.session.id));
  const manualSessionId = createManual.json.session.id;

  const manualEvent1 = makeTokenEventId('manual');
  const manualPayload1 = {
    mode: 'manual',
    question_key: q1.question_key,
    answer: q1Wrong,
    event_id: manualEvent1,
    session_id: manualSessionId,
    duration_ms: 1234
  };
  const manualWrong = await api('/api/wrong-questions/review', { method: 'POST', token: tokenA, body: manualPayload1 });
  check('Ôn thủ công trả lời sai trả 201, grading sai, không có srs',
    manualWrong.status === 201 && manualWrong.json && manualWrong.json.duplicate === false &&
    manualWrong.json.grading && manualWrong.json.grading.correct === false &&
    manualWrong.json.grading.outcome === 'wrong' && manualWrong.json.srs === null,
    'status=' + manualWrong.status + ', code=' + manualWrong.code);
  check('Ôn thủ công sai tăng wrong_count và giữ nguyên lịch SRS',
    manualWrong.json && manualWrong.json.question &&
    manualWrong.json.question.wrong_count === q1.wrong_count + 1 &&
    manualWrong.json.question.last_outcome === 'wrong' &&
    manualWrong.json.question.srs.state === q1.srs.state &&
    manualWrong.json.question.srs.repetitions === q1.srs.repetitions &&
    manualWrong.json.question.srs.due_at === q1.srs.due_at &&
    manualWrong.json.question.srs.last_reviewed_at === q1.srs.last_reviewed_at);
  check('Phiên thủ công cập nhật answered/wrong_count',
    manualWrong.json.session && manualWrong.json.session.answered_count === 1 &&
    manualWrong.json.session.correct_count === 0 && manualWrong.json.session.wrong_count === 1);

  const manualDup = await api('/api/wrong-questions/review', { method: 'POST', token: tokenA, body: manualPayload1 });
  check('Gửi lại cùng event_id trả 200 duplicate=true, không tăng wrong_count',
    manualDup.status === 200 && manualDup.json && manualDup.json.duplicate === true &&
    manualDup.json.question.wrong_count === q1.wrong_count + 1 &&
    manualDup.json.session.answered_count === 1,
    'status=' + manualDup.status);
  const manualHistoryQ1 = await api('/api/wrong-questions/history?question_key=' + q1.question_key, { token: tokenA });
  const manualQ1Events = manualHistoryQ1.json && manualHistoryQ1.json.items
    ? manualHistoryQ1.json.items.filter(function (e) { return e.source === 'manual'; })
    : [];
  check('Event trùng không được ghi vào lịch sử', manualQ1Events.length === 1);

  const manualCorrect = await api('/api/wrong-questions/review', {
    method: 'POST',
    token: tokenA,
    body: {
      mode: 'manual', question_key: q2.question_key, answer: q2Correct,
      event_id: makeTokenEventId('manual'), session_id: manualSessionId, duration_ms: 900
    }
  });
  check('Ôn thủ công trả lời đúng không tăng wrong_count, cập nhật last_outcome=correct',
    manualCorrect.status === 201 && manualCorrect.json.grading.correct === true &&
    manualCorrect.json.question.wrong_count === q2.wrong_count &&
    manualCorrect.json.question.last_outcome === 'correct' &&
    manualCorrect.json.question.srs.state === q2.srs.state &&
    manualCorrect.json.session.correct_count === 1 && manualCorrect.json.session.wrong_count === 1);

  // Dùng lại event_id của câu khác phải bị từ chối thay vì trả nhầm kết quả.
  const conflictEvent = await api('/api/wrong-questions/review', {
    method: 'POST',
    token: tokenA,
    body: {
      mode: 'manual', question_key: q2.question_key, answer: q2Correct,
      event_id: manualEvent1, session_id: manualSessionId
    }
  });
  check('Dùng lại event_id cho câu khác trả 409 EVENT_ID_CONFLICT',
    conflictEvent.status === 409 && conflictEvent.code === 'EVENT_ID_CONFLICT');

  const completeManual = await api('/api/review/sessions', {
    method: 'POST', token: tokenA, body: { action: 'complete', session_id: manualSessionId }
  });
  check('Đóng phiên thủ công trả completed_at và đúng thống kê',
    completeManual.status === 200 && completeManual.json.session.completed_at &&
    completeManual.json.session.answered_count === 2 && completeManual.json.session.correct_count === 1 &&
    completeManual.json.session.wrong_count === 1);

  const sessionsA = await api('/api/review/sessions?limit=20', { token: tokenA });
  check('GET phiên ôn tập của A có phiên vừa tạo',
    sessionsA.status === 200 && sessionsA.json.sessions.some(function (s) { return s.id === manualSessionId; }));

  // Cách ly phiên giữa học sinh A và B.
  const createSessionB = await api('/api/review/sessions', {
    method: 'POST', token: tokenB, body: { mode: 'manual', total_questions: 1, filters: { count: 1 } }
  });
  const sessionBId = createSessionB.json && createSessionB.json.session.id;
  const sessionsB = await api('/api/review/sessions?limit=20', { token: tokenB });
  check('Học sinh B không thấy phiên của A',
    createSessionB.status === 201 && sessionsB.json.sessions.every(function (s) { return s.id !== manualSessionId; }));
  const crossSession = await api('/api/wrong-questions/review', {
    method: 'POST',
    token: tokenA,
    body: {
      mode: 'manual', question_key: q1.question_key, answer: q1Correct,
      event_id: makeTokenEventId('cross'), session_id: sessionBId
    }
  });
  check('Dùng session_id của học sinh khác bị từ chối 404 SESSION_NOT_FOUND',
    crossSession.status === 404 && crossSession.code === 'SESSION_NOT_FOUND');
  const crossQuestion = await api('/api/wrong-questions/review', {
    method: 'POST',
    token: tokenE,
    body: { mode: 'manual', question_key: q1.question_key, answer: q1Correct, event_id: makeTokenEventId('crossq') }
  });
  check('Học sinh E không ôn được câu không có trong ngân hàng của mình (404)',
    crossQuestion.status === 404 && crossQuestion.code === 'QUESTION_NOT_IN_BANK');

  const historyA = await api('/api/wrong-questions/history?limit=100', { token: tokenA });
  check('Lịch sử A có đủ nguồn exam/manual và trường selected/correct answer',
    historyA.status === 200 && historyA.json.items.some(function (e) {
      return e.source === 'exam' && e.is_mistake === true && e.correct_answer !== undefined;
    }) && historyA.json.items.some(function (e) {
      return e.source === 'manual' && e.question_key === q2.question_key && e.correct === true &&
        e.selected_answer === q2Correct;
    }));

  /* ---------------------------------------------------------------- */
  section('Ôn theo lịch SRS: Again/Hard/Good, không mastered sau 1 lần đúng, idempotent');

  const q3 = singleItems[2];
  const q4 = singleItems[3];
  const q5 = singleItems[4];
  const q6 = singleItems[5];
  const q7 = singleItems[6];

  const createSrs = await api('/api/review/sessions', {
    method: 'POST',
    token: tokenA,
    body: { mode: 'srs', total_questions: 4, filters: { include_due: true, include_new: true, count: '10' } }
  });
  check('Tạo phiên SRS trả 201', createSrs.status === 201 && createSrs.json && createSrs.json.session.mode === 'srs');
  const srsSessionId = createSrs.json.session.id;

  // Trả lời sai nhưng chọn Good => server ép Again.
  const srsWrong = await api('/api/wrong-questions/review', {
    method: 'POST',
    token: tokenA,
    body: {
      mode: 'srs', question_key: q3.question_key, answer: wrongAnswerFor(q3.question),
      rating: 'good', event_id: makeTokenEventId('srs'), session_id: srsSessionId, duration_ms: 2000
    }
  });
  check('SRS trả lời sai dù chọn Good: effective=again, downgraded=true',
    srsWrong.status === 201 && srsWrong.json.grading.correct === false &&
    srsWrong.json.srs && srsWrong.json.srs.effective_rating === 'again' &&
    srsWrong.json.srs.requested_rating === 'good' && srsWrong.json.srs.downgraded === true,
    'status=' + srsWrong.status);
  check('SRS Again: reset reps=0, lapses=1, ease=2.3, interval=0.01, due ~ +10 phút',
    srsWrong.json.srs.repetitions === 0 && srsWrong.json.srs.lapses === 1 &&
    Math.abs(srsWrong.json.srs.ease_factor - 2.3) < 1e-9 &&
    srsWrong.json.srs.interval_days === 0.01 && srsWrong.json.srs.state === 'learning' &&
    Math.abs(Date.parse(srsWrong.json.srs.due_at) - (Date.parse(srsWrong.json.srs.last_reviewed_at) + 10 * 60 * 1000)) < 5);
  check('SRS sai tăng wrong_count; câu không còn là câu mới và chưa đến hạn',
    srsWrong.json.question.wrong_count === q3.wrong_count + 1 &&
    srsWrong.json.question.srs.last_reviewed_at !== null &&
    srsWrong.json.question.status.is_new === false && srsWrong.json.question.status.due === false);

  // Đúng + Good lần 1: reps=1, interval=1, chưa mastered.
  const srsGood1 = await api('/api/wrong-questions/review', {
    method: 'POST',
    token: tokenA,
    body: {
      mode: 'srs', question_key: q4.question_key, answer: correctAnswerFor(q4.question),
      rating: 'good', event_id: makeTokenEventId('srs'), session_id: srsSessionId
    }
  });
  check('SRS Good lần 1: reps=1, interval=1, state=learning, chưa mastered',
    srsGood1.status === 201 && srsGood1.json.srs.effective_rating === 'good' &&
    srsGood1.json.srs.repetitions === 1 && srsGood1.json.srs.interval_days === 1 &&
    srsGood1.json.srs.state === 'learning' && srsGood1.json.srs.state !== 'mastered');
  check('SRS đúng không tăng wrong_count, cập nhật last_outcome=correct',
    srsGood1.json.question.wrong_count === q4.wrong_count &&
    srsGood1.json.question.last_outcome === 'correct');

  // Đúng + Hard lần 1.
  const srsHard = await api('/api/wrong-questions/review', {
    method: 'POST',
    token: tokenA,
    body: {
      mode: 'srs', question_key: q5.question_key, answer: correctAnswerFor(q5.question),
      rating: 'hard', event_id: makeTokenEventId('srs'), session_id: srsSessionId
    }
  });
  check('SRS Hard lần 1: reps=1, interval=0.5, ease=2.35, state=learning',
    srsHard.status === 201 && srsHard.json.srs.effective_rating === 'hard' &&
    srsHard.json.srs.repetitions === 1 && srsHard.json.srs.interval_days === 0.5 &&
    Math.abs(srsHard.json.srs.ease_factor - 2.35) < 1e-9 && srsHard.json.srs.state === 'learning');

  // Tiến trình Good nhiều lần trên cùng câu: chỉ mastered khi reps>=3 && interval>=21.
  let q6State = null;
  const expectedQ6 = [
    { reps: 1, interval: 1, state: 'learning' },
    { reps: 2, interval: 6, state: 'review' },
    { reps: 3, interval: 15, state: 'review' },
    { reps: 4, interval: 37.5, state: 'mastered' }
  ];
  let q6ProgressionOk = true;
  for (let i = 0; i < expectedQ6.length; i += 1) {
    const res = await api('/api/wrong-questions/review', {
      method: 'POST',
      token: tokenA,
      body: {
        mode: 'srs', question_key: q6.question_key, answer: correctAnswerFor(q6.question),
        rating: 'good', event_id: makeTokenEventId('srs'), session_id: srsSessionId
      }
    });
    if (res.status !== 201 || !res.json.srs) { q6ProgressionOk = false; break; }
    q6State = res.json.srs;
    const exp = expectedQ6[i];
    if (q6State.repetitions !== exp.reps || q6State.interval_days !== exp.interval ||
        q6State.state !== exp.state) {
      q6ProgressionOk = false;
      break;
    }
  }
  check('Tiến trình Good 1→6→15→37.5 ngày; lần 3 chưa mastered, lần 4 mới mastered',
    q6ProgressionOk && q6State && q6State.state === 'mastered');
  check('Câu mastered có trạng thái mastered trong ngân hàng',
    (await getBank(tokenA, 'status=mastered')).json.items.some(function (item) {
      return item.question_key === q6.question_key && item.srs.state === 'mastered';
    }));

  // Gửi lại cùng event_id của lần Good đầu (nếu áp dụng lần 2 sẽ thành reps=5/93.75 ngày).
  const srsIdemQuestion = singleItems[8];
  const srsIdemEvent = makeTokenEventId('idem');
  const srsIdemPayload = {
    mode: 'srs', question_key: srsIdemQuestion.question_key,
    answer: correctAnswerFor(srsIdemQuestion.question),
    rating: 'good', event_id: srsIdemEvent, session_id: srsSessionId
  };
  const srsIdemFirst = await api('/api/wrong-questions/review', { method: 'POST', token: tokenA, body: srsIdemPayload });
  const srsIdemSecond = await api('/api/wrong-questions/review', { method: 'POST', token: tokenA, body: srsIdemPayload });
  const bankAfterIdem = await getBank(tokenA, 'limit=100');
  const idemItem = bankAfterIdem.json.items.find(function (item) { return item.question_key === srsIdemQuestion.question_key; });
  check('SRS gửi lại cùng event_id trả duplicate=true và KHÔNG áp dụng SM-2 lần hai',
    srsIdemFirst.status === 201 && srsIdemSecond.status === 200 &&
    srsIdemSecond.json.duplicate === true && srsIdemSecond.json.srs &&
    srsIdemSecond.json.srs.repetitions === 1 && srsIdemSecond.json.srs.interval_days === 1 &&
    idemItem && idemItem.srs.repetitions === 1 && idemItem.srs.interval_days === 1,
    'statuses=' + srsIdemFirst.status + ',' + srsIdemSecond.status +
    ' reps=' + (srsIdemSecond.json && srsIdemSecond.json.srs && srsIdemSecond.json.srs.repetitions));

  // Hai request song song cùng event_id + cùng session: chỉ ghi 1 event, SM-2 chỉ áp dụng 1 lần.
  const concSessionRes = await api('/api/review/sessions', {
    method: 'POST', token: tokenA,
    body: { mode: 'srs', total_questions: 1, filters: { include_due: true, include_new: true, count: 1 } }
  });
  const concSessionId = concSessionRes.json && concSessionRes.json.session.id;
  const concPayload = {
    mode: 'srs', question_key: q7.question_key, answer: correctAnswerFor(q7.question),
    rating: 'good', event_id: makeTokenEventId('conc'), session_id: concSessionId
  };
  const concResults = await Promise.all([
    api('/api/wrong-questions/review', { method: 'POST', token: tokenA, body: concPayload }),
    api('/api/wrong-questions/review', { method: 'POST', token: tokenA, body: concPayload })
  ]);
  const concStatuses = concResults.map(function (r) { return r.status; }).sort(function (a, b) { return a - b; });
  const bankAfterConc = await getBank(tokenA, 'limit=100');
  const concItem = bankAfterConc.json.items.find(function (item) { return item.question_key === q7.question_key; });
  const concHistory = await api('/api/wrong-questions/history?question_key=' + q7.question_key + '&limit=100', { token: tokenA });
  const concEvents = concHistory.json.items.filter(function (e) { return e.source === 'srs'; });
  check('Hai request song song cùng event_id: 1 request 201, 1 request duplicate; chỉ 1 event',
    concResults.every(function (r) { return r.ok && r.json && r.json.ok; }) &&
    concStatuses[0] === 200 && concStatuses[1] === 201 && concEvents.length === 1,
    'statuses=' + concStatuses.join(',') + ' events=' + concEvents.length);
  check('Hai request song song không áp dụng SM-2 hai lần; session chỉ đếm 1 câu đúng',
    concItem && concItem.srs.repetitions === 1 && concItem.srs.interval_days === 1 &&
    concItem.srs.state === 'learning' && concItem.wrong_count === q7.wrong_count &&
    concResults.some(function (r) {
      return r.json.session && r.json.session.answered_count === 1 && r.json.session.correct_count === 1;
    }));

  // Hai request song song KHÁC event_id cho cùng câu: cả hai event phải được
  // ghi và SM-2 phải áp dụng tuần tự (không ghi đè / mất một lần cập nhật).
  const concDiffSessionRes = await api('/api/review/sessions', {
    method: 'POST', token: tokenA,
    body: { mode: 'srs', total_questions: 2, filters: { include_due: true, include_new: true, count: 2 } }
  });
  const concDiffSessionId = concDiffSessionRes.json && concDiffSessionRes.json.session.id;
  const q8 = singleItems[7];
  const concDiffPayloadA = {
    mode: 'srs', question_key: q8.question_key, answer: correctAnswerFor(q8.question),
    rating: 'good', event_id: makeTokenEventId('concdiff'), session_id: concDiffSessionId
  };
  const concDiffPayloadB = {
    mode: 'srs', question_key: q8.question_key, answer: correctAnswerFor(q8.question),
    rating: 'good', event_id: makeTokenEventId('concdiff'), session_id: concDiffSessionId
  };
  const concDiffResults = await Promise.all([
    api('/api/wrong-questions/review', { method: 'POST', token: tokenA, body: concDiffPayloadA }),
    api('/api/wrong-questions/review', { method: 'POST', token: tokenA, body: concDiffPayloadB })
  ]);
  const bankAfterConcDiff = await getBank(tokenA, 'limit=100');
  const concDiffItem = bankAfterConcDiff.json.items.find(function (item) { return item.question_key === q8.question_key; });
  const concDiffHistory = await api('/api/wrong-questions/history?question_key=' + q8.question_key + '&limit=100', { token: tokenA });
  const concDiffEvents = concDiffHistory.json.items.filter(function (e) { return e.source === 'srs'; });
  const concDiffSessions = await api('/api/review/sessions?limit=20', { token: tokenA });
  const concDiffSession = concDiffSessions.json.sessions.find(function (s) { return s.id === concDiffSessionId; });
  check('Hai request song song khác event_id: cả hai trả 201 và ghi đủ 2 event',
    concDiffResults.every(function (r) { return r.status === 201 && r.json && r.json.duplicate === false; }) &&
    concDiffEvents.length === 2 && concDiffSession &&
    concDiffSession.answered_count === 2 && concDiffSession.correct_count === 2,
    'statuses=' + concDiffResults.map(function (r) { return r.status; }).join(',') +
    ' events=' + concDiffEvents.length +
    ' session=' + (concDiffSession && concDiffSession.answered_count));
  check('Hai request song song khác event_id: SM-2 áp dụng tuần tự (reps=2, interval=6, review)',
    concDiffItem && concDiffItem.srs.repetitions === 2 &&
    concDiffItem.srs.interval_days === 6 && concDiffItem.srs.state === 'review' &&
    concDiffItem.srs.lapses === 0 &&
    Math.abs(concDiffItem.srs.ease_factor - 2.5) < 1e-9,
    'item=' + JSON.stringify(concDiffItem && concDiffItem.srs));

  const completeSrs = await api('/api/review/sessions', {
    method: 'POST', token: tokenA, body: { action: 'complete', session_id: srsSessionId }
  });
  check('Đóng phiên SRS trả completed_at và answered_count khớp số câu đã làm',
    completeSrs.status === 200 && completeSrs.json.session.completed_at &&
    completeSrs.json.session.answered_count === 8 && completeSrs.json.session.correct_count === 7 &&
    completeSrs.json.session.wrong_count === 1,
    'answered=' + (completeSrs.json && completeSrs.json.session && completeSrs.json.session.answered_count));

  const srsHistoryQ3 = await api('/api/wrong-questions/history?question_key=' + q3.question_key, { token: tokenA });
  const histQ3 = srsHistoryQ3.json.items.filter(function (e) { return e.source === 'srs'; })[0];
  check('Lịch sử SRS lưu rating thực tế + requested_rating',
    histQ3 && histQ3.rating === 'again' && histQ3.requested_rating === 'good' && histQ3.outcome === 'wrong');

  const statusLearning = await getBank(tokenA, 'status=learning&limit=100');
  check('Bộ lọc status=learning trả đúng các câu đang học',
    statusLearning.status === 200 && statusLearning.json.filtered_total > 0 &&
    statusLearning.json.items.every(function (item) { return item.srs.state === 'learning'; }));
  const newAfterSrs = await getBank(tokenA, 'status=new&limit=100');
  // 7 câu khác nhau đã được ôn SRS: q3, q4, q5, q6, srsIdem, q7, q8.
  check('Bộ lọc status=new giảm sau khi ôn SRS',
    newAfterSrs.status === 200 &&
    newAfterSrs.json.filtered_total === expectedQuestions - 7 &&
    newAfterSrs.json.items.every(function (item) { return item.status.is_new === true; }),
    'new=' + newAfterSrs.json.filtered_total + ', expected=' + (expectedQuestions - 7));

  /* ---------------------------------------------------------------- */
  section('Tương thích client cũ: nộp bài không gửi token');

  const legacyBody = newSubmission(examId, wrongAll, 'Legacy ' + runId, className, null);
  const legacy = await api('/api/submit', { method: 'POST', body: legacyBody });
  check('POST /api/submit không có token vẫn trả 201', legacy.status === 201 && legacy.json && legacy.json.ok === true);
  const legacyToken = legacy.json && legacy.json.student_token;
  check('Server sinh student_token hợp lệ và trả về cho client cũ',
    typeof legacyToken === 'string' && /^stu_[A-Za-z0-9_-]{32,128}$/.test(legacyToken));
  check('Phản hồi client cũ không lộ đáp án đúng',
    legacy.text.indexOf('"correct"') < 0 && legacy.text.indexOf('correctList') < 0);
  const legacyBank = await getBank(legacyToken, 'limit=100');
  check('Token sinh tự động mở được ngân hàng câu sai của học sinh đó',
    legacy.status === 201 && legacyBank.status === 200 && legacyBank.json.stats.total === expectedQuestions);
  const legacyBearer = await api('/api/wrong-questions?limit=1', {
    authorization: 'Bearer ' + legacyToken
  });
  check('API chấp nhận cả Authorization: Bearer <token>',
    legacyBearer.status === 200 && legacyBearer.json.stats.total === expectedQuestions);

  // Lỗi đầu vào của API ôn tập.
  const badMode = await api('/api/wrong-questions/review', {
    method: 'POST', token: tokenA, body: { mode: 'khac', question_key: q1.question_key, answer: q1Correct }
  });
  check('mode không hợp lệ trả 400', badMode.status === 400 && badMode.code === 'INVALID_MODE');
  const badRating = await api('/api/wrong-questions/review', {
    method: 'POST', token: tokenA,
    body: { mode: 'srs', question_key: q1.question_key, answer: q1Correct, rating: 'easy', event_id: makeTokenEventId('bad') }
  });
  check('rating không hợp lệ trả 400', badRating.status === 400 && badRating.code === 'INVALID_RATING');
  const badEventId = await api('/api/wrong-questions/review', {
    method: 'POST', token: tokenA,
    body: { mode: 'manual', question_key: q1.question_key, answer: q1Correct, event_id: 'x' }
  });
  check('event_id quá ngắn/không hợp lệ trả 400', badEventId.status === 400 && badEventId.code === 'INVALID_EVENT_ID');

  console.log('\nKết quả: ' + passed + ' đạt, ' + failed + ' lỗi.');
  if (failed) {
    failures.forEach(function (message) { console.log('  - ' + message); });
    process.exitCode = 1;
  }
}

main().catch(function (error) {
  console.error('LỖI KHÔNG MONG ĐỢI:', error && error.message ? error.message : error);
  process.exitCode = 1;
});
