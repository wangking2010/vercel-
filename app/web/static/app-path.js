/*
 * app-path.js —— 路径前缀 + 小站登录态注入
 * 部署在「我的小站」/words/ 下：所有 API 请求自动携带 localStorage.mb_token，
 * 未登录则跳转小站引导页。本地运行时若没有 mb_token 则保持原样（不影响本地使用）。
 */
const APP_PREFIX = document.querySelector('meta[name="app-prefix"]')?.content || '';
function appURL(path) {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !path.startsWith(APP_PREFIX + '/') ? APP_PREFIX + path : path;
}

(function () {
  const nativeFetch = window.fetch.bind(window);
  function mbToken() {
    try { return localStorage.getItem('mb_token') || ''; } catch (_) { return ''; }
  }
  // 只给同源的 /api/ 请求注入 token，静态/外部资源不动
  window.fetch = function (input, init = {}) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const isApi = /\/(api)\//.test(url) || (APP_PREFIX && url.startsWith(APP_PREFIX + '/api/'));
    if (!isApi) return nativeFetch(input, init);

    const token = mbToken();
    const headers = new Headers(init.headers || (typeof input !== 'string' && input.headers) || {});
    if (token) headers.set('Authorization', 'Bearer ' + token);
    const nextInit = { ...init, headers };

    return nativeFetch(input, nextInit).then((res) => {
      if (res.status === 401) {
        try { location.replace('/welcome.html'); } catch (_) {}
      }
      return res;
    });
  };
})();
