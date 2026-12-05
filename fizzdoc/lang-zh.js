// 中文访客首次打开首页时，直接进中文版；在国内语言菜单里选过就以用户的选择为准。
// 只管首页：工具页的语言由站内链接的前缀决定，不会出现跳转打架。
(function () {
  var KEY = 'fizzdoc-lang-picked';
  try {
    if (!localStorage.getItem(KEY)) {
      var path = location.pathname;
      var home = path === '/fizzdoc/' || path === '/fizzdoc' || path === '/fizzdoc/index.html';
      if (home && /^zh\b/i.test(navigator.language || '')) {
        location.replace('/fizzdoc/zh/' + location.search + location.hash);
        return;
      }
    }
  } catch (error) {
    /* 存储被禁用时保持当前页，不跳转 */
  }
  document.addEventListener('DOMContentLoaded', function () {
    var select = document.getElementById('lang-select');
    if (select) select.addEventListener('change', function () {
      try { localStorage.setItem(KEY, '1'); } catch (error) {}
    });
  });
})();
