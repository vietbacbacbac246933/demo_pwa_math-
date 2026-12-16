/*
 * Spaced Repetition — SM-2 biến thể 3 mức (Again / Hard / Good).
 *
 * Quy ước:
 *   - Again: trả lời sai hoặc quên -> reset repetitions, tăng lapses, ease -0.2,
 *            hẹn lại sau 10 phút.
 *   - Hard:  vẫn đúng nhưng khó -> repetitions +1, ease -0.15, khoảng cách
 *            tăng chậm (lần đầu 12 giờ, sau đó *1.2).
 *   - Good:  đúng bình thường -> repetitions +1; lần 1 = 1 ngày, lần 2 = 6 ngày,
 *            từ lần 3 trở đi nhân với ease (mặc định 2.5).
 *   - Nếu câu trả lời sai thì dù người học chọn Hard/Good, lịch chỉ được tính
 *     như Again (effective_rating = 'again').
 *   - "mastered" chỉ đạt khi repetitions >= 3 VÀ interval >= 21 ngày; một lần
 *     trả lời đúng duy nhất không bao giờ được đánh dấu đã ghi nhớ.
 */
'use strict';

export const RATINGS = ['again', 'hard', 'good'];
export const DAY_MS = 24 * 60 * 60 * 1000;
export const AGAIN_DELAY_MS = 10 * 60 * 1000;
export const MIN_EASE = 1.3;
export const MAX_EASE = 3.0;
export const MASTERED_INTERVAL_DAYS = 21;
export const MASTERED_REPETITIONS = 3;

function clamp(value, min, max) {
  if (!isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

export function applySm2(current, rating, options) {
  const opts = options || {};
  const correct = opts.correct !== false;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const requested = RATINGS.indexOf(rating) >= 0 ? rating : 'again';
  const effective = correct ? requested : 'again';
  const downgraded = requested !== effective;

  let ease = clamp(Number(current && current.ease_factor) || 2.5, MIN_EASE, MAX_EASE);
  let interval = Math.max(0, Number(current && current.interval_days) || 0);
  let repetitions = Math.max(0, Math.floor(Number(current && current.repetitions) || 0));
  let lapses = Math.max(0, Math.floor(Number(current && current.lapses) || 0));
  let dueMs;
  let state;

  if (effective === 'again') {
    ease = Math.max(MIN_EASE, ease - 0.2);
    repetitions = 0;
    lapses += 1;
    interval = AGAIN_DELAY_MS / DAY_MS;
    dueMs = nowMs + AGAIN_DELAY_MS;
    state = 'learning';
  } else if (effective === 'hard') {
    ease = Math.max(MIN_EASE, ease - 0.15);
    repetitions += 1;
    if (repetitions <= 1) interval = 0.5;
    else interval = Math.max(1, round2(interval * 1.2));
    dueMs = nowMs + interval * DAY_MS;
    state = (repetitions >= MASTERED_REPETITIONS && interval >= MASTERED_INTERVAL_DAYS)
      ? 'mastered'
      : (repetitions >= 2 && interval >= 6 ? 'review' : 'learning');
  } else {
    repetitions += 1;
    if (repetitions === 1) interval = 1;
    else if (repetitions === 2) interval = 6;
    else interval = Math.max(1, round2(interval * ease));
    dueMs = nowMs + interval * DAY_MS;
    state = (repetitions >= MASTERED_REPETITIONS && interval >= MASTERED_INTERVAL_DAYS)
      ? 'mastered'
      : (repetitions >= 2 ? 'review' : 'learning');
  }

  return {
    ease_factor: round2(ease),
    interval_days: round2(interval),
    repetitions: repetitions,
    lapses: lapses,
    state: state,
    due_at: new Date(dueMs).toISOString(),
    requested_rating: requested,
    effective_rating: effective,
    downgraded: downgraded
  };
}

/*
 * Trạng thái hiển thị của một câu trong ngân hàng.
 * - due: srs_due_at <= now
 * - overdue: quá hạn hơn 24 giờ
 * - new: chưa từng ôn SRS (srs_last_reviewed_at IS NULL)
 */
export function srsStatus(row, nowMs) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const dueMs = Date.parse(row && row.srs_due_at);
  const due = Number.isFinite(dueMs) ? dueMs <= now : true;
  const overdue = Number.isFinite(dueMs) ? dueMs < now - DAY_MS : true;
  const isNew = !(row && row.srs_last_reviewed_at);
  return {
    due: due,
    overdue: overdue,
    is_new: isNew,
    due_in_days: Number.isFinite(dueMs) ? Math.round(((dueMs - now) / DAY_MS) * 100) / 100 : 0
  };
}
