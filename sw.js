const cacheName = 'orbit-shell-v41'
const files = ['jsmediatags.min.js','idle.png','./player.js','./','index.html','style.css','manifest.json','wheel-180.png','wheel-192.png?v=2','wheel-512.png?v=2','src/app.js','src/adapters/playerAdapter.js','src/adapters/localAdapter.js']

const musicCache='ipod-music-v1'
const musicRoot=new URL('./music/',self.registration.scope).href

self.oninstall=event=>event.waitUntil((async()=>{
  const cache=await caches.open(cacheName)
  await cache.addAll(files.map(file=>new Request(file,{cache:'reload'})))
  await self.skipWaiting()
})())
self.onactivate=event=>event.waitUntil((async()=>{
  const keys=await caches.keys()
  await Promise.all(keys.filter(key=>key.startsWith('orbit-shell-') && key!==cacheName).map(key=>caches.delete(key)))
  await self.clients.claim()
})())

// Safari requests small byte ranges even when starting at the beginning.
async function musicResponse(request){
  const cache=await caches.open(musicCache)
  const saved=await cache.match(request.url)
  if(!saved) return fetch(request)
  const range=request.headers.get('range')
  if(!range) return saved
  const blob=await saved.blob()
  const size=blob.size
  const match=/^bytes=(\d*)-(\d*)$/i.exec(range.trim())
  const invalid=()=>new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}})
  if(!match || (!match[1] && !match[2])) return invalid()
  const start=match[1] ? Number(match[1]) : Math.max(0,size-Number(match[2]))
  const end=match[1] && match[2] ? Math.min(size-1,Number(match[2])) : size-1
  if(start>end || start>=size) return invalid()
  return new Response(blob.slice(start,end+1),{status:206,headers:{
    'Content-Type':blob.type || 'audio/mpeg',
    'Accept-Ranges':'bytes',
    'Content-Length':String(end-start+1),
    'Content-Range':'bytes '+start+'-'+end+'/'+size
  }})
}

const artworkRoot=new URL('./artwork/',self.registration.scope).href
const artworkCache='ipod-artwork-v1'

async function coverResponse(request){
  const cache=await caches.open(artworkCache)
  const saved=await cache.match(request)
  if(saved) return saved
  try{
    const response=await fetch(request)
    if(response.ok && response.headers.get('Content-Type')?.startsWith('image/')){
      try{await cache.put(request,response.clone())}catch{}
      return response
    }
  }catch{}
  return await caches.match(new URL('idle.png',self.registration.scope)) || Response.error()
}

async function openPlayer(request){
  const cache=await caches.open(cacheName)
  const key=new URL('./',self.registration.scope).href
  const saved=await cache.match(key)
  const controller=new AbortController()
  const timer=saved && setTimeout(()=>controller.abort(),1800)
  try{
    const response=await fetch(request,{cache:'no-store',signal:controller.signal})
    if(!response.ok) return saved || response
    // Read the body under the same timeout as the headers.
    const html=await response.text()
    if(!html.includes('</html>')) return saved || Response.error()
    const page=new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8'}})
    try{await cache.put(key,page.clone())}catch{}
    return page
  }catch{
    return saved || Response.error()
  }finally{clearTimeout(timer)}
}

self.onfetch=event=>{
  const request=event.request
  if(request.method!=='GET') return
  const url=new URL(request.url)
  if(url.href.startsWith(artworkRoot)){
    event.respondWith(coverResponse(request))
    return
  }
  if(request.mode==='navigate' || url.pathname.endsWith('/index.html')){
    event.respondWith(openPlayer(request))
    return
  }
  if(url.href.startsWith(musicRoot)){
    event.respondWith(musicResponse(request))
    return
  }
  if(url.pathname.endsWith('/catalog-version.txt')) return
  const catalog=url.pathname.endsWith('/library.js') || url.pathname==='/api/library'
  if(catalog){
    const key=url.origin+url.pathname
    event.respondWith((async()=>{
      const cache=await caches.open(cacheName)
      try{
        const response=await fetch(request,{cache:'no-store'})
        if(response.ok){
          try{await cache.put(key,response.clone())}catch{}
          return response
        }
        return await cache.match(key) || response
      }catch{
        return await cache.match(key) || Response.error()
      }
    })())
    return
  }
  event.respondWith(caches.open(cacheName).then(async cache=>await cache.match(request) || fetch(request)))
}
