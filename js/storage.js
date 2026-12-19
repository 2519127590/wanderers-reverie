/* 幻境行记 · 存档（localStorage，失败静默） */
(function () {
  'use strict';
  var HJ = (window.HJ = window.HJ || {});
  var KEY = 'hj.wanderer.save.v1';

  function ls() {
    try { return window.localStorage || null; } catch (e) { return null; }
  }

  HJ.storage = {
    KEY: KEY,
    /** 读档：返回对象或 null（不存在/损坏/被禁用） */
    load: function () {
      var s = ls();
      if (!s) return null;
      try {
        var raw = s.getItem(KEY);
        if (!raw) return null;
        var o = JSON.parse(raw);
        return o && typeof o === 'object' ? o : null;
      } catch (e) { return null; }
    },
    /** 写档：只存可序列化的纯数据 */
    save: function (obj) {
      var s = ls();
      if (!s) return false;
      try { s.setItem(KEY, JSON.stringify(obj)); return true; } catch (e) { return false; }
    },
    clear: function () {
      var s = ls();
      if (s) try { s.removeItem(KEY); } catch (e) { /* 忽略 */ }
    }
  };
})();
