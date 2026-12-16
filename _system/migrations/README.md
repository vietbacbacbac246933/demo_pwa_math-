# Migrations — D1 `results-db`

Thư mục này chứa toàn bộ thay đổi cấu trúc database. Wrangler D1 chạy các file
theo thứ tự tên và ghi lại lịch sử trong bảng `d1_migrations`.

## Quy tắc

1. **Chỉ thêm migration mới**, không sửa file đã chạy trên môi trường thật.
2. Đặt tên theo thứ tự: `0002_mo_ta_ngan.sql`, `0003_...sql`.
3. Không dùng `DROP TABLE`, `DELETE FROM`, `TRUNCATE` hoặc xóa cột — không làm
   mất lịch sử làm bài.
4. Mỗi migration nên giải quyết một thay đổi nhỏ, dễ kiểm tra.
5. Trước khi chạy trên production: xuất backup SQL hoặc ghi lại bookmark D1
   Time Travel.
6. Không chạy migration production trong lúc đang có học sinh nộp bài nếu
   thay đổi đó khóa bảng lâu.

## Kiểm tra cục bộ (không cần Cloudflare)

```bash
node _system/tools/check-migrations.js
```

Lệnh này nạp toàn bộ migration vào SQLite trong bộ nhớ, kiểm tra cột/index/
constraint và chặn các lệnh xóa dữ liệu. Yêu cầu Node.js >= 22.5.

## Áp dụng migration

```bash
# Local (wrangler pages dev / D1 local)
wrangler d1 migrations apply results-db --local

# Production — chỉ sau khi backup và được xác nhận
wrangler d1 migrations apply results-db --remote
```

Kiểm tra danh sách migration đã áp dụng:

```bash
wrangler d1 migrations list results-db --remote
```

## 0001_create_submissions.sql

Bảng `submissions`:

| Cột | Kiểu | Ghi chú |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | Khóa chính nội bộ |
| `submission_id` | TEXT UNIQUE NOT NULL | Mã lượt nộp, chống gửi trùng |
| `exam_id` | TEXT NOT NULL | Mã đề, khớp `quiz-data.id` |
| `exam_title` | TEXT NOT NULL | Tên đề do server lấy tại thời điểm nộp |
| `student_name` | TEXT NOT NULL | Họ tên, đã trim/validate |
| `student_class` | TEXT NOT NULL | Lớp |
| `score` | REAL NOT NULL | Điểm server chấm |
| `total_score` | REAL NOT NULL | Tổng điểm server lấy từ đề |
| `answers_json` | TEXT NOT NULL | Câu trả lời đã chuẩn hóa, không chứa đáp án đúng |
| `duration_seconds` | INTEGER NOT NULL | Thời gian làm bài do client báo |
| `submitted_at` | TEXT NOT NULL | Giờ server, ISO UTC |
| `exam_mode` | TEXT NOT NULL | `practice` hoặc `exam` |
| `exam_version` | TEXT | Phiên bản bộ đáp án đã dùng để chấm |
| `payload_hash` | TEXT | Phát hiện tái sử dụng `submission_id` với dữ liệu khác |
| `timed_out` | INTEGER NOT NULL | 0/1, bài tự nộp do hết giờ |
| `client_submitted_at` | TEXT | Chỉ tham khảo, không dùng để chấm |

Index:

- `idx_submissions_exam_time` — lọc theo đề, sắp xếp thời gian.
- `idx_submissions_exam_score` — bảng điểm theo đề.
- `idx_submissions_class_time` — lọc theo lớp.
- `idx_submissions_name` — tìm theo tên.
- `idx_submissions_time` — danh sách toàn bộ theo thời gian.
- `sqlite_autoindex_submissions_1` — do `UNIQUE(submission_id)`.

## 0003_create_rate_limits.sql

Bảng `rate_limits` — bộ đếm giới hạn tần suất nộp bài:

| Cột | Kiểu | Ghi chú |
|---|---|---|
| `bucket_key` | TEXT PRIMARY KEY | `<scope>:<SHA-256(IP)>:<window_start>`, không có IP thô |
| `count` | INTEGER NOT NULL | Số lượt trong cửa sổ, tăng bằng UPSERT nguyên tử |
| `window_start` | INTEGER NOT NULL | Đầu cửa sổ (epoch ms) |
| `expires_at` | INTEGER NOT NULL | Thời điểm có thể dọn bucket |

Index `idx_rate_limits_expires` phục vụ việc dọn bucket hết hạn. Bảng không
chứa dữ liệu học sinh và không ảnh hưởng bảng `submissions`.

## 0004_create_wrong_questions.sql

Phân hệ ngân hàng câu sai + ôn tập + spaced repetition. Migration chỉ **thêm**
bảng/cột/index/trigger, không xóa dữ liệu cũ.

- `students`: hồ sơ học sinh không cần tài khoản.
  `id` (PK, UUID), `token_hash` (UNIQUE, SHA-256 của token `stu_...`; không lưu
  token thô), `student_name`, `student_class`, `name_norm`, `created_at`,
  `last_seen_at`. Index `idx_students_class_name`.
- `submissions.student_id` (TEXT, nullable): nối lượt nộp với hồ sơ; bản ghi cũ
  giữ `NULL`. Index `idx_submissions_student_time`.
- `question_snapshots`: nội dung câu hỏi dùng chung theo `question_key` (SHA-256
  fingerprint của nội dung/đáp án, không phụ thuộc mã đề/điểm).
  `question_key` (PK), `question_type`, `points` (> 0), `subject_id`,
  `subject_name`, `source_exam_id`, `source_exam_title`,
  `source_question_index`, `question_json`, `correct_answer_json`, `created_at`.
- `wrong_questions`: ngân hàng của từng học sinh, `UNIQUE(student_id,
  question_key)`.
  - Thông tin câu/đề: `subject_id`, `subject_name`, `exam_id`, `exam_title`,
    `source_question_index`, `question_type`, `points`.
  - Lần làm: `last_selected_answer_json`, `wrong_count` (>= 0),
    `first_wrong_at`, `last_wrong_at`, `last_attempt_at`, `last_outcome`
    (`correct|wrong|partial|unanswered`).
  - SRS: `srs_ease` (>= 1.3), `srs_interval_days` (>= 0), `srs_repetitions`
    (>= 0), `srs_lapses` (>= 0), `srs_state`
    (`new|learning|review|mastered`), `srs_due_at`, `srs_last_reviewed_at`,
    `srs_last_event_key` (khóa sự kiện SRS gần nhất đã áp dụng, chống áp dụng
    SM-2 hai lần khi client gửi lại/song song).
  - Index: `idx_wq_student_due`, `idx_wq_student_subject`,
    `idx_wq_student_exam`, `idx_wq_student_wrong_count`,
    `idx_wq_student_recent`.
- `wrong_question_events`: lịch sử từng lần làm một câu.
  `event_key` (UNIQUE; `exam:<submission_id>:<question_key>` hoặc
  `client:<student_id>:<event_id>`), `student_id`, `question_key`, `session_id`,
  `source` (`exam|manual|srs`), `submission_id`, thông tin môn/đề/câu,
  `selected_answer_json`, `correct_answer_json`, `correct` (0/1), `outcome`,
  `is_mistake` (0/1), `rating` (`again|hard|good`), `requested_rating`,
  `duration_ms`, `created_at`. Index `idx_wqe_student_time`,
  `idx_wqe_student_question`, `idx_wqe_session`.
- `review_sessions`: phiên ôn tập (`id` dạng `rev_<uuid>`, `student_id`, `mode`
  `manual|srs`, `filters_json`, `total_questions`, `answered_count`,
  `correct_count`, `wrong_count`, `started_at`, `completed_at`). Index
  `idx_review_sessions_student`.
- Trigger `trg_wrong_question_event_after_insert`: sau mỗi event **mới được
  chèn** (bị `INSERT OR IGNORE` bỏ qua thì trigger không chạy), UPSERT
  `wrong_questions`: chỉ tăng `wrong_count` khi `is_mistake = 1`; câu sai từ bài
  thi (`source='exam'`) đặt lại `srs_state='learning'`, `repetitions=0`,
  `interval=0`, `due_at=created_at`; câu đúng chỉ cập nhật lần làm gần nhất,
  không đổi lịch SRS và không đánh dấu mastered. Ôn thủ công sai tăng
  `wrong_count` nhưng không đổi SRS; SM-2 do API ôn tập SRS tính và cập nhật
  (có bảo vệ `srs_last_event_key`), không nằm trong trigger.

Ghi chú vận hành: đã áp dụng local bằng
`npx wrangler d1 migrations apply results-db --local`; chưa áp dụng remote.
Các ràng buộc `CHECK`/UNIQUE/trigger được `check-migrations.js` kiểm tra.

## Ghi chú thiết kế

- `score`, `total_score`, `exam_title`, `answers_json` do server tạo; không
  nhận điểm từ trình duyệt.
- `submitted_at` dùng giờ server. Giá trị mặc định của SQLite cũng là giờ
  server, nhưng Worker sẽ bind tường minh để trả về cùng giá trị đã lưu.
- Không có API xóa kết quả. Dữ liệu cũ được giữ lại.
- Nếu sau này cần nhiều tài khoản giáo viên, thêm bảng riêng bằng migration mới.
