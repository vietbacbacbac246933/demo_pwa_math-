-- =====================================================================
-- 0004_create_wrong_questions.sql
-- ---------------------------------------------------------------------
-- Phân hệ Ngân hàng câu hỏi sai + Ôn tập + Spaced Repetition (SM-2).
--
-- Nguyên tắc:
--   - Chỉ THÊM bảng/cột/index/trigger, không xóa hay sửa dữ liệu cũ.
--   - submissions được thêm cột student_id (nullable) để nối lượt nộp với
--     hồ sơ học sinh; các bản ghi cũ vẫn hợp lệ với student_id = NULL.
--   - Mỗi học sinh được định danh bằng token bí mật phía trình duyệt;
--     server chỉ lưu SHA-256(token), không lưu token thô.
--   - Nội dung câu hỏi (snapshot) được chuẩn hóa theo question_key dùng
--     chung cho nhiều học sinh, tránh nhân bản ảnh/base64 trong D1.
--   - wrong_question_events có event_key UNIQUE: chống ghi trùng khi một
--     câu xuất hiện nhiều lần hoặc khi client gửi lại cùng một sự kiện.
--   - Trigger cập nhật wrong_questions từ event, chỉ tăng wrong_count khi
--     event mới thực sự được chèn (INSERT OR IGNORE bị bỏ qua thì không).
-- =====================================================================

-- Hồ sơ học sinh gắn với token phía trình duyệt (không cần tài khoản).
CREATE TABLE IF NOT EXISTS students (
  id            TEXT PRIMARY KEY,
  token_hash    TEXT NOT NULL UNIQUE,
  student_name  TEXT NOT NULL,
  student_class TEXT NOT NULL,
  name_norm     TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_students_class_name
  ON students (student_class, name_norm);

-- Nối lượt nộp bài với hồ sơ học sinh (bản ghi cũ để NULL).
ALTER TABLE submissions ADD COLUMN student_id TEXT;

CREATE INDEX IF NOT EXISTS idx_submissions_student_time
  ON submissions (student_id, submitted_at DESC);

-- Snapshot nội dung câu hỏi, dùng chung theo question_key (không phụ thuộc học sinh).
CREATE TABLE IF NOT EXISTS question_snapshots (
  question_key           TEXT PRIMARY KEY,
  question_type          TEXT NOT NULL,
  points                 REAL NOT NULL DEFAULT 1 CHECK (points > 0),
  subject_id             TEXT NOT NULL DEFAULT '',
  subject_name           TEXT NOT NULL DEFAULT '',
  source_exam_id         TEXT NOT NULL DEFAULT '',
  source_exam_title      TEXT NOT NULL DEFAULT '',
  source_question_index  INTEGER NOT NULL DEFAULT 0,
  question_json          TEXT NOT NULL,
  correct_answer_json    TEXT NOT NULL,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Ngân hàng câu sai của từng học sinh + trạng thái SM-2 theo từng câu.
CREATE TABLE IF NOT EXISTS wrong_questions (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id               TEXT    NOT NULL,
  question_key             TEXT    NOT NULL,
  subject_id               TEXT    NOT NULL DEFAULT '',
  subject_name             TEXT    NOT NULL DEFAULT '',
  exam_id                  TEXT    NOT NULL DEFAULT '',
  exam_title               TEXT    NOT NULL DEFAULT '',
  source_question_index    INTEGER NOT NULL DEFAULT 0,
  question_type            TEXT    NOT NULL DEFAULT '',
  points                   REAL    NOT NULL DEFAULT 1 CHECK (points > 0),
  last_selected_answer_json TEXT,
  wrong_count              INTEGER NOT NULL DEFAULT 0 CHECK (wrong_count >= 0),
  first_wrong_at           TEXT,
  last_wrong_at            TEXT,
  last_attempt_at          TEXT,
  last_outcome             TEXT    NOT NULL DEFAULT 'wrong'
    CHECK (last_outcome IN ('correct', 'wrong', 'partial', 'unanswered')),

  -- Spaced Repetition (SM-2 biến thể, 3 mức Again/Hard/Good).
  srs_ease                 REAL    NOT NULL DEFAULT 2.5 CHECK (srs_ease >= 1.3),
  srs_interval_days        REAL    NOT NULL DEFAULT 0 CHECK (srs_interval_days >= 0),
  srs_repetitions          INTEGER NOT NULL DEFAULT 0 CHECK (srs_repetitions >= 0),
  srs_lapses               INTEGER NOT NULL DEFAULT 0 CHECK (srs_lapses >= 0),
  srs_state                TEXT    NOT NULL DEFAULT 'new'
    CHECK (srs_state IN ('new', 'learning', 'review', 'mastered')),
  srs_due_at               TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  srs_last_reviewed_at     TEXT,
  -- Khóa sự kiện SRS gần nhất đã áp dụng: chống áp dụng SM-2 hai lần khi
  -- client gửi lại cùng event_id (idempotent kể cả khi request song song).
  srs_last_event_key       TEXT,

  created_at               TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at               TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (student_id, question_key)
);

CREATE INDEX IF NOT EXISTS idx_wq_student_due
  ON wrong_questions (student_id, srs_due_at);

CREATE INDEX IF NOT EXISTS idx_wq_student_subject
  ON wrong_questions (student_id, subject_id, last_wrong_at DESC);

CREATE INDEX IF NOT EXISTS idx_wq_student_exam
  ON wrong_questions (student_id, exam_id, last_wrong_at DESC);

CREATE INDEX IF NOT EXISTS idx_wq_student_wrong_count
  ON wrong_questions (student_id, wrong_count DESC, last_wrong_at DESC);

CREATE INDEX IF NOT EXISTS idx_wq_student_recent
  ON wrong_questions (student_id, last_wrong_at DESC);

-- Lịch sử từng lần làm một câu (bài thi, ôn thủ công, ôn SRS).
CREATE TABLE IF NOT EXISTS wrong_question_events (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key             TEXT    NOT NULL UNIQUE,
  student_id            TEXT    NOT NULL,
  question_key          TEXT    NOT NULL,
  session_id            TEXT,
  source                TEXT    NOT NULL
    CHECK (source IN ('exam', 'manual', 'srs')),
  submission_id         TEXT,
  subject_id            TEXT    NOT NULL DEFAULT '',
  subject_name          TEXT    NOT NULL DEFAULT '',
  exam_id               TEXT    NOT NULL DEFAULT '',
  exam_title            TEXT    NOT NULL DEFAULT '',
  question_index        INTEGER NOT NULL DEFAULT 0,
  selected_answer_json  TEXT,
  correct_answer_json   TEXT    NOT NULL DEFAULT 'null',
  correct               INTEGER NOT NULL DEFAULT 0 CHECK (correct IN (0, 1)),
  outcome               TEXT    NOT NULL DEFAULT 'wrong'
    CHECK (outcome IN ('correct', 'wrong', 'partial', 'unanswered')),
  is_mistake            INTEGER NOT NULL DEFAULT 1 CHECK (is_mistake IN (0, 1)),
  rating                TEXT    CHECK (rating IS NULL OR rating IN ('again', 'hard', 'good')),
  requested_rating      TEXT    CHECK (requested_rating IS NULL OR requested_rating IN ('again', 'hard', 'good')),
  duration_ms           INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  created_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_wqe_student_time
  ON wrong_question_events (student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wqe_student_question
  ON wrong_question_events (student_id, question_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wqe_session
  ON wrong_question_events (session_id, created_at);

-- Phiên ôn tập (thủ công hoặc SRS) để tổng hợp tiến độ/lịch sử.
CREATE TABLE IF NOT EXISTS review_sessions (
  id              TEXT PRIMARY KEY,
  student_id      TEXT    NOT NULL,
  mode            TEXT    NOT NULL CHECK (mode IN ('manual', 'srs')),
  filters_json    TEXT    NOT NULL DEFAULT '{}',
  total_questions INTEGER NOT NULL DEFAULT 0 CHECK (total_questions >= 0),
  answered_count  INTEGER NOT NULL DEFAULT 0 CHECK (answered_count >= 0),
  correct_count   INTEGER NOT NULL DEFAULT 0 CHECK (correct_count >= 0),
  wrong_count     INTEGER NOT NULL DEFAULT 0 CHECK (wrong_count >= 0),
  started_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_review_sessions_student
  ON review_sessions (student_id, started_at DESC);

-- Trigger đồng bộ wrong_questions từ mỗi event mới.
-- Với exam: câu sai tăng wrong_count và đặt lại tiến độ SRS (để ôn lại);
-- câu đúng trong bài thi chỉ cập nhật lần làm gần nhất, KHÔNG đánh dấu
-- đã ghi nhớ và KHÔNG đổi lịch SRS.
CREATE TRIGGER IF NOT EXISTS trg_wrong_question_event_after_insert
AFTER INSERT ON wrong_question_events
BEGIN
  INSERT INTO wrong_questions (
    student_id, question_key, subject_id, subject_name, exam_id, exam_title,
    source_question_index, question_type, points,
    last_selected_answer_json, wrong_count, first_wrong_at, last_wrong_at,
    last_attempt_at, last_outcome, srs_ease, srs_interval_days,
    srs_repetitions, srs_lapses, srs_state, srs_due_at, created_at, updated_at
  )
  VALUES (
    NEW.student_id,
    NEW.question_key,
    NEW.subject_id,
    NEW.subject_name,
    NEW.exam_id,
    NEW.exam_title,
    NEW.question_index,
    COALESCE((SELECT question_type FROM question_snapshots WHERE question_key = NEW.question_key), ''),
    COALESCE((SELECT points FROM question_snapshots WHERE question_key = NEW.question_key), 1),
    NEW.selected_answer_json,
    NEW.is_mistake,
    CASE WHEN NEW.is_mistake = 1 THEN NEW.created_at ELSE NULL END,
    CASE WHEN NEW.is_mistake = 1 THEN NEW.created_at ELSE NULL END,
    NEW.created_at,
    NEW.outcome,
    2.5, 0, 0, 0, 'new', NEW.created_at, NEW.created_at, NEW.created_at
  )
  ON CONFLICT(student_id, question_key) DO UPDATE SET
    subject_id = excluded.subject_id,
    subject_name = excluded.subject_name,
    exam_id = excluded.exam_id,
    exam_title = excluded.exam_title,
    source_question_index = excluded.source_question_index,
    question_type = excluded.question_type,
    points = excluded.points,
    last_selected_answer_json = excluded.last_selected_answer_json,
    wrong_count = wrong_questions.wrong_count + NEW.is_mistake,
    first_wrong_at = COALESCE(
      wrong_questions.first_wrong_at,
      CASE WHEN NEW.is_mistake = 1 THEN NEW.created_at ELSE NULL END
    ),
    last_wrong_at = CASE
      WHEN NEW.is_mistake = 1 THEN NEW.created_at
      ELSE wrong_questions.last_wrong_at
    END,
    last_attempt_at = NEW.created_at,
    last_outcome = NEW.outcome,
    srs_state = CASE
      WHEN NEW.source = 'exam' AND NEW.is_mistake = 1 THEN 'learning'
      ELSE wrong_questions.srs_state
    END,
    srs_repetitions = CASE
      WHEN NEW.source = 'exam' AND NEW.is_mistake = 1 THEN 0
      ELSE wrong_questions.srs_repetitions
    END,
    srs_interval_days = CASE
      WHEN NEW.source = 'exam' AND NEW.is_mistake = 1 THEN 0
      ELSE wrong_questions.srs_interval_days
    END,
    srs_due_at = CASE
      WHEN NEW.source = 'exam' AND NEW.is_mistake = 1 THEN NEW.created_at
      ELSE wrong_questions.srs_due_at
    END,
    updated_at = NEW.created_at;
END;
