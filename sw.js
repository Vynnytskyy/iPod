const cacheName = 'orbit-shell-v37'
const files = ['jsmediatags.min.js','idle.png','./player.js','./library.js','./','index.html','style.css','manifest.json','wheel-180.png','wheel-192.png?v=2','wheel-512.png?v=2','src/app.js','src/adapters/playerAdapter.js','src/adapters/localAdapter.js']
self.oninstall = event => event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(files)))
self.onactivate = event => event.waitUntil(caches.keys().then(keys =>
  Promise.all(keys.filter(key => key.startsWith('orbit-shell-') && key !== cacheName).map(key => caches.delete(key)))))
self.onfetch = event => {
  if (event.request.method !== 'GET') return
  const url=new URL(event.request.url)
  if(url.pathname.endsWith('/catalog-version.txt') || event.request.mode==='navigate' || url.pathname.endsWith('/index.html')){
    event.respondWith(fetch(event.request,{cache:'no-store'}).catch(()=>caches.match('./')))
    return
  }
  if(url.pathname.endsWith('/library.js')){
    event.respondWith(fetch(event.request,{cache:'no-store'}).then(async response=>{
      if(response.ok) await (await caches.open(cacheName)).put(event.request,response.clone())
      return response
    }).catch(()=>caches.match(event.request,{ignoreSearch:true})))
    return
  }
  event.respondWith(caches.open(cacheName).then(async cache =>
    await cache.match(event.request) || fetch(event.request).catch(() =>
      event.request.mode === 'navigate' ? cache.match('./') : Response.error())))
}

