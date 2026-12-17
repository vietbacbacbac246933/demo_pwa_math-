/*
 * Danh sách học sinh lớp 12A11 theo số thứ tự (STT).
 * Dùng chung cho toàn bộ đề thi và trang Ngân hàng câu sai.
 *
 * CHỈ SỬA DANH SÁCH Ở MẢNG STUDENT_NAMES BÊN DƯỚI.
 * - Giữ đúng thứ tự: phần tử đầu tiên là STT 1 (Đinh Quốc Anh).
 * - Mỗi tên một dòng, giữ dấu tiếng Việt.
 * - Học sinh vẫn có thể nhập họ tên thủ công; ô STT chỉ tự điền khi
 *   nhập số hợp lệ từ 1 đến hết danh sách và không khóa ô họ tên.
 * - Sau khi sửa danh sách, tăng CACHE_VERSION trong sw.js để PWA tải lại.
 *
 * API toàn cục: window.ExamStudentNames
 *   CLASS_NAME                 -> tên lớp của danh sách ('12A11')
 *   NAMES                      -> bản sao mảng tên
 *   lookup(value)              -> tên theo STT, hoặc '' nếu không hợp lệ
 *   numberOf(name)             -> STT theo tên (không phân biệt dấu/hoa thường), hoặc ''
 *   setup(numberInput, nameInput) -> gắn sự kiện tự điền họ tên khi nhập STT
 */
(function (root) {
  'use strict';

  // ================================================================
  // DANH SÁCH HỌC SINH THEO STT — SỬA TẠI ĐÂY
  // ================================================================
  var CLASS_NAME = '12A11';
  var STUDENT_NAMES = [
    'Đinh Quốc Anh',
    'Trịnh Xuân Tuấn Anh',
    'Vương Quốc Anh',
    'Nguyễn Thiên Bảo',
    'Trần Việt Bắc',
    'Lê Nhã Hồng Châu',
    'Phạm Thị Huyền Châu',
    'Huỳnh Đức Trí Dũng',
    'Vũ Nguyễn Đại Dũng',
    'Nguyễn Hân Dy',
    'Vũ Đình Tiến Đạt',
    'Mai Hải Đăng',
    'Nguyễn Phương Hảo',
    'Nguyễn Trương Gia Huy',
    'Thái Gia Huy',
    'Phạm Khánh Huyền',
    'Nguyễn Thị Hường',
    'Phạm Minh Khang',
    'Lê Hoàng Ngọc Khởi',
    'Nguyễn Lê Anh Khôi',
    'Nguyễn Phúc Lâm',
    'Nguyễn Thị Pha Lê',
    'Nguyễn Thế Long',
    'Nguyễn Tấn Lộc',
    'Trần Thị Phương Nga',
    'Nguyễn Phùng Thảo Ngọc',
    'Phạm Thị Hồng Ngọc',
    'Bùi Thị Lệ Nguyên',
    'Nguyễn Ngọc Yến Nhi',
    'Phan Lê Ngọc Nhiên',
    'Phan Hoài Phong',
    'Trần Xuân Phúc',
    'Nguyễn Văn Như Quỳnh',
    'Đỗ Tân',
    'Nguyễn Lê Thanh Thảo',
    'Trần Thị Hồng Thắm',
    'Châu Ngọc Minh Thư',
    'Trần Nguyễn Mai Thy',
    'Văn Ngọc Bảo Trâm',
    'Nguyễn Ngọc Bảo Trân',
    'Nguyễn Minh Triết',
    'Hà Anh Tuấn',
    'Lê Quang Tuấn',
    'Nguyễn Thị Thanh Vân',
    'Bùi Duy Vũ',
    'Nguyễn Ngọc Tường Vy'
  ];
  // ================================================================

  function normalize(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function fold(value) {
    var text = normalize(value);
    try {
      text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    } catch (error) {}
    return text.replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
  }

  function parseNumber(value) {
    var raw = normalize(value);
    if (!/^\d+$/.test(raw)) return 0;
    var number = parseInt(raw, 10);
    return isFinite(number) ? number : 0;
  }

  function lookup(value) {
    var number = parseNumber(value);
    if (number < 1 || number > STUDENT_NAMES.length) return '';
    return STUDENT_NAMES[number - 1];
  }

  function numberOf(name) {
    var target = fold(name);
    if (!target) return '';
    for (var i = 0; i < STUDENT_NAMES.length; i += 1) {
      if (fold(STUDENT_NAMES[i]) === target) return String(i + 1);
    }
    return '';
  }

  function setup(numberInput, nameInput) {
    if (!numberInput || !nameInput) return;
    numberInput._examStudentNamesNameInput = nameInput;
    if (numberInput._examStudentNamesBound) return;

    function applyNumber() {
      var name = lookup(numberInput.value);
      if (name) {
        var target = numberInput._examStudentNamesNameInput;
        if (target) target.value = name;
      }
    }

    numberInput.addEventListener('input', applyNumber);
    numberInput.addEventListener('change', applyNumber);
    numberInput._examStudentNamesBound = true;
  }

  var api = {
    CLASS_NAME: CLASS_NAME,
    NAMES: STUDENT_NAMES.slice(),
    lookup: lookup,
    numberOf: numberOf,
    setup: setup
  };

  root.ExamStudentNames = api;
})(typeof window !== 'undefined' ? window : this);
