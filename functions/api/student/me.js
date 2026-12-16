'use strict';

import { handleError, json, methodNotAllowed } from '../../_lib/http.js';
import { requireStudent, studentPublic } from '../../_lib/student.js';

export async function onRequestGet(context) {
  try {
    const auth = await requireStudent(context);
    return json({
      ok: true,
      student: studentPublic(auth.student)
    });
  } catch (error) {
    return handleError(error);
  }
}

export function onRequest() {
  return methodNotAllowed('GET');
}
