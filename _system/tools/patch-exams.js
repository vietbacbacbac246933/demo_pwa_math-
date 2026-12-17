#!/usr/bin/env node
/*
 * Tích hợp hàng đợi nộp bài vào tất cả file đề trong exams/.
 *
 *   node _system/tools/patch-exams.js
 *   node _system/tools/patch-exams.js --check
 *
 * Thay đổi:
 * - Thêm ô số thứ tự (STT) tự điền họ tên theo danh sách lớp 12A11
 *   (assets/js/student-names.js); vẫn cho phép nhập họ tên thủ công.
 * - Thêm ô nhập lớp dạng dropdown dùng chung (kèm mục "Khác, nhập tay",
 *   mặc định 12A11), bắt buộc họ tên + lớp trước khi bắt đầu.
 * - Gọi ExamResultQueue.enqueue() khi nộp bài (không đổi cách chấm/localStorage).
 * - Nạp assets/js/student-names.js, assets/js/class-options.js và
 *   assets/js/result-queue.js.
 *
 * Chạy lại nhiều lần không nhân đôi thay đổi.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const CHECK = process.argv.indexOf('--check') >= 0;

function studentCount() {
  try {
    const source = fs.readFileSync(path.join(ROOT, 'assets/js/student-names.js'), 'utf8');
    const block = source.match(/var STUDENT_NAMES = \[([\s\S]*?)\];/);
    if (!block) return 0;
    return (block[1].match(/^\s*'[^']*',?\s*$/gm) || []).length;
  } catch (error) {
    return 0;
  }
}

const STUDENT_COUNT = studentCount();
const STUDENT_NUMBER_PLACEHOLDER = 'Nhập 1–' + (STUDENT_COUNT || '?') + ' để tự điền họ tên';

function eolOf(text) {
  return text.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
}

function indentOf(line) {
  const match = /^[ \t]*/.exec(line);
  return match ? match[0] : '';
}

const LABEL_RE = /'<label class="field">Họ và tên(?: \(không bắt buộc\))?' \+\r?\n[ \t]*'<input id="studentName"[^\r\n]*' \+\r?\n[ \t]*'<\/label>' \+\r?\n[ \t]*'<\/div>' \+/;

const OLD_CLASS_LABEL_RE = /'<label class="field">Lớp' \+\r?\n[ \t]*'<input id="studentClass"[^\r\n]*' \+\r?\n[ \t]*'<\/label>' \+/;

function classLabelBlock(eol, indent) {
  const pad = indent + '    ';
  return [
    "'<label class=\"field\">Lớp' +",
    pad + '\'<select id="studentClass" class="input" autocomplete="off" required></select>\' +',
    pad + '\'<input id="studentClassOther" class="input" maxlength="20" autocomplete="off" placeholder="Nhập lớp khác, ví dụ: 12A1" aria-label="Nhập lớp khác" hidden>\' +',
    indent + "'</label>' +"
  ].join(eol);
}

function studentNumberLabelBlock(eol, indent) {
  const pad = indent + '    ';
  return [
    "'<label class=\"field\">Số thứ tự (STT)' +",
    pad + '\'<input id="studentNumber" class="input" inputmode="numeric" maxlength="2" autocomplete="off" placeholder="' + STUDENT_NUMBER_PLACEHOLDER + '">\' +',
    indent + "'</label>' +"
  ].join(eol);
}

function labelBlock(eol, indent) {
  const pad = indent + '    ';
  return [
    studentNumberLabelBlock(eol, indent),
    "'<label class=\"field\">Họ và tên' +",
    pad + '\'<input id="studentName" class="input" maxlength="80" autocomplete="off" placeholder="Nhập họ tên để hiện trên kết quả" value="\' + esc(state.name || \'\') + \'" required>\' +',
    indent + "'</label>' +",
    classLabelBlock(eol, indent),
    indent + "'</div>' +",
    indent + '\'<div id="studentError" class="warnbox" role="alert" hidden></div>\' +'
  ].join(eol);
}

const START_RE = /(var btn = document\.getElementById\('startBtn'\);)\r?\n([ \t]*)(if \(btn && !blocked\) btn\.onclick = function \(\) \{)\r?\n[ \t]*var nameEl = document\.getElementById\('studentName'\);\r?\n[ \t]*var name = nameEl \? nameEl\.value\.trim\(\) : '';\r?\n[ \t]*state\.name = name;\r?\n[ \t]*state\.last = null;\r?\n[ \t]*state\.current = \{\r?\n[ \t]*startedAt: Date\.now\(\),\r?\n[ \t]*name: name,/;

function startHeadLines() {
  return [
    "var nameEl = document.getElementById('studentName');",
    "var classEl = document.getElementById('studentClass');",
    "var classOtherEl = document.getElementById('studentClassOther');",
    "var name = nameEl ? nameEl.value.trim() : '';",
    "var className = window.ExamClassOptions && typeof window.ExamClassOptions.read === 'function'",
    "    ? window.ExamClassOptions.read(classEl, classOtherEl)",
    "    : (classEl ? classEl.value.trim() : '');",
    "var errorEl = document.getElementById('studentError');",
    "if (!name || !className) {",
    "    if (errorEl) {",
    "        errorEl.textContent = (!name && !className)",
    "            ? 'Vui lòng nhập họ tên và lớp trước khi bắt đầu.'",
    "            : (!name ? 'Vui lòng nhập họ tên trước khi bắt đầu.' : 'Vui lòng nhập lớp trước khi bắt đầu.');",
    "        errorEl.hidden = false;",
    "    }",
    "    if (!name && nameEl) nameEl.focus();",
    "    else if (window.ExamClassOptions && typeof window.ExamClassOptions.focus === 'function') window.ExamClassOptions.focus(classEl, classOtherEl);",
    "    else if (classEl) classEl.focus();",
    "    return;",
    "}",
    "if (errorEl) { errorEl.hidden = true; errorEl.textContent = ''; }",
    "state.name = name;"
  ];
}

function startBlock(match, eol) {
  const pad = match[2];
  const inner = pad + '    ';
  return match[1] + eol + pad + match[3] + eol + startHeadLines().concat([
    "state.studentClass = className;",
    "state.last = null;",
    "state.current = {",
    "    startedAt: Date.now(),",
    "    name: name,",
    "    studentClass: className,"
  ]).map(function (line) { return inner + line; }).join(eol);
}

const SUBMIT_RE = /(\r?\n)([ \t]*)state\.current = null;\r?\n[ \t]*writeState\(\);\r?\n[ \t]*renderResult\(last\);/;

function submitBlock(match, eol) {
  const pad = match[2];
  return match[1] + [
    "var submitDuration = state.current.startedAt",
    "    ? Math.max(0, Math.round((Date.now() - state.current.startedAt) / 1000))",
    "    : 0;",
    "if (window.ExamResultQueue && typeof window.ExamResultQueue.enqueue === 'function') {",
    "    try {",
    "        window.ExamResultQueue.enqueue({",
    "            examId: DATA.id,",
    "            studentName: last.name || '',",
    "            studentClass: state.current.studentClass || '',",
    "            answers: answers,",
    "            durationSeconds: submitDuration,",
    "            timedOut: last.timedOut",
    "        });",
    "    } catch (error) {}",
    "}",
    "state.current = null;",
    "writeState();",
    "renderResult(last);"
  ].map(function (line) { return pad + line; }).join(eol);
}

function insertQueueScript(text, eol) {
  if (text.indexOf('result-queue.js') >= 0) return text;
  const marker = '<script>(function clientApp(buildOrder) {';
  const index = text.indexOf(marker);
  if (index < 0) return text;
  return text.slice(0, index) +
    '<script src="../../assets/js/result-queue.js"></script>' + eol +
    text.slice(index);
}

function insertClassOptionsScript(text, eol) {
  if (text.indexOf('class-options.js') >= 0) return text;
  const queueTag = '<script src="../../assets/js/result-queue.js"></script>';
  const queueIndex = text.indexOf(queueTag);
  if (queueIndex >= 0) {
    return text.slice(0, queueIndex) +
      '<script src="../../assets/js/class-options.js"></script>' + eol +
      text.slice(queueIndex);
  }
  const marker = '<script>(function clientApp(buildOrder) {';
  const index = text.indexOf(marker);
  if (index < 0) return text;
  return text.slice(0, index) +
    '<script src="../../assets/js/class-options.js"></script>' + eol +
    text.slice(index);
}

function insertStudentNamesScript(text, eol) {
  if (text.indexOf('student-names.js') >= 0) return text;
  const anchors = [
    '<script src="../../assets/js/class-options.js"></script>',
    '<script src="../../assets/js/result-queue.js"></script>',
    '<script>(function clientApp(buildOrder) {'
  ];
  for (let i = 0; i < anchors.length; i += 1) {
    const index = text.indexOf(anchors[i]);
    if (index >= 0) {
      return text.slice(0, index) +
        '<script src="../../assets/js/student-names.js"></script>' + eol +
        text.slice(index);
    }
  }
  return text;
}

// Cập nhật giới hạn STT trong placeholder khi danh sách học sinh thay đổi.
function updateStudentNumberPlaceholder(text) {
  return text.replace(/Nhập 1–\d+ để tự điền họ tên/g, STUDENT_NUMBER_PLACEHOLDER);
}

// Nâng cấp các đề đã có form nhưng chưa có ô STT.
function upgradeStudentNumberLabel(text, eol) {
  if (text.indexOf('id="studentNumber"') >= 0) return text;
  const marker = "'<label class=\"field\">Họ và tên' +";
  const index = text.indexOf(marker);
  if (index < 0) return text;
  const lineStart = text.lastIndexOf('\n', index) + 1;
  const indent = indentOf(text.slice(lineStart, index));
  return text.slice(0, index) +
    studentNumberLabelBlock(eol, indent) + eol + indent +
    text.slice(index);
}

// Nâng cấp các đề đã có ô nhập lớp dạng <input> sang dropdown dùng chung.
function upgradeClassLabel(text, eol) {
  return text.replace(OLD_CLASS_LABEL_RE, function (match, offset) {
    const lineStart = text.lastIndexOf('\n', offset) + 1;
    const indent = indentOf(text.slice(lineStart, offset));
    return classLabelBlock(eol, indent);
  });
}

function upgradeStartBlock(text, eol) {
  const marker = "var nameEl = document.getElementById('studentName');";
  const start = text.indexOf(marker);
  if (start < 0) return text;
  const endMarker = 'state.name = name;';
  const end = text.indexOf(endMarker, start);
  if (end < 0) return text;
  const endPos = end + endMarker.length;
  const region = text.slice(start, endPos);
  if (region.indexOf('classOtherEl') >= 0 && region.indexOf('ExamClassOptions.read') >= 0) {
    return text;
  }
  const lineStart = text.lastIndexOf('\n', start) + 1;
  const pad = text.slice(lineStart, start);
  const replacement = startHeadLines().map(function (line) {
    return pad + line;
  }).join(eol);
  return text.slice(0, lineStart) + replacement + text.slice(endPos);
}

// Gắn sự kiện tự điền họ tên khi nhập STT, ngay trước nút bắt đầu.
function insertStudentNamesSetup(text, eol) {
  if (text.indexOf('ExamStudentNames.setup') >= 0) return text;
  const marker = "var btn = document.getElementById('startBtn');";
  const index = text.indexOf(marker);
  if (index < 0) return text;
  const lineStart = text.lastIndexOf('\n', index) + 1;
  const pad = indentOf(text.slice(lineStart, index));
  const snippet = [
    "var studentNumberEl = document.getElementById('studentNumber');",
    "var studentNameEl = document.getElementById('studentName');",
    "if (window.ExamStudentNames && typeof window.ExamStudentNames.setup === 'function') {",
    "    window.ExamStudentNames.setup(studentNumberEl, studentNameEl);",
    "}"
  ].map(function (line) { return pad + line; }).join(eol);
  return text.slice(0, lineStart) + snippet + eol + text.slice(lineStart);
}

// Dựng options và gắn sự kiện cho dropdown ngay sau khi render form bắt đầu.
function insertClassSetup(text, eol) {
  if (text.indexOf('ExamClassOptions.setup') >= 0) return text;
  const marker = 'wireReviews();';
  let from = 0;
  while (from < text.length) {
    const index = text.indexOf(marker, from);
    if (index < 0) return text;
    const after = text.slice(index + marker.length);
    if (/^\r?\n[ \t]*\r?\n[ \t]*var btn = document\.getElementById\('startBtn'\);/.test(after)) {
      const lineStart = text.lastIndexOf('\n', index) + 1;
      const pad = indentOf(text.slice(lineStart, index));
      const snippet = [
        "var classSelectEl = document.getElementById('studentClass');",
        "var classOtherSelectEl = document.getElementById('studentClassOther');",
        "if (window.ExamClassOptions && typeof window.ExamClassOptions.setup === 'function') {",
        "    window.ExamClassOptions.setup(classSelectEl, classOtherSelectEl, state.studentClass || '');",
        "}"
      ].map(function (line) { return pad + line; }).join(eol);
      const at = index + marker.length;
      return text.slice(0, at) + eol + snippet + text.slice(at);
    }
    from = index + marker.length;
  }
  return text;
}

function addResultClass(text, eol) {
  if (text.indexOf('last.studentClass') >= 0) return text;
  const lineRe = /(\(last\.name \? '<div class="note">Học sinh: <b>' \+ esc\(last\.name\) \+ '<\/b><\/div>' : ''\) \+)/;
  return text.replace(lineRe, function (full) {
    const lineStart = text.lastIndexOf('\n', text.indexOf(full)) + 1;
    const indent = indentOf(text.slice(lineStart));
    return full + eol + indent +
      "(last.studentClass ? '<div class=\"note\">Lớp: <b>' + esc(last.studentClass) + '</b></div>' : '') +";
  });
}

// Chỉ thêm lớp vào object `last` nếu chính object đó chưa có, tránh nhầm với
// dòng studentClass của lời gọi enqueue().
function addLastClass(text, eol) {
  const marker = "name: state.current.name || '',";
  const index = text.indexOf(marker);
  if (index < 0) return text;

  const blockStart = text.lastIndexOf('var last = {', index);
  const blockEnd = text.indexOf('};', index);
  if (blockStart < 0 || blockEnd < 0) return text;
  if (/studentClass\s*:/.test(text.slice(blockStart, blockEnd))) return text;

  const lineStart = text.lastIndexOf('\n', index) + 1;
  const indent = indentOf(text.slice(lineStart));
  const insertAt = index + marker.length;
  return text.slice(0, insertAt) + eol + indent +
    "studentClass: state.current.studentClass || state.studentClass || ''," + text.slice(insertAt);
}

// Luôn có lớp dự phòng từ lượt làm gần nhất, kể cả khi bài đang làm được tạo
// bởi bản đề cũ (chưa lưu lớp trong state.current).
function addQueueClassFallback(text) {
  return text.replace(
    "studentClass: state.current.studentClass || '',",
    "studentClass: state.current.studentClass || state.studentClass || '',"
  );
}

// Nút "Làm lại" phải mang lớp sang lượt mới, nếu không lần nộp sau sẽ bị từ chối.
function addRetryClass(text, eol) {
  const marker = "name: state.name || last.name || '',";
  const index = text.indexOf(marker);
  if (index < 0) return text;

  const after = text.slice(index + marker.length);
  if (/^\r?\n[ \t]*studentClass: state\.studentClass \|\| last\.studentClass \|\| '',/.test(after)) return text;

  const lineStart = text.lastIndexOf('\n', index) + 1;
  const indent = indentOf(text.slice(lineStart));
  const insertAt = index + marker.length;
  return text.slice(0, insertAt) + eol + indent +
    "studentClass: state.studentClass || last.studentClass || ''," + text.slice(insertAt);
}

// Lưu lớp vào từng lượt trong lịch sử để hiển thị và làm dự phòng.
function addRunClass(text, eol) {
  const marker = 'state.runs.push({';
  const index = text.indexOf(marker);
  if (index < 0) return text;
  const blockEnd = text.indexOf('});', index);
  if (blockEnd < 0) return text;
  if (/studentClass\s*:/.test(text.slice(index, blockEnd))) return text;

  const lineRe = /(state\.runs\.push\(\{\r?\n[ \t]*at: last\.at, name: last\.name, score: res\.score, maxScore: res\.maxScore,)/;
  return text.replace(lineRe, function (full) {
    const indent = indentOf(full.split(/\r?\n/).pop());
    return full + eol + indent + "studentClass: last.studentClass || '',";
  });
}

function addHistoryClass(text, eol) {
  const marker = 'if (run.name) meta.push(esc(run.name));';
  const index = text.indexOf(marker);
  if (index < 0) return text;

  const after = text.slice(index + marker.length);
  if (/^\r?\n[ \t]*if \(run\.studentClass\)/.test(after)) return text;

  const lineStart = text.lastIndexOf('\n', index) + 1;
  const indent = indentOf(text.slice(lineStart));
  const insertAt = index + marker.length;
  return text.slice(0, insertAt) + eol + indent +
    "if (run.studentClass) meta.push('Lớp ' + esc(run.studentClass));" + text.slice(insertAt);
}

function patch(text) {
  const eol = eolOf(text);
  let output = text;

  if (output.indexOf('id="studentClass"') < 0) {
    output = output.replace(LABEL_RE, function (match) {
      const lineStart = output.lastIndexOf('\n', output.indexOf(match)) + 1;
      const indent = indentOf(output.slice(lineStart));
      return labelBlock(eol, indent);
    });
    output = output.replace(START_RE, function (full, g1, g2, g3) {
      return startBlock([full, g1, g2, g3], eol);
    });
  }

  output = upgradeStudentNumberLabel(output, eol);
  output = updateStudentNumberPlaceholder(output);
  output = upgradeClassLabel(output, eol);
  output = upgradeStartBlock(output, eol);
  output = insertClassSetup(output, eol);
  output = insertStudentNamesSetup(output, eol);

  if (output.indexOf('ExamResultQueue.enqueue') < 0) {
    output = output.replace(SUBMIT_RE, function (full, g1, g2) {
      return submitBlock([full, g1, g2], eol);
    });
  }

  output = insertQueueScript(output, eol);
  output = insertClassOptionsScript(output, eol);
  output = insertStudentNamesScript(output, eol);
  output = addResultClass(output, eol);
  output = addQueueClassFallback(output);
  output = addLastClass(output, eol);
  output = addRetryClass(output, eol);
  output = addRunClass(output, eol);
  output = addHistoryClass(output, eol);
  return output;
}

function listExams() {
  const result = [];
  (function walk(dir) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.html')) result.push(full);
    });
  })(path.join(ROOT, 'exams'));
  return result;
}

const errors = [];

listExams().forEach(function (file) {
  const relative = path.relative(ROOT, file);
  const original = fs.readFileSync(file, 'utf8');
  const updated = patch(original);

  const missing = [];
  if (updated.indexOf('result-queue.js') < 0) missing.push('script result-queue.js');
  if (updated.indexOf('class-options.js') < 0) missing.push('script class-options.js');
  if (updated.indexOf('student-names.js') < 0) missing.push('script student-names.js');
  if (updated.indexOf('id="studentNumber"') < 0) missing.push('ô số thứ tự');
  if (updated.indexOf('ExamStudentNames.setup') < 0) missing.push('tự điền họ tên theo STT');
  if (!/<select id="studentClass"/.test(updated)) missing.push('dropdown lớp');
  if (updated.indexOf('id="studentClassOther"') < 0) missing.push('ô nhập lớp khác');
  if (updated.indexOf('ExamClassOptions.setup') < 0) missing.push('khởi tạo dropdown lớp');
  if (updated.indexOf('ExamClassOptions.read') < 0) missing.push('đọc lớp từ dropdown');
  if (updated.indexOf('ExamResultQueue.enqueue') < 0) missing.push('gọi enqueue');
  if (!/Vui lòng nhập họ tên/.test(updated)) missing.push('kiểm tra họ tên/lớp');
  if (updated.indexOf('studentClass: state.current.studentClass || state.studentClass') < 0) {
    missing.push('gửi lớp khi nộp');
  }
  if (updated.indexOf('studentClass: state.studentClass || last.studentClass') < 0) {
    missing.push('giữ lớp khi làm lại');
  }

  if (missing.length) {
    errors.push(relative + ': thiếu ' + missing.join(', '));
    return;
  }

  if (CHECK) {
    if (original !== updated) {
      errors.push(relative + ': chưa được tích hợp (chạy node _system/tools/patch-exams.js)');
    }
    return;
  }

  if (original !== updated) {
    fs.writeFileSync(file, updated, 'utf8');
    console.log('Đã cập nhật ' + relative);
  } else {
    console.log('Không đổi ' + relative);
  }
});

if (errors.length) {
  console.error('LỖI:');
  errors.forEach(function (message) { console.error('- ' + message); });
  process.exitCode = 1;
} else if (!CHECK) {
  console.log('Hoàn tất tích hợp hàng đợi nộp bài.');
} else {
  console.log('Tất cả đề đã được tích hợp.');
}
