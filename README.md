# Thư viện đề thi THPT

Website đề thi chạy trên **Cloudflare Pages** (gói miễn phí): phần giao diện là
tĩnh, phần nhận và quản lý kết quả dùng **Pages Functions + D1**. Mỗi đề vẫn là
một file HTML độc lập, giữ nguyên câu hỏi, cách chấm và giao diện gốc.

- Học sinh làm bài **không cần tài khoản**, vẫn dùng được **ngoại tuyến**.
- **Cache lười**: Service Worker chỉ tải trước phần lõi (trang chủ, CSS/JS,
  icon). Mỗi đề chỉ được tải và lưu khi học sinh mở đề đó; các đề khác không
  bị tải theo, tránh nghẽn Wi-Fi khi cả lớp cùng vào.
- Kết quả được lưu trong `localStorage` trên thiết bị **và** tự đồng bộ lên D1
  khi có mạng; mất mạng thì xếp hàng trong IndexedDB và tự thử lại.
- Giáo viên đăng nhập bằng mật khẩu dùng chung để xem, lọc và xuất CSV toàn bộ
  kết quả.
- Trang giáo viên tự cập nhật mỗi 10 giây và hiển thị số bài đã nộp, nên cả lớp
  nộp xong là giáo viên thấy đủ mà không phải bấm tải lại.
- Giáo viên có thể xóa kết quả ngay trên trang quản trị; bản ghi được chép
  sang `submissions_archive` trước khi xóa nên hoàn tác được.
- **Ngân hàng câu sai + ôn tập** (`review.html`): sau khi nộp bài, câu sai được
  tự động lưu theo hồ sơ học sinh (snapshot nội dung, đáp án đúng, câu đã chọn,
  số lần sai, lịch sử làm, lịch SM-2). Học sinh lọc/sắp xếp theo môn/đề/trạng
  thái, ôn thủ công hoặc ôn theo lịch **Again / Hard / Good**; câu trả lời ôn
  tập lưu ngoại tuyến trong IndexedDB và tự đồng bộ khi có mạng.
- Định danh học sinh không cần tài khoản: trình duyệt tạo token ngẫu nhiên theo
  cặp (họ tên, lớp), server chỉ lưu **SHA-256** của token. Dữ liệu được cách ly
  theo token; dùng chung thiết bị/trình duyệt có thể mở được hồ sơ đã lưu (xem
  giới hạn ở mục API).
- **Danh sách lớp dùng chung**: `assets/js/class-options.js` là nơi duy nhất sửa
  danh sách lớp cho cả trang làm bài và `review.html`; mặc định chọn **12A11**.
  Ô chọn lớp luôn có mục **“Khác, nhập tay”** để nhập lớp ngoài danh sách; lớp lạ
  và hồ sơ cũ vẫn được giữ nguyên, khớp qua chuẩn hóa.
- **Danh sách học sinh lớp 12A11 theo STT**: `assets/js/student-names.js` là nơi
  duy nhất sửa roster (STT 1 = Đinh Quốc Anh, đủ 45 học sinh). Nhập STT ở trang
  làm bài hoặc trang ôn tập sẽ tự điền họ tên; vẫn có thể nhập/sửa tay.
- Không dùng R2, Supabase, Firebase, VPS, database ngoài hay Worker riêng.
- Điểm do **máy chủ chấm lại** từ bộ đáp án chuẩn; điểm do trình duyệt gửi lên
  bị bỏ qua.

> Đáp án vẫn nằm trong HTML để chấm offline. Máy chủ chấm lại nhằm chống sửa
> điểm, **không** chống người rành kỹ thuật mở mã nguồn xem đáp án.

---

## 1. Cấu trúc thư mục

```text
repository/                        # mở thư mục chỉ thấy 2 mục: Start/ và _system/
├── Start/                         # Giáo viên mở thư mục này để chạy
│   ├── START.bat                  # Mở giao diện quản lý đề (giáo viên)
│   ├── START-CLOUDFLARE.bat       # Deploy trực tiếp bằng terminal (dự phòng)
│   └── START-GITHUB.bat           # Quy trình GitHub Pages cũ
│
│   --- các file web dưới đây vẫn ở gốc repo nhưng bị ẨN (xem ghi chú cuối) ---
├── index.html                     # Trang chủ thư viện
├── review.html                    # Ngân hàng câu sai + ôn thủ công/SRS
├── teacher.html                   # Trang kết quả cho giáo viên
├── manifest.webmanifest           # Manifest PWA dùng chung
├── sw.js                          # Service Worker ở GỐC (scope toàn site)
├── wrangler.jsonc                 # Cấu hình Pages + binding D1
├── _routes.json                   # Chỉ chạy Functions cho /api/*
├── _headers                       # Header cache/security
├── .dev.vars.example              # Mẫu biến môi trường local (không commit .dev.vars)
│
├── exams/
│   ├── toan/de_toan_01.html        # Mỗi đề là một file độc lập
│   └── ...
│
├── assets/
│   ├── css/
│   │   ├── library.css            # CSS trang chủ
│   │   ├── review.css             # CSS trang ngân hàng câu sai
│   │   └── teacher.css            # CSS trang giáo viên
│   ├── js/
│   │   ├── catalog.js             # Danh mục đề — nơi cần sửa khi thêm đề
│   │   ├── library.js             # Tìm kiếm, lọc, đăng ký PWA
│   │   ├── student-names.js       # Roster 12A11 theo STT (STT 1 = Đinh Quốc Anh)
│   │   ├── class-options.js       # Danh sách lớp dùng chung (mặc định 12A11 + Khác, nhập tay)
│   │   ├── result-queue.js        # Hàng đợi IndexedDB + hồ sơ học sinh + đồng bộ
│   │   ├── review.js              # Ngân hàng câu sai, ôn thủ công/SRS, outbox
│   │   └── teacher.js             # Đăng nhập, bảng kết quả, xuất CSV
│   └── icons/
│
├── functions/                     # Cloudflare Pages Functions
│   ├── _lib/
│   │   ├── http.js                 # JSON, lỗi, đọc body, giới hạn kích thước
│   │   ├── auth.js                 # PBKDF2 + cookie HMAC HttpOnly
│   │   ├── scoring.js              # Chấm điểm phía máy chủ
│   │   ├── exam-data.js            # Bộ đáp án chuẩn (sinh tự động)
│   │   ├── question-content.js     # Snapshot nội dung câu + question_key (sinh tự động)
│   │   ├── student.js              # Token học sinh, băm SHA-256, cách ly hồ sơ
│   │   ├── srs.js                  # SM-2 Again/Hard/Good, trạng thái đến hạn
│   │   ├── wrong-bank.js           # Ghi nhận câu sai từ bài thi, chấm ôn tập
│   │   ├── results-query.js        # Lọc/sắp xếp/phân trang an toàn
│   │   ├── rate-limit.js           # Rate limit nộp bài lưu trong D1
│   │   └── turnstile.js            # Xác minh Turnstile (tùy chọn)
│   └── api/
│       ├── health.js
│       ├── config.js               # Cấu hình công khai (site key Turnstile)
│       ├── exams.js
│       ├── submit.js
│       ├── student/{register,me}.js
│       ├── wrong-questions.js       # GET ngân hàng câu sai + thống kê/bộ lọc
│       ├── wrong-questions/{review,history}.js
│       ├── review/sessions.js       # Tạo/đóng phiên + lịch sử phiên ôn tập
│       ├── results.js              # GET danh sách (giáo viên)
│       ├── results/export.js       # GET CSV (giáo viên)
│       ├── results/delete.js       # POST xóa/hoàn tác (giáo viên)
│       └── auth/{login,logout}.js
│
└── _system/                       # FILE HỆ THỐNG — không sửa tay
    ├── migrations/
    │   ├── 0001_create_submissions.sql
    │   ├── 0002_create_submissions_archive.sql
    │   ├── 0003_create_rate_limits.sql
    │   ├── 0004_create_wrong_questions.sql
    │   └── README.md
    ├── docs/
    │   ├── DEPLOY.md               # Triển khai Cloudflare Pages + D1
    │   ├── BACKUP.md               # Sao lưu và khôi phục
    │   └── QUAN-LY-DE.md           # Hướng dẫn Local Helper
    ├── ui/
    │   └── add-exam.html           # Giao diện Local Helper (chỉ chạy trên máy)
    └── tools/
        ├── local-helper.js         # Local Helper (127.0.0.1)
        ├── manage-exam.js          # Đổi tên / xóa đề
        ├── import-exam.js          # Nhập đề mới
        ├── check-library.js        # Kiểm tra danh mục/file đề
        ├── check-migrations.js     # Kiểm tra migration trên SQLite in-memory
        ├── build-exam-data.js      # Sinh exam-data.js từ các file đề
        ├── build-cache-manifest.js # Sinh hash đề cho Service Worker
        ├── patch-exams.js          # Tích hợp ô lớp + hàng đợi vào đề
        ├── optimize-exam-images.js # Ảnh trong đề: PNG/JPEG -> WebP (tuỳ chọn)
        ├── bump-cache-version.js   # Tăng CACHE_VERSION trong sw.js
        ├── update-and-deploy.ps1   # Cập nhật đề + deploy một lần
        ├── deploy-pages.ps1        # Chỉ deploy file tĩnh đã whitelist
        ├── hash-password.js        # Sinh TEACHER_PASSWORD_HASH
        ├── test-sw-lazy.js         # Kiểm tra cache lười (không tải trước đề)
        ├── test-scoring.js         # Đối chiếu chấm điểm client/server
        ├── test-srs.js             # Kiểm thử SM-2, trạng thái, chấm ôn tập, snapshot
        ├── test-wrong-bank.js      # Kiểm thử tích hợp ngân hàng câu sai (local)
        └── test-api.js             # Kiểm thử API trên Wrangler local
```

> **Vì sao file web vẫn nằm ở gốc?** `index.html`, `assets/`, `exams/`, `functions/`,
> `sw.js` và `wrangler.jsonc` **phải** ở gốc repo: GitHub Pages phục vụ từ gốc,
> Cloudflare đọc `functions/` + `wrangler.jsonc` tại gốc, và Service Worker cần
> scope `/`. Vì vậy **không xóa/di chuyển** các file này.
>
> Để thư mục gọn, chúng được đặt thuộc tính **Hidden** của Windows (chỉ ẩn khi
> xem, không ảnh hưởng web/PWA/deploy). `Start\START.bat` tự đặt lại thuộc tính
> này mỗi lần chạy. Muốn xem lại để sửa file:
>
> ```powershell
> # Hiện lại toàn bộ file web ở gốc
> powershell -ExecutionPolicy Bypass -File _system/tools/hide-runtime.ps1 -Show
>
> # Ẩn lại cho gọn
> powershell -ExecutionPolicy Bypass -File _system/tools/hide-runtime.ps1
> ```
>
> Chỉ các công cụ, tài liệu, migration và giao diện trợ lý được gom vào `_system/`.


---

## 2. API

Tất cả phản hồi là JSON (trừ CSV) và có `Cache-Control: no-store`.

| Phương thức | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| `GET` | `/api/health` | công khai | Kiểm tra DB và bảng `submissions` |
| `GET` | `/api/config` | công khai | Site key Turnstile (nếu đã bật) |
| `GET` | `/api/exams` | công khai | Danh mục đề; giáo viên đã đăng nhập thấy thêm số lượt nộp |
| `POST` | `/api/submit` | công khai | Nhận bài, chấm lại, chống trùng, rate limit, tự lưu câu sai |
| `POST` | `/api/student/register` | token học sinh | Tạo/cập nhật hồ sơ học sinh theo token trên thiết bị |
| `GET` | `/api/student/me` | token học sinh | Thông tin hồ sơ học sinh hiện tại |
| `GET` | `/api/wrong-questions` | token học sinh | Ngân hàng câu sai: thống kê, bộ lọc, sắp xếp, phân trang |
| `POST` | `/api/wrong-questions/review` | token học sinh | Chấm một câu ôn tập thủ công hoặc SRS (Again/Hard/Good) |
| `GET` | `/api/wrong-questions/history` | token học sinh | Lịch sử làm câu (theo câu hoặc gần nhất) |
| `GET` | `/api/review/sessions` | token học sinh | Danh sách phiên ôn tập gần nhất |
| `POST` | `/api/review/sessions` | token học sinh | Tạo phiên ôn tập hoặc đánh dấu hoàn thành |
| `GET` | `/api/results` | giáo viên | Danh sách có lọc/sắp xếp/phân trang |
| `GET` | `/api/results/export` | giáo viên | Xuất CSV toàn bộ kết quả khớp bộ lọc |
| `POST` | `/api/results/delete` | giáo viên | Xóa / hoàn tác kết quả (có lưu trữ) |
| `POST` | `/api/auth/login` | công khai | Đăng nhập, đặt cookie phiên |
| `POST` | `/api/auth/logout` | công khai | Xóa cookie phiên |

### `POST /api/submit`

Body tối đa 64 KB, `Content-Type: application/json`:

```json
{
  "submission_id": "uuid-hoặc-mã-8..64-ký-tự",
  "exam_id": "toan_01",
  "student_name": "Nguyễn Văn A",
  "student_class": "12A1",
  "answers": { "0": 2, "1": [0, 2], "2": [true, false] },
  "duration_seconds": 1234,
  "timed_out": false,
  "student_token": "stu_... (tùy chọn, result-queue gửi kèm)"
}
```

- `submission_id` chỉ gồm `A-Z a-z 0-9 _ -`, dài 8–64 ký tự; dùng để chống gửi
  trùng khi mất mạng.
- `student_name` (≤ 80) và `student_class` (≤ 20) bắt buộc.
- `answers` được chuẩn hóa theo đúng loại câu hỏi của đề; giá trị ngoài phạm vi
  bị từ chối.
- Trả `201` khi lưu mới, `200` + `duplicate: true` khi gửi lặp cùng dữ liệu,
  `409` khi dùng lại `submission_id` với dữ liệu khác.
- `score`, `total_score`, `exam_title`, `submitted_at` do máy chủ tạo.
- Rate limit theo IP (mặc định 1000 lượt/10 phút, 300 lượt/phút) trả
  `429 SUBMIT_RATE_LIMITED` kèm `Retry-After`. Ngưỡng cao để cả lớp dùng chung
  IP của trường vẫn nộp được; không hạ thấp chỉ vì một lớp có ~45 học sinh.
- Nếu bật Turnstile, body có thể kèm `turnstile_token`; thiếu/sai token trả
  `403 TURNSTILE_REQUIRED` hoặc `403 TURNSTILE_FAILED`.
- Tự lưu câu sai: với mỗi câu sai/đúng trong bài, server ghi một sự kiện
  `wrong_question_events` (khóa `exam:<submission_id>:<question_key>`, chống
  trùng) và cập nhật `wrong_questions`. Câu sai tăng `wrong_count` và đặt lại
  lịch SRS về trạng thái học lại; câu đúng chỉ cập nhật lần làm gần nhất, không
  đánh dấu thuộc bài. Response vẫn **không** chứa đáp án đúng; trả thêm
  `wrong_recorded` và (với client cũ chưa có token) `student_token` để lưu lại.
- Client cũ không gửi `student_token` vẫn nộp bài bình thường: server tự sinh
  token mới, gắn hồ sơ và trả `student_token` trong response.

### Token học sinh và cách ly dữ liệu

Các API ngân hàng câu sai/ôn tập yêu cầu một trong hai header:

```http
X-Student-Token: stu_...
Authorization: Bearer stu_...
```

- `result-queue.js` tạo token ngẫu nhiên (`stu_` + 32 byte base64url) theo cặp
  `(họ tên, lớp)` đã chuẩn hóa và lưu trong `localStorage` của trình duyệt;
  token cũng được gửi kèm khi nộp bài để nối `submissions.student_id`.
- Server chỉ lưu **SHA-256(token)** trong bảng `students`; token thô không nằm
  trong database hay log. Mọi truy vấn ngân hàng câu sai/ôn tập đều lọc theo
  `student_id` suy ra từ token, nên học sinh không đọc/sửa được dữ liệu của
  người khác khi không có token của họ (lỗi `401 STUDENT_AUTH_REQUIRED` /
  `STUDENT_NOT_REGISTERED`).
- **Giới hạn dùng chung thiết bị:** đây là bearer token lưu trên trình duyệt,
  không phải tài khoản có mật khẩu. Người dùng chung máy/trình duyệt có thể mở
  được hồ sơ đã lưu (ví dụ qua mục đổi hồ sơ trong trang ôn tập). Muốn chống
  dùng chung tuyệt đối cần bổ sung tài khoản/PIN ở giai đoạn sau. Xóa dữ liệu
  trình duyệt sẽ mất token và không truy cập lại hồ sơ cũ được nữa.

### `POST /api/student/register` và `GET /api/student/me`

- `POST /api/student/register` (header token bắt buộc, body ≤ 4 KB):
  `{ "student_name": "...", "student_class": "..." }`. Tạo hồ sơ nếu token
  chưa có (`201`), hoặc cập nhật tên/lớp nếu đã có (`200`).
- `GET /api/student/me`: trả `{ ok, student: { id, student_name, student_class,
  created_at, last_seen_at } }`.

### `GET /api/wrong-questions`

Trả ngân hàng câu sai của đúng học sinh đang xác thực. Tham số:

| Tham số | Giá trị | Ghi chú |
|---|---|---|
| `subject_id` | mã môn | lọc theo môn |
| `exam_id` | mã đề | lọc theo đề (chủ đề) |
| `status` | `all`, `due`, `overdue`, `new`, `learning`, `review`, `mastered` | mặc định `all` |
| `due` | `1` hoặc `true` | tương đương `status=due` khi `status=all` |
| `sort` | `wrong_count`, `recent`, `due`, `random` | mặc định `wrong_count` |
| `limit` | 1–100 | mặc định 50 |
| `offset` | 0–100000 | mặc định 0 |

- `stats`: `{ total, due, overdue, new, learning, review, mastered }` trên toàn
  bộ ngân hàng của học sinh (không phụ thuộc bộ lọc).
- `facets`: `{ subjects: [{id,name,count}], exams: [{id,title,subject_id,count}] }`.
- `items`: mỗi câu gồm `id`, `question_key`, thông tin môn/đề/câu, snapshot
  nội dung câu hỏi (`question`), `correct_answer`, `last_selected_answer`,
  `wrong_count`, các mốc `first_wrong_at`/`last_wrong_at`/`last_attempt_at`/
  `last_outcome`, `srs: { ease_factor, interval_days, repetitions, lapses,
  state, due_at, last_reviewed_at }` và `status: { due, overdue, is_new,
  due_in_days }`.
- `due` = `srs_due_at <= now`; `overdue` = quá hạn hơn 24 giờ; `new` = chưa
  từng ôn SRS (`srs_last_reviewed_at IS NULL`).
- `filtered_total`, `limit`, `offset` dùng để phân trang. Giao diện `review.js`
  tải toàn bộ ngân hàng theo trang (tối đa 500 câu) để lọc/sắp xếp và ôn ngoại
  tuyến.

### `POST /api/wrong-questions/review`

Body ≤ 16 KB, header token bắt buộc. Dùng chung cho ôn thủ công (`manual`) và
SRS (`srs`):

```json
{
  "mode": "srs",
  "question_key": "<64 hex>",
  "answer": [0, 2],
  "rating": "good",
  "session_id": "rev_... (tùy chọn)",
  "event_id": "mã 8..64 ký tự (tùy chọn, dùng để chống trùng khi offline)",
  "duration_ms": 12345
}
```

- Có thể gửi `question_id` (id nội bộ trong ngân hàng của học sinh) thay cho
  `question_key`.
- `answer` được chấm lại phía server theo đúng loại câu hỏi gốc (trắc nghiệm
  một đáp án, nhiều đáp án, đúng/sai). Trả `grading: { answer, ratio, correct,
  outcome }` và `correct_answer`.
- `mode=manual`: ghi lịch sử `source=manual`; nếu làm sai thì tăng
  `wrong_count`, nhưng **không** thay đổi lịch SRS.
- `mode=srs`: bắt buộc `rating` là `again`, `hard` hoặc `good`. Server tính
  SM-2; nếu làm sai thì mức hiệu lực bị hạ xuống `again` (response có
  `downgraded: true`, `requested_rating` khác `effective_rating`). Không bao
  giờ đánh dấu thuộc bài chỉ vì một lần đúng.
- Sự kiện được chống trùng bằng `event_key = client:<student_id>:<event_id>`
  (tự sinh UUID nếu client không gửi). Gửi lại cùng `event_id` trả `200` +
  `duplicate: true` và kết quả đã ghi, không áp dụng SRS lần hai. Dùng lại
  `event_id` cho câu/chế độ khác trả `409 EVENT_ID_CONFLICT`.
- Nếu có `session_id`, bộ đếm của phiên (`answered_count`, `correct_count`,
  `wrong_count`) được tính lại từ các sự kiện đã lưu. Trả `question` đã cập
  nhật, `srs` (khi `mode=srs`) và `session`.

### `GET /api/wrong-questions/history`

Tham số tùy chọn `question_key` (64 hex) và `limit` (1–100, mặc định 50). Trả
các sự kiện của học sinh theo thời gian giảm dần: nguồn (`exam`, `manual`,
`srs`), câu trả lời đã chọn/đáp án đúng, `correct`, `outcome`, `is_mistake`,
`rating`, `duration_ms`, `created_at`, `session_id`, `submission_id`.

### `GET/POST /api/review/sessions`

- `GET ?limit=20` (1–50): danh sách phiên ôn tập gần nhất của học sinh.
- `POST` tạo phiên: `{ "mode": "manual" | "srs", "total_questions": 0..500,
  "filters": { ... } }` → `201` kèm `session`.
- `POST` đóng phiên: `{ "action": "complete", "session_id": "rev_..." }` → đặt
  `completed_at` nếu chưa có và trả `session`.

### Thuật toán ôn tập cách quãng (SM-2 biến thể)

Cài đặt tại `functions/_lib/srs.js`; trạng thái lưu theo từng cặp
`(student_id, question_key)`:

- `again`: `repetitions = 0`, `lapses + 1`, `ease = max(1.3, ease - 0.2)`,
  `interval = 0.01` ngày, `due = now + 10 phút`, trạng thái `learning`.
- `hard`: `ease = max(1.3, ease - 0.15)`, `repetitions + 1`; lần đầu
  `interval = 0.5` ngày, các lần sau `max(1, round(interval * 1.2))`.
- `good`: `repetitions + 1`; lần 1 → 1 ngày, lần 2 → 6 ngày, từ lần 3 →
  `round(interval * ease)` ngày; `ease` không đổi.
- Trạng thái: `new` (chưa ôn SRS), `learning`, `review`, `mastered`. Chỉ
  `mastered` khi `repetitions >= 3` và `interval >= 21` ngày. Làm sai câu hỏi
  luôn áp dụng mức `again`.
- Ôn thủ công không tác động lịch SRS; câu sai trong bài thi mới đặt lại lịch
  về `learning` để ôn lại. Gửi lại sự kiện cũ không áp dụng SM-2 lần nữa nhờ
  `srs_last_event_key`.

### Ngoại tuyến và đồng bộ ôn tập

- `review.js` lưu bản sao ngân hàng câu hỏi vào IndexedDB
  `exam-review-offline` (store `bank`, khóa `student_token`) để mở lại khi mất
  mạng; nếu IndexedDB không khả dụng thì dùng bộ nhớ tạm.
- Câu trả lời ôn tập khi ngoại tuyến được xếp vào store `outbox` (khóa
  `event_id`), hiển thị số câu chờ đồng bộ; khi có mạng (`online`, quay lại
  tab...) tự gửi lại theo đúng thứ tự với cùng `event_id`, server chống trùng
  bằng `event_key`. Phiên ôn và tiến độ được cập nhật lại sau khi đồng bộ.
- Câu sai từ bài thi vẫn đi qua hàng đợi nộp bài hiện có (`exam-results-outbox`)
  và được server ghi nhận khi bài nộp đồng bộ thành công.

### `GET /api/results` và `/api/results/export`

Tham số dùng chung:

| Tham số | Giá trị | Ghi chú |
|---|---|---|
| `exam_id` | mã đề | lọc chính xác |
| `class` | tên lớp | không phân biệt hoa thường |
| `q` | từ khóa | tìm trong họ tên, tối đa 80 ký tự |
| `sort` | `submitted_at`, `score` | mặc định `submitted_at` |
| `order` | `asc`, `desc` | mặc định `desc` |
| `page` | 1–100000 | chỉ `/api/results`, mặc định 1 |
| `page_size` | 1–200 | chỉ `/api/results`, mặc định 50 |

- Mọi giá trị được bind qua prepared statement; `%` và `_` trong `q` được
  escape nên chỉ tìm theo ký tự thường.
- Export dùng cùng bộ lọc nhưng **không phân trang**, tối đa 50.000 dòng/lần.
- CSV có BOM UTF-8 để Excel hiện đúng tiếng Việt, và chống formula injection
  bằng cách thêm `'` trước ô bắt đầu bằng `= + - @`.

### `POST /api/results/delete`

Chỉ giáo viên đã đăng nhập. Body tối đa 8 KB:

| `mode` | Trường gửi kèm | Tác dụng |
|---|---|---|
| `one` | `submission_id` | Xóa 1 bài |
| `filter` | `exam_id` và/hoặc `student_class`, `confirm: "XOA"` | Xóa theo đề/lớp |
| `all` | `confirm: "XOA TAT CA"` | Xóa toàn bộ |
| `restore` | `batch_token` | Hoàn tác một lần xóa |

- Thêm `preview: true` để chỉ đếm số dòng sẽ xóa, không thay đổi dữ liệu.
- Mỗi lần tối đa 5.000 dòng; vượt giới hạn thì phải lọc theo đề hoặc lớp.
- Trước khi xóa, bản ghi được chép sang `submissions_archive` trong cùng một
  transaction. `restore` chèn lại các bản ghi và **giữ** bản lưu trữ để làm
  lịch sử, nên gọi lại nhiều lần không bị nhân bản.

---

## 3. Chạy local

Yêu cầu: Node.js >= 22.5 (để `check-migrations.js` dùng `node:sqlite`) và
Wrangler (chạy qua `npx wrangler`).

```powershell
# 1. Tạo biến môi trường local từ mẫu
Copy-Item .dev.vars.example .dev.vars

# 2. Sinh hash mật khẩu giáo viên (nhập mật khẩu ẩn)
node _system/tools/hash-password.js
# Dán TEACHER_PASSWORD_HASH vào .dev.vars

# 3. Sinh SESSION_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# Dán vào .dev.vars

# 4. Áp migration vào D1 local
npx wrangler d1 migrations apply results-db --local

# 5. Chạy dev server
npx wrangler pages dev . --port 8788
```

Mở `http://127.0.0.1:8788/`. `.dev.vars` và `.wrangler/` đã nằm trong
`.gitignore`; **không commit** hai thứ này.

### Kiểm thử

```powershell
node _system/tools/build-exam-data.js --check
node _system/tools/build-cache-manifest.js --check
node _system/tools/check-migrations.js
node _system/tools/check-library.js
node _system/tools/patch-exams.js --check
node _system/tools/test-sw-lazy.js
node _system/tools/test-scoring.js
node _system/tools/test-srs.js

# Cần dev server đang chạy và mật khẩu giáo viên local
$env:TEST_TEACHER_PASSWORD = "mật-khẩu-local"
node _system/tools/test-api.js

# Cần dev server đang chạy (và đã áp migration 0004 local)
node _system/tools/test-wrong-bank.js
```

- `test-srs.js` kiểm tra thuần (không cần mạng/DB): SM-2, trạng thái
  due/overdue/new, chấm ôn tập theo loại câu, snapshot/dedupe.
- `test-wrong-bank.js` kiểm thử tích hợp API trên Wrangler local: tự lưu câu
  sai, chống trùng, cách ly học sinh, bộ lọc/sắp xếp/phân trang, ôn thủ công,
  SRS, retake, phiên ôn, lịch sử, xung đột `event_id`. Chỉ ghi D1 local và
  dùng hồ sơ riêng cho mỗi lần chạy; có thể đổi địa chỉ bằng `TEST_BASE_URL`.

`test-api.js` chỉ ghi vào D1 **local**. Mỗi lần chạy dùng một lớp riêng
(`T...`/`B...`) để không lẫn với dữ liệu Khác. Bộ test bao phủ: dữ liệu không
hợp lệ, rate limit nộp bài, chấm lại phía máy chủ, gửi trùng, hai lượt đồng
thời, ~100 lượt nộp, phân quyền, SQL injection, CSV đầy đủ/BOM/chống formula,
và đăng xuất.

### Kiểm thử tải tại local

Mở một cửa sổ PowerShell riêng để chạy dev server:

```powershell
npx wrangler pages dev . --port 8788
```

Cửa sổ thứ hai chạy load test, tăng dần số học sinh ảo:

```powershell
# Chạy từng mức riêng
node _system/tools/loadtest.js http://127.0.0.1:8788 toan_01 10
node _system/tools/loadtest.js http://127.0.0.1:8788 toan_01 25
node _system/tools/loadtest.js http://127.0.0.1:8788 toan_01 45
node _system/tools/loadtest.js http://127.0.0.1:8788 toan_01 100

# Hoặc chạy lần lượt nhiều mức trong một lệnh
node _system/tools/loadtest.js http://127.0.0.1:8788 toan_01 --ramp=10,25,45,100

# Gửi lặp mỗi bài 2 lần để kiểm tra chống trùng, bỏ thời gian chờ ngẫu nhiên
node _system/tools/loadtest.js http://127.0.0.1:8788 toan_01 45 --duplicate --delay=0
```

- Mỗi mức dùng một tên lớp riêng (in ra màn hình). Mở `teacher.html`, lọc đúng
  lớp đó để kiểm tra đủ số dòng, rồi dùng chức năng xóa theo lớp.
- Mặc định chờ ngẫu nhiên 0–3 giây như người thật. Dùng `--delay=0` để dồn
  request sát nhau hơn; dùng `--concurrency=50` nếu máy yếu hoặc chạy n rất lớn.
- Script chỉ cho chạy với `localhost`. Muốn chạy với site thật phải thêm
  `--allow-remote` và chỉ chạy trên site của chính bạn.
- Request local đi từ loopback nên được miễn rate limit; muốn kiểm tra
  `429 SUBMIT_RATE_LIMITED`, dùng `test-api.js`.
- Đây là môi trường Wrangler local (một tiến trình, D1 local), không phản ánh
  chính xác hiệu năng mạng/edge của Cloudflare. Chỉ so sánh giữa các lần chạy
  trên cùng một máy.

> Khi đổi `teacher.js`, `result-queue.js`, `sw.js` hoặc bất kỳ file nào trong
> `CORE_PATHS`, tăng `CACHE_VERSION` trong `sw.js` để trình duyệt cài lại cache.

---

## 4. Triển khai

Xem hướng dẫn chi tiết tại [`_system/docs/DEPLOY.md`](_system/docs/DEPLOY.md). Tóm tắt:

1. Tạo D1 database `results-db` trên Cloudflare (hoặc dùng database đã có).
2. Điền `database_id` thật vào `wrangler.jsonc` (file trong repo đã trỏ tới
   database production; chỉ thay nếu tạo database mới).
3. Tạo Pages project nối với repository GitHub.
4. Thêm biến môi trường `TEACHER_PASSWORD_HASH`, `SESSION_SECRET`,
   `TEACHER_SESSION_HOURS` trong **Settings → Environment variables**.
   Tùy chọn: thêm `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` để bật
   Turnstile cho `/api/submit`.
5. Chạy `wrangler d1 migrations apply results-db --remote` một lần (gồm
   `0003` tạo bảng rate limit và `0004` tạo bảng ngân hàng câu sai/ôn tập;
   migration chỉ thêm bảng/cột/index/trigger, không xóa dữ liệu cũ).
6. Deploy (script đã whitelist thêm `review.html`) và kiểm tra `/api/health`
   trả `{"ok":true,"db":"ok","schema":"ready"}`. Đăng nhập giáo viên không cần
   thêm biến môi trường cho tính năng ôn tập.

Bản production hiện tại: <https://de-toan-thpt.pages.dev/>. Deploy bằng script an toàn:

```powershell
powershell -ExecutionPolicy Bypass -File _system/tools/deploy-pages.ps1
```

> **Không chạy `wrangler pages deploy .`**: lệnh đó upload cả `.dev.vars`,
> `backups/`, `_system/tools/`, `_system/migrations/`, `_system/docs/`... lên web. `.assetsignore`
> không có tác dụng với Cloudflare Pages.

> Hash mật khẩu phải dùng 50.000 vòng PBKDF2 (mặc định của
> `_system/tools/hash-password.js`). Hash vài trăm nghìn vòng có thể vượt giới hạn CPU
> của gói miễn phí và làm đăng nhập luôn trả `401`.

---

## 5. Sao lưu và khôi phục

Xem chi tiết tại [`_system/docs/BACKUP.md`](_system/docs/BACKUP.md). Tóm tắt:

- **D1 Time Travel**: mốc khôi phục theo thời gian của Cloudflare.
- **Xuất SQL định kỳ**: `wrangler d1 export results-db --remote --output backups/...`
- **Xuất CSV của giáo viên**: tiện để xem/đối chiếu, **không** phải bản sao lưu
  đầy đủ của database.
- File backup chứa dữ liệu học sinh: giữ trong `backups/` (đã gitignore), không
  gửi qua chat hay commit.

---

## 6. Thêm / cập nhật đề

### Cách nhanh (khuyến nghị) — giao diện Local Helper

1. Mở thư mục `Start\` rồi nhấp đúp `START.bat`.
2. Kéo thả file `.html`, cả thư mục export hoặc `.zip` vào giao diện.
3. Kiểm tra môn, kế hoạch thêm/cập nhật rồi bấm **Đăng lên thư viện**.

Local Helper chỉ lắng nghe trên `127.0.0.1`, dùng token ngẫu nhiên cho mỗi
phiên và mở giao diện `_system/ui/add-exam.html` trong trình duyệt. Giao diện
gọi lại đúng quy trình cũ (`import-exam.js` → `update-and-deploy.ps1` →
`deploy-pages.ps1`), không tạo thêm dịch vụ hay cơ sở dữ liệu nào.

- Đề **trùng mã** mặc định được thêm thành **đề mới** để không ghi đè bản cũ.
  Chỉ khi chủ động chọn **Cập nhật** thì bản cũ mới bị thay thế, và luôn được
  sao lưu vào `backups/exam-updates/`.
- **Đổi tên / xóa đề đã có** (kể cả đề đã đăng Cloudflare từ trước) nằm trong
  thẻ **Quản lý đề đã có**: bấm chip môn để xem danh sách, rồi chọn ✏️ hoặc 🗑.
  Đổi tên chỉ sửa tiêu đề hiển thị (giữ mã đề để không mất lịch sử làm bài);
  xóa thì chuyển file vào `backups/exam-deletes/` trước khi gỡ khỏi catalog.
  Cả hai thao tác đều tự kiểm tra thư viện, tăng `CACHE_VERSION` và deploy.
- Nếu pipeline kiểm tra/deploy lỗi, catalog và thư mục `exams/` được khôi phục
  về trạng thái trước khi đăng.
- Snapshot và log của trợ lý nằm trong `%LOCALAPPDATA%\ExamLibraryHelper\`,
  không nằm trong repo.
- Đóng trình duyệt không làm mất tiến trình đang chạy; mở lại giao diện để
  xem tiếp. Bấm **Tắt trợ lý** hoặc để trợ lý tự tắt sau 60 phút không dùng.

### Deploy bằng terminal (dự phòng)

1. Chép file `.html` (hoặc thư mục export / `.zip`) đề mới vào thư mục project.
2. Mở thư mục `Start\` rồi nhấp đúp `START-CLOUDFLARE.bat`.

Script tự quét file mới ở thư mục gốc, nhập vào `exams/`, rồi chạy
`optimize-exam-images` → `patch-exams` → `build-exam-data` → `build-cache-manifest`
→ `check-library` → `test-sw-lazy` → `test-scoring` → tăng `CACHE_VERSION`
→ `deploy-pages.ps1`. Không commit/push GitHub, không deploy thư mục gốc.

Nếu chỉ sửa đề đã có, cứ nhấp đúp: script báo "Không tìm thấy đề mới nào"
rồi vẫn cập nhật và deploy bình thường.

### Tối ưu ảnh trong đề (WebP)

Đề do hệ thống tạo thường nhúng ảnh PNG base64, rất nặng (một đề có thể 2,4 MB).
Bước `optimize-exam-images` tự chuyển ảnh sang **WebP q90**, giảm khoảng 86%
dung lượng ảnh mà mắt thường không phân biệt được. Ảnh vẫn nằm trong đề nên
chế độ ngoại tuyến hoạt động y như cũ.

Bước này cần thư viện `sharp`, cài một lần trên máy giáo viên:

```powershell
cd _system\tools
npm install
```

Nếu chưa cài, pipeline chỉ in cảnh báo và bỏ qua bước này (không làm hỏng việc
đăng đề). Chạy tay:

```powershell
node _system/tools/optimize-exam-images.js --dry-run    # xem trước
node _system/tools/optimize-exam-images.js              # tối ưu
node _system/tools/optimize-exam-images.js --check      # kiểm tra còn ảnh nặng
node _system/tools/optimize-exam-images.js --revert=<mốc>  # hoàn tác
```

Bản gốc của mỗi đề được sao lưu trong `backups/exam-images/<mốc>/` trước khi ghi.

Chạy bằng dòng lệnh:

```powershell
# Tự quét file mới trong thư mục project
powershell -ExecutionPolicy Bypass -File _system/tools/update-and-deploy.ps1

# Chỉ định rõ file
powershell -ExecutionPolicy Bypass -File _system/tools/update-and-deploy.ps1 -ExamPath "C:\de-moi.html"
```

Truyền tham số của `import-exam` qua `Start\START-CLOUDFLARE.bat`:

```bat
Start\START-CLOUDFLARE.bat --subject toan --number 3 --title "Đề Toán số 3"
Start\START-CLOUDFLARE.bat --check-only
Start\START-CLOUDFLARE.bat --no-deploy
```

Tùy chọn của script PowerShell: `-CheckOnly` (chỉ kiểm tra), `-NoDeploy`
(chuẩn bị, chưa deploy), `-Yes` (không hỏi lại).

### Quy trình GitHub Pages cũ

`Start\START-GITHUB.bat` giữ nguyên luồng cũ (yêu cầu nhánh `main`, không chạy
`build-exam-data`, không deploy Cloudflare). `Start\START.bat --github` hoặc
`Start\START.bat --dry-run`/`--no-push` sẽ chuyển tiếp sang script này. Không dùng
luồng GitHub cho `de-toan-thpt.pages.dev`.

### Cách thủ công

1. Đặt file vào `exams/<môn>/de_<môn>_<số>.html`, giữ khối
   `<script id="quiz-data" type="application/json">` và đúng `id`.
2. Thêm mục vào `assets/js/catalog.js`.
3. Chạy `node _system/tools/patch-exams.js` để thêm ô STT tự điền tên, dropdown lớp dùng chung + hàng đợi nộp bài.
4. Chạy `node _system/tools/build-exam-data.js` để cập nhật bộ đáp án máy chủ.
5. Chạy `node _system/tools/build-cache-manifest.js` để cập nhật hash đề.
6. Chạy `node _system/tools/check-library.js`, `node _system/tools/test-scoring.js`,
   `node _system/tools/patch-exams.js --check`.
7. Chạy `node _system/tools/bump-cache-version.js`.

### Cập nhật danh sách lớp và danh sách học sinh

- Lớp: sửa mảng `CLASS_OPTIONS` ở đầu `assets/js/class-options.js` (chỉ sửa một
  nơi, dùng chung cho toàn bộ đề và `review.html`). Lớp mặc định là `12A11`
  (`DEFAULT_CLASS`); hồ sơ cũ và lớp khác vẫn giữ nguyên khi đã có giá trị.
  Học sinh vẫn chọn **“Khác, nhập tay”** để nhập lớp không có trong danh sách.
- Học sinh lớp 12A11 theo STT: sửa mảng `STUDENT_NAMES` ở đầu
  `assets/js/student-names.js` (chỉ sửa một nơi). Phần tử đầu tiên là STT 1
  (hiện là Đinh Quốc Anh); nhập STT hợp lệ sẽ tự điền họ tên ở cả đề thi và
  trang ôn tập, không khóa nhập tay.
- Sau khi sửa, tăng `CACHE_VERSION` trong `sw.js` (hoặc chạy
  `node _system/tools/bump-cache-version.js`) trước khi deploy để PWA tải lại
  file mới.

> Mỗi thay đổi cấu trúc database phải là một file mới trong `_system/migrations/`.
> Không sửa migration đã chạy trên môi trường thật.

---

## 7. Câu hỏi thường gặp

**Thêm đề mà trang chủ không đổi?**
Kiểm tra `assets/js/catalog.js`, chạy `node _system/tools/check-library.js`. Nếu đang
offline, tăng `CACHE_VERSION` rồi mở online một lần.

**Đề mới mở được nhưng không dùng offline?**
Mở đề đó một lần khi còn mạng; Service Worker tự lưu đúng đề vừa mở. Không cần
tải trước cả thư viện. Chỉ tăng `CACHE_VERSION` sau khi deploy thay đổi file
tĩnh để trình duyệt cài lại bản mới.

**Kết quả không lên trang giáo viên?**
- Kiểm tra `/api/health`.
- Mở DevTools → Application → IndexedDB → `exam-results-outbox`: bản ghi
  `pending` sẽ tự thử lại khi có mạng hoặc khi quay lại tab.
- Bấm “Thử lại” trên thông báo, hoặc tải lại trang khi đã có mạng.

**Đăng xuất rồi vẫn xem được kết quả?**
Cookie phiên là cookie `HttpOnly`; sau khi `/api/auth/logout` trả về, trình
duyệt mới xóa cookie. Nếu vừa bấm đăng xuất mà gọi API ngay lập tức, hãy đợi
phản hồi đăng xuất hoàn tất. API không lưu cookie trong localStorage.

**Câu sai không hiện trong ngân hàng câu sai?**
- Kiểm tra đã chạy migration `0004_create_wrong_questions.sql` trên D1 đang
  dùng chưa (`/api/health` phải trả `schema: "ready"`).
- Mở `review.html` trên cùng trình duyệt đã nộp bài (token học sinh lưu trong
  `localStorage`); nếu đổi trình duyệt/xóa dữ liệu trang, hồ sơ mới sẽ không
  thấy dữ liệu cũ. Bài nộp ngoại tuyến chỉ vào ngân hàng sau khi đồng bộ xong.
- Xem thêm DevTools → Application → IndexedDB → `exam-review-offline` (bản sao
  ngân hàng và `outbox` câu trả lời ôn tập chờ đồng bộ).

**Ôn tập SRS khác lịch mong đợi?**
- Làm sai câu hỏi luôn bị hạ về `again` (dù chọn Hard/Good); chỉ câu đúng mới
  áp dụng mức đã chọn.
- `overdue` tính khi quá hạn hơn 24 giờ; câu mới chưa ôn SRS có trạng thái
  `new` và due ngay.
- Gửi lại cùng `event_id` không cộng lần nữa; mã khác cho cùng câu mới được
  tính là một lượt ôn mới.

**Lịch sử của đề cũ biến mất?**
Lịch sử nằm trong `localStorage` của từng trình duyệt/thiết bị. Đổi trình duyệt
hoặc xóa dữ liệu website sẽ mất lịch sử máy đó; kết quả đã đồng bộ vẫn còn trên
trang giáo viên.

**Có thể dùng ảnh trong đề không?**
Có. Đặt ảnh trong `assets/images/` và tham chiếu bằng đường dẫn tương đối
`../../assets/images/ten-anh.png`. Ảnh được cache khi mở đề lần đầu; muốn cache
sẵn thì thêm vào `CORE_PATHS` trong `sw.js`.
