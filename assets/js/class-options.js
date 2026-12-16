/*
 * Danh sách lớp dùng chung cho trang làm bài và trang Ngân hàng câu sai.
 *
 * CHỈ SỬA DANH SÁCH Ở MẢNG CLASS_OPTIONS BÊN DƯỚI.
 * - Thêm/bớt lớp trong mảng (giữ dấu nháy đơn, mỗi lớp một dòng).
 * - Học sinh vẫn có thể chọn "Khác, nhập tay" để nhập lớp không có trong
 *   danh sách; lớp lạ vẫn được lưu và khớp hồ sơ cũ qua chuẩn hóa.
 * - Sau khi sửa danh sách, tăng CACHE_VERSION trong sw.js để PWA tải lại.
 *
 * API toàn cục: window.ExamClassOptions
 *   optionsHtml(value)          -> HTML các <option> (đã escape)
 *   setup(select, other, value) -> dựng options, gán giá trị, gắn sự kiện
 *   setValue(select, other, value) -> đổi giá trị đang chọn
 *   read(select, other)         -> đọc lớp đã chọn/nhập (đã trim)
 *   focus(select, other)        -> focus đúng select hoặc ô nhập tay
 */
(function (root) {
  'use strict';

  // ================================================================
  // DANH SÁCH LỚP DÙNG CHUNG — SỬA TẠI ĐÂY KHI ĐẦU NĂM HỌC
  // ================================================================
  var CLASS_OPTIONS = [
    '12A11',
    '10A1', '10A2', '10A3', '10A4', '10A5', '10A6',
    '11A1', '11A2', '11A3', '11A4', '11A5', '11A6',
    '12A1', '12A2', '12A3', '12A4', '12A5', '12A6'
  ];
  // Lớp mặc định khi chưa có giá trị (hồ sơ mới, đề mới). Hồ sơ cũ và lớp
  // khác vẫn được giữ nguyên khi đã có giá trị truyền vào.
  var DEFAULT_CLASS = '12A11';
  // ================================================================

  var OTHER_VALUE = '__other__';
  var OTHER_LABEL = 'Khác, nhập tay';
  var PLACEHOLDER_LABEL = 'Chọn lớp';

  function normalize(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Trả về tên lớp trong danh sách nếu khớp (không phân biệt hoa/thường),
  // ngược lại trả về chuỗi rỗng.
  function findListed(value) {
    var target = normalize(value).toLowerCase();
    if (!target) return '';
    for (var i = 0; i < CLASS_OPTIONS.length; i += 1) {
      var name = normalize(CLASS_OPTIONS[i]);
      if (name && name.toLowerCase() === target) return name;
    }
    return '';
  }

  function optionsHtml(selected) {
    var raw = normalize(selected) || DEFAULT_CLASS;
    var matched = findListed(raw);
    var isOther = !!raw && !matched;
    var html = '<option value="">' + escapeHtml(PLACEHOLDER_LABEL) + '</option>';
    for (var i = 0; i < CLASS_OPTIONS.length; i += 1) {
      var name = normalize(CLASS_OPTIONS[i]);
      if (!name) continue;
      html += '<option value="' + escapeHtml(name) + '"' +
        (matched === name ? ' selected' : '') + '>' + escapeHtml(name) + '</option>';
    }
    html += '<option value="' + OTHER_VALUE + '"' +
      (isOther ? ' selected' : '') + '>' + escapeHtml(OTHER_LABEL) + '</option>';
    return html;
  }

  function toggleOther(select, other) {
    if (!other) return;
    var isOther = !!select && select.value === OTHER_VALUE;
    other.hidden = !isOther;
    if (isOther) other.removeAttribute('aria-hidden');
    else other.setAttribute('aria-hidden', 'true');
  }

  function setValue(select, other, value) {
    if (!select) return;
    var raw = normalize(value) || DEFAULT_CLASS;
    var matched = findListed(raw);
    var isOther = !!raw && !matched;
    select.innerHTML = optionsHtml(raw);
    if (matched) select.value = matched;
    else if (isOther) select.value = OTHER_VALUE;
    else select.value = '';
    if (other) {
      other.value = isOther ? raw : '';
      toggleOther(select, other);
    }
  }

  function read(select, other) {
    if (!select) return '';
    if (select.value === OTHER_VALUE) {
      return normalize(other ? other.value : '');
    }
    return normalize(select.value);
  }

  function focus(select, other) {
    try {
      if (select && select.value === OTHER_VALUE && other) other.focus();
      else if (select) select.focus();
      else if (other) other.focus();
    } catch (error) {}
  }

  function setup(select, other, value) {
    if (!select) return;
    if (!select._examClassOptionsBound) {
      select.addEventListener('change', function () {
        var otherEl = select._examClassOther || other || null;
        toggleOther(select, otherEl);
        if (select.value === OTHER_VALUE) focus(select, otherEl);
      });
      select._examClassOptionsBound = true;
    }
    select._examClassOther = other || null;
    setValue(select, other, value);
  }

  var api = {
    CLASS_OPTIONS: CLASS_OPTIONS.slice(),
    DEFAULT_CLASS: DEFAULT_CLASS,
    OTHER_VALUE: OTHER_VALUE,
    OTHER_LABEL: OTHER_LABEL,
    normalize: normalize,
    escapeHtml: escapeHtml,
    optionsHtml: optionsHtml,
    setup: setup,
    setValue: setValue,
    read: read,
    focus: focus,
    toggleOther: toggleOther
  };

  root.ExamClassOptions = api;
})(typeof window !== 'undefined' ? window : this);
