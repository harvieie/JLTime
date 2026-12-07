/* JL Time 离线缓存：页面永远取最新，图片/静态走缓存（没网也能看）
   v5：只缓存「成功」的响应。以前 404 的图片/缩略图也会被存下来，
   之后每次打开都命中那个 404，表现出来就是「有些图一直加载不出来」。 */
const CACHE = 'jltime-v5';

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', './index.html'])).catch(() => {}));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if(e.request.method !== 'GET') return;
  const url = new URL(e.request.url);

  // 页面本体：网络优先（保证改动立刻生效），失败才用缓存
  if(e.request.mode === 'navigate' || url.pathname.endsWith('/index.html')){
    e.respondWith(
      fetch(e.request, { cache: 'no-store' })
        .then(resp => {
          if(resp && resp.ok){
            const copy = resp.clone();
            caches.open(CACHE).then(c => c.put('./index.html', copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match('./index.html').then(r => r || caches.match('./')))
    );
    return;
  }

  // 图片等静态资源：缓存优先，但只缓存成功响应；失败的不写缓存，下次还能重试
  e.respondWith(
    caches.match(e.request).then(hit => {
      if(hit) return hit;
      return fetch(e.request).then(resp => {
        if(resp && resp.ok && resp.status === 200){
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        }
        return resp;
      });
    })
  );
});
