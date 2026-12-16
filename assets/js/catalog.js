/*
 * DANH MỤC ĐỀ THI CỦA THƯ VIỆN
 * ------------------------------------------------------------------
 * Đây là nơi DUY NHẤT cần sửa khi thêm / bớt / đổi tên một đề.
 * Trang chủ (index.html) và Service Worker (sw.js) đều đọc file này.
 *
 * Quy tắc thêm đề:
 *   1. Đặt file HTML vào exams/<môn>/<tên file>.html
 *   2. Thêm một mục vào đúng môn trong mảng "exams" bên dưới.
 *   3. "id" phải duy nhất và trùng với "id" trong khối quiz-data của file đề.
 *   4. "file" là đường dẫn tính từ thư mục gốc của repository.
 *
 * File này cố tình viết bằng JavaScript (không phải JSON) để trang chủ
 * vẫn chạy được khi mở trực tiếp bằng file:// và Service Worker có thể
 * nạp bằng importScripts().
 */
(function (root) {
  'use strict';

  root.EXAM_LIBRARY = {
    version: 1,
    title: 'Thư viện đề thi THPT',
    subtitle: 'Ôn tập và kiểm tra trực tuyến, dùng được ngoại tuyến trên điện thoại và máy tính.',
    updatedAt: '2026-12-16',

    subjects: [
      {
        id: 'toan',
        name: 'Toán',
        icon: '∑',
        description: 'Đề trắc nghiệm Toán THPT, có chấm điểm và lưu lịch sử làm bài trên thiết bị.',
        exams: [
          {
            id: 'toan_02',
            title: 'Đề Thi THPTQG Toán',
            file: 'exams/toan/de_toan_02.html',
            description: 'Đề trắc nghiệm Toán: 22 câu, 10 điểm.',
            questions: 22,
            points: 10,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-11-07'
          }
        ]
      },
      {
        id: 'ly',
        name: 'Vật lí',
        icon: '⚛',
        description: 'Đề trắc nghiệm Vật lí THPT, chấm điểm và lưu lịch sử ngay trên thiết bị.',
        exams: [
          {
            id: 'ly_01',
            title: 'Đề Thi THPT Lý 2026',
            file: 'exams/ly/de_ly_01.html',
            description: 'Đề trắc nghiệm Vật lí: 28 câu, 10 điểm.',
            questions: 28,
            points: 10,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-11-07'
          }
        ]
      },
      {
        id: 'hoa',
        name: 'Hóa học',
        icon: '⚗',
        description: 'Đề trắc nghiệm Hóa học THPT, chấm điểm và lưu lịch sử ngay trên thiết bị.',
        exams: [
          {
            id: 'hoa_01',
            title: 'Đề Thi THPT Hóa 2026',
            file: 'exams/hoa/de_hoa_01.html',
            description: 'Đề trắc nghiệm Hóa học: 28 câu, 10 điểm.',
            questions: 28,
            points: 10,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-11-07'
          }
        ]
      },
      {
        id: 'sinh',
        name: 'Sinh học',
        icon: '🧬',
        description: 'Đề trắc nghiệm Sinh học THPT, chấm điểm và lưu lịch sử ngay trên thiết bị.',
        exams: [
          {
            id: 'sinh_09',
            title: 'Bài 8-9',
            file: 'exams/sinh/de_sinh_09.html',
            description: 'Đề trắc nghiệm Sinh học: 26 câu, 15 điểm.',
            questions: 26,
            points: 15,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-11-11'
          },
          {
            id: 'sinh_07',
            title: 'Bài 7',
            file: 'exams/sinh/de_sinh_07.html',
            description: 'Đề trắc nghiệm Sinh học: 9 câu, 9 điểm.',
            questions: 9,
            points: 9,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-11-16'
          },,
          {
            id: 'sinh_12',
            title: 'Bài 12',
            file: 'exams/sinh/de_sinh_12.html',
            description: 'Đề trắc nghiệm Sinh học: 22 câu, 22 điểm.',
            questions: 22,
            points: 22,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-11-16'
          },
          {
            id: 'sinh_14',
            title: 'Bài 2 Sinh',
            file: 'exams/sinh/de_sinh_14.html',
            description: 'Đề trắc nghiệm Sinh học: 19 câu, 19 điểm.',
            questions: 19,
            points: 19,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-07'
          },
          {
            id: 'sinh_15',
            title: 'Bài 10+11 Sinh',
            file: 'exams/sinh/de_sinh_15.html',
            description: 'Đề trắc nghiệm Sinh học: 22 câu, 22 điểm.',
            questions: 22,
            points: 22,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-07'
          },
          {
            id: 'sinh_16',
            title: 'Bài 1 Sinh',
            file: 'exams/sinh/de_sinh_16.html',
            description: 'Đề trắc nghiệm Sinh học: 11 câu, 11 điểm.',
            questions: 11,
            points: 11,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-07'
          },
          {
            id: 'sinh_17',
            title: 'Bài 3 Sinh',
            file: 'exams/sinh/de_sinh_17.html',
            description: 'Đề trắc nghiệm Sinh học: 12 câu, 12 điểm.',
            questions: 12,
            points: 12,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-13'
          },
          {
            id: 'sinh_18',
            title: 'Bài 4 Sinh',
            file: 'exams/sinh/de_sinh_18.html',
            description: 'Đề trắc nghiệm Sinh học: 13 câu, 13 điểm.',
            questions: 13,
            points: 13,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-13'
          },
          {
            id: 'sinh_19',
            title: 'Bài 5 Sinh',
            file: 'exams/sinh/de_sinh_19.html',
            description: 'Đề trắc nghiệm Sinh học: 12 câu, 12 điểm.',
            questions: 12,
            points: 12,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-13'
          }
        ]
      },
      {
        id: 'su',
        name: 'Lịch sử',
        icon: '🏛',
        description: 'Đề trắc nghiệm Lịch sử THPT, chấm điểm và lưu lịch sử ngay trên thiết bị.',
        exams: [
          {
            id: 'su_01',
            title: 'Bài 5 Sử',
            file: 'exams/su/de_su_01.html',
            description: 'Đề trắc nghiệm Lịch sử: 38 câu, 38 điểm.',
            questions: 38,
            points: 38,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-07'
          },
          {
            id: 'su_02',
            title: 'Bài 6 Sử',
            file: 'exams/su/de_su_02.html',
            description: 'Đề trắc nghiệm Lịch sử: 35 câu, 35 điểm.',
            questions: 35,
            points: 35,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-07'
          },
          {
            id: 'su_03',
            title: 'Bài 7 Sử',
            file: 'exams/su/de_su_03.html',
            description: 'Đề trắc nghiệm Lịch sử: 34 câu, 34 điểm.',
            questions: 34,
            points: 34,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-07'
          },
          {
            id: 'su_04',
            title: 'Bài 8 Sử',
            file: 'exams/su/de_su_04.html',
            description: 'Đề trắc nghiệm Lịch sử: 49 câu, 49 điểm.',
            questions: 49,
            points: 49,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-07'
          },
          {
            id: 'su_09',
            title: 'Bài 9',
            file: 'exams/su/de_su_09.html',
            description: 'Đề trắc nghiệm Lịch sử: 27 câu, 27 điểm.',
            questions: 27,
            points: 27,
            minutes: 0,
            mode: 'practice',
            tags: [],
            addedAt: '2026-12-16'
          }
        ]
      },
      {
        id: 'anh',
        name: 'Tiếng Anh',
        icon: 'A',
        description: 'Đề trắc nghiệm Tiếng Anh THPT.',
        exams: []
      },
      {
        id: 'van',
        name: 'Ngữ văn',
        icon: '✎',
        description: 'Đề đọc hiểu và nghị luận Ngữ văn THPT.',
        exams: []
      }
    ]
  };
})(typeof self !== 'undefined' ? self : this);
