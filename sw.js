const cacheName = 'orbit-shell-v29'
const files = ['jsmediatags.min.js','idle.png','./player.js','./library.js','./','index.html','style.css','manifest.json','wheel-180.png','wheel-192.png','wheel-512.png','src/app.js','src/adapters/playerAdapter.js','src/adapters/localAdapter.js']
self.oninstall = event => event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(files)))
self.onactivate = event => event.waitUntil(caches.keys().then(keys =>
  Promise.all(keys.filter(key => key.startsWith('orbit-shell-') && key !== cacheName).map(key => caches.delete(key)))))
self.onfetch = event => {
  if (event.request.method !== 'GET') return
  if(event.request.url.includes('/library.js')){
    event.respondWith(fetch(event.request,{cache:'no-cache'}).then(async response=>{
      if(response.ok) await (await caches.open(cacheName)).put(event.request,response.clone())
      return response
    }).catch(()=>caches.match(event.request)))
    return
  }
  event.respondWith(caches.open(cacheName).then(async cache =>
    await cache.match(event.request) || fetch(event.request).catch(() =>
      event.request.mode === 'navigate' ? cache.match('./') : Response.error())))
}

