/*
 * Định danh học sinh không cần tài khoản.
 *
 * - Trình duyệt tạo một token ngẫu nhiên (>= 32 byte) cho từng cặp
 *   (họ tên, lớp) và lưu token đó trong localStorage/IndexedDB của thiết bị.
 * - Server chỉ lưu SHA-256(token) trong bảng students; token thô không nằm
 *   trong database hay log.
 * - Mọi API ngân hàng câu sai/ôn tập đều bắt buộc token và chỉ trả dữ liệu
 *   của đúng student_id gắn với token đó (cách ly giữa các học sinh).
 * - Đây là định danh dạng bearer token trên thiết bị, phù hợp với mô hình
 *   "không cần tài khoản" hiện có; muốn chống dùng chung thiết bị tuyệt đối
 *   cần bổ sung tài khoản/PIN ở giai đoạn sau.
 */
'use strict';

import { HttpError, nowIso } from './http.js';

export const STUDENT_TOKEN_HEADER = 'X-Student-Token';
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
export const MAX_NAME = 80;
export const MAX_CLASS = 20;

export function cleanText(value, label, max) {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'INVALID_STUDENT', 'Trường ' + label + ' phải là chuỗi.');
  }
  const text = value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) {
    throw new HttpError(400, 'INVALID_STUDENT', 'Vui lòng nhập ' + label + '.');
  }
  if (text.length > max) {
    throw new HttpError(400, 'INVALID_STUDENT', 'Trường ' + label + ' quá dài.');
  }
  return text;
}

export function cleanStudentName(value) {
  return cleanText(value, 'họ tên', MAX_NAME);
}

export function cleanStudentClass(value) {
  return cleanText(value, 'lớp', MAX_CLASS);
}

export function normalizeName(value) {
  return String(value == null ? '' : value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeClass(value) {
  return String(value == null ? '' : value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function bytesToB64url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return Array.from(new Uint8Array(digest))
    .map(function (byte) { return byte.toString(16).padStart(2, '0'); })
    .join('');
}

export async function generateStudentToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return 'stu_' + bytesToB64url(bytes);
}

export function assertTokenFormat(token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
    throw new HttpError(400, 'INVALID_STUDENT_TOKEN', 'Mã định danh học sinh không hợp lệ.');
  }
  return token;
}

export function getRequestToken(request) {
  const header = request.headers.get(STUDENT_TOKEN_HEADER);
  if (header && header.trim()) return header.trim();
  const auth = request.headers.get('Authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  return match ? match[1] : '';
}

export function studentPublic(student) {
  return {
    id: student.id,
    student_name: student.student_name,
    student_class: student.student_class,
    created_at: student.created_at,
    last_seen_at: student.last_seen_at
  };
}

/*
 * Tìm hoặc tạo hồ sơ học sinh theo token.
 * - Token đã tồn tại: giữ nguyên hồ sơ (chỉ cập nhật last_seen_at; nếu
 *   updateIdentity=true thì cập nhật cả tên/lớp do học sinh chủ động nhập).
 * - Token chưa tồn tại: tạo hồ sơ mới gắn với token_hash.
 */
export async function ensureStudent(env, options) {
  const token = assertTokenFormat(options.token);
  const name = cleanStudentName(options.name);
  const className = cleanStudentClass(options.className);
  const tokenHash = await sha256Hex(token);
  const now = nowIso();

  const existing = await env.DB.prepare(
    'SELECT id, student_name, student_class, name_norm, created_at, last_seen_at ' +
    'FROM students WHERE token_hash = ?'
  ).bind(tokenHash).first();

  if (existing) {
    if (options.updateIdentity) {
      await env.DB.prepare(
        'UPDATE students SET student_name = ?, student_class = ?, name_norm = ?, last_seen_at = ? ' +
        'WHERE id = ?'
      ).bind(name, className, normalizeName(name), now, existing.id).run();
      return {
        student: Object.assign({}, existing, {
          student_name: name,
          student_class: className,
          name_norm: normalizeName(name),
          last_seen_at: now
        }),
        token: token,
        created: false
      };
    }
    await env.DB.prepare('UPDATE students SET last_seen_at = ? WHERE id = ?')
      .bind(now, existing.id).run();
    return {
      student: Object.assign({}, existing, { last_seen_at: now }),
      token: token,
      created: false
    };
  }

  const id = crypto.randomUUID();
  const insert = await env.DB.prepare(
    'INSERT INTO students (id, token_hash, student_name, student_class, name_norm, created_at, last_seen_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(token_hash) DO NOTHING'
  ).bind(id, tokenHash, name, className, normalizeName(name), now, now).run();

  const row = await env.DB.prepare(
    'SELECT id, student_name, student_class, name_norm, created_at, last_seen_at ' +
    'FROM students WHERE token_hash = ?'
  ).bind(tokenHash).first();
  if (!row) throw new HttpError(500, 'STUDENT_CREATE_FAILED', 'Không tạo được hồ sơ học sinh.');

  return {
    student: row,
    token: token,
    created: !!(insert && insert.meta && Number(insert.meta.changes) > 0)
  };
}

/*
 * Dùng trong /api/submit:
 * - Có student_token hợp lệ: dùng đúng hồ sơ đó.
 * - Không có token (client cũ): sinh token mới và trả về cho client lưu lại.
 */
export async function resolveStudentForSubmit(env, rawToken, name, className) {
  let token = '';
  let generated = false;
  if (rawToken !== undefined && rawToken !== null && rawToken !== '') {
    token = assertTokenFormat(rawToken);
  } else {
    token = await generateStudentToken();
    generated = true;
  }
  const ensured = await ensureStudent(env, {
    token: token,
    name: name,
    className: className,
    updateIdentity: false
  });
  return {
    student: ensured.student,
    token: ensured.token,
    generated: generated
  };
}

export async function requireStudent(context) {
  const env = context.env || {};
  if (!env.DB) {
    throw new HttpError(503, 'DB_NOT_CONFIGURED', 'Database chưa được cấu hình.');
  }
  const token = getRequestToken(context.request);
  if (!token) {
    throw new HttpError(401, 'STUDENT_AUTH_REQUIRED', 'Cần mã định danh học sinh trên thiết bị này.');
  }
  if (!TOKEN_PATTERN.test(token)) {
    throw new HttpError(401, 'STUDENT_AUTH_INVALID', 'Mã định danh học sinh không hợp lệ.');
  }
  const tokenHash = await sha256Hex(token);
  const student = await env.DB.prepare(
    'SELECT id, student_name, student_class, name_norm, created_at, last_seen_at ' +
    'FROM students WHERE token_hash = ?'
  ).bind(tokenHash).first();
  if (!student) {
    throw new HttpError(401, 'STUDENT_NOT_REGISTERED', 'Hồ sơ học sinh chưa được tạo. Hãy nộp một bài hoặc đăng ký hồ sơ trước.');
  }
  return { student: student, token: token };
}
