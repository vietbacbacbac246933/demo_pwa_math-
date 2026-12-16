'use strict';

import {
  HttpError,
  handleError,
  json,
  methodNotAllowed,
  readJson
} from '../../_lib/http.js';
import {
  assertTokenFormat,
  cleanStudentClass,
  cleanStudentName,
  ensureStudent,
  getRequestToken,
  studentPublic
} from '../../_lib/student.js';

const MAX_BODY = 4 * 1024;

export async function onRequestPost(context) {
  try {
    const env = context.env || {};
    if (!env.DB) {
      throw new HttpError(503, 'DB_NOT_CONFIGURED', 'Database chưa được cấu hình.');
    }
    const token = getRequestToken(context.request);
    if (!token) {
      throw new HttpError(401, 'STUDENT_AUTH_REQUIRED', 'Cần mã định danh học sinh trên thiết bị này.');
    }
    assertTokenFormat(token);

    const body = await readJson(context.request, MAX_BODY);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, 'INVALID_BODY', 'Body phải là một object JSON.');
    }
    const name = cleanStudentName(body.student_name);
    const className = cleanStudentClass(body.student_class);

    const ensured = await ensureStudent(env, {
      token: token,
      name: name,
      className: className,
      updateIdentity: true
    });

    return json({
      ok: true,
      created: !!ensured.created,
      student: studentPublic(ensured.student)
    }, ensured.created ? 201 : 200);
  } catch (error) {
    return handleError(error);
  }
}

export function onRequest() {
  return methodNotAllowed('POST');
}
