/* JL Time 离线缓存
   v18：页面重新改成「先出缓存、后台校验」——
        - 打开页面立刻用缓存，不再等 github.io 的往返（上一版网络优先，手机上每次都要等 2.5 秒甚至整个 594KB 下载完）
        - 后台用 ETag 条件请求校验（304 不耗流量），发现版本变了才给页面发消息，页面自己刷新一次
        - 图片等静态资源仍然缓存优先、只存 200
        - data/（云端备份）永不进缓存 */
const CACHE = 'jltime-v27';
const ETAG_KEY = './__page_etag';

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(['./']).catch(() => {})).catch(() => {})
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function putPage(resp){
  try{
    const cache = await caches.open(CACHE);
    await cache.put('./index.html', resp.clone());
    const etag = resp.headers.get('etag') || resp.headers.get('last-modified') || '';
    if(etag) await cache.put(ETAG_KEY, new Response(etag));
  }catch(e){}
}

async function revalidate(request){
  try{
    const cache = await caches.open(CACHE);
    const oldResp = await cache.match(ETAG_KEY);
    const oldTag = oldResp ? await oldResp.text() : '';
    const headers = {};
    if(oldTag) headers['If-None-Match'] = oldTag;
    const resp = await fetch(new Request(request.url, { cache: 'no-store', headers: headers }));
    if(resp.status === 304) return;          // 没变，什么都不做
    if(!resp || !resp.ok) return;            // 失败就当没检查过，继续用缓存
    const newTag = resp.headers.get('etag') || resp.headers.get('last-modified') || '';
    await putPage(resp);
    if(oldTag && newTag && oldTag !== newTag){
      const cs = await self.clients.matchAll({ type: 'window' });
      cs.forEach(c => c.postMessage({ type: 'jlt-update', tag: newTag }));
    }
  }catch(e){}
}

self.addEventListener('fetch', e => {
  if(e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // 云端备份数据（data/）：绝不走缓存，必须每次都是最新的
  if(url.pathname.indexOf('/data/') >= 0) return;

  // 页面本体：有缓存立刻给（秒开），后台再校验有没有新版本
  if(e.request.mode === 'navigate' || url.pathname.endsWith('/index.html')){
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match('./index.html');
      if(hit){
        e.waitUntil(revalidate(e.request));
        return hit;
      }
      try{
        const resp = await fetch(new Request(e.request.url, { cache: 'no-store' }));
        if(resp && resp.ok){ e.waitUntil(putPage(resp.clone())); return resp; }
      }catch(err){}
      return (await caches.match('./')) || new Response('offline', { status: 503 });
    })());
    return;
  }

  // 图片等静态资源：缓存优先，只缓存真实的 200
  e.respondWith(
    caches.match(e.request).then(hit => {
      if(hit) return hit;
      const cross = url.origin !== self.location.origin;
      const req = cross ? new Request(url.href, { mode: 'cors', credentials: 'omit', cache: 'default' }) : e.request;
      return fetch(req).then(resp => {
        if(resp && resp.ok && resp.status === 200){
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        }
        return resp;
      }).catch(() => caches.match(e.request).then(r => r || Response.error()));
    })
  );
});
