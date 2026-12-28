/* JL Time 离线缓存
   v5：只缓存「成功」的响应（以前 404 会被存下来，永远加载不出来）。
   v6：页面本体改成「先出缓存、后台校验」——
       - 有缓存就立刻返回，首屏不用等 github.io 那一秒多的往返（手机上最明显）
       - 同时后台拉最新版，发现 ETag 变了就给页面发消息，页面自己刷新一次
       - 图片等静态资源仍然缓存优先、只存 200 */
const CACHE = 'jltime-v17';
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
    const resp = await fetch(new Request(request.url, { cache: 'no-store' }));
    if(!resp || !resp.ok) return;
    const cache = await caches.open(CACHE);
    const old = await cache.match(ETAG_KEY);
    const oldTag = old ? await old.text() : '';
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

  // 页面本体：网络优先（最多等 2.5 秒），拿到最新代码就用最新的；弱网/离线才退回缓存
  if(e.request.mode === 'navigate' || url.pathname.endsWith('/index.html')){
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match('./index.html');
      const net = fetch(new Request(e.request.url, { cache: 'no-store' }))
        .then(resp => { if(resp && resp.ok){ e.waitUntil(putPage(resp.clone())); return resp; } return null; })
        .catch(() => null);
      if(!hit) return (await net) || (await caches.match('./')) || new Response('offline', { status: 503 });
      const fast = await Promise.race([net, new Promise(r => setTimeout(() => r('__timeout__'), 2500))]);
      if(fast && fast !== '__timeout__') return fast;
      e.waitUntil(net.then(r => { if(r && r.ok) return revalidate(e.request); }).catch(() => {}));
      return hit;
    })());
    return;
  }

  // 图片等静态资源：缓存优先，只缓存真实的 200
  // 跨域图（jsDelivr）用 cors 模式拿，才看得到真实状态码；
  // 否则拿到的是 opaque（status 0），404 也会被存起来 → 图永远坏掉。
  e.respondWith(
    caches.match(e.request).then(hit => {
      if(hit) return hit;
      const cross = url.origin !== self.location.origin;
      const req = cross ? new Request(url.href, { mode: 'cors', credentials: 'omit', cache: 'default' }) : e.request;
      return fetch(req).then(resp => {
        // 只缓存缩略图；原图（几 MB）由页面自己存在 IndexedDB 里，别在这重复占空间
        const cacheable = resp && resp.ok && resp.status === 200 && /\/(\.thumb\/|images\/.*\.thumb)/.test(url.pathname) === true
          ? true
          : (resp && resp.ok && resp.status === 200 && !url.pathname.startsWith('/JLTime/images/'));
        if(cacheable){
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        }
        return resp;
      }).catch(() => fetch(e.request));
    })
  );
});