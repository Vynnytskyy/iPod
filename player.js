(async()=>{
// getPlaylists -> [{id,title}], getTracks -> [{id,title,artist,cover,duration}]
// seek uses absolute seconds. Events: {type,track,time,duration,playing}
// Optional capabilities: importFiles(), toggleFavorite(track), mediaSession.
function playerAdapter(source) {
  const methods = ['init','getPlaylists','getTracks','loadTrack','play','pause',
    'togglePlay','next','prev','seek','setVolume','onStateChange']
  for (const method of methods) {
    if (typeof source[method] !== 'function') throw new TypeError(method)
  }
  return source
}



class LocalAdapter {
  name = 'Local Files'
  audio = new Audio()
  listeners = new Set()
  mixes = []
  favorites = new Set(['0'])
  tracks = ['Horizon','Aurora','After Rain'].map((title,i)=>({
    id:String(i), title, artist:'Silent demo', duration:185+i*17, cover:'idle.png'
  }))
  queue = this.tracks
  urls = new Map()
  time = 0
  get mediaSession(){ return this.urls.size > 0 }
  async init(){
    if (window.orbitTracks || location.protocol !== 'file:') {
      const response = window.orbitTracks ? null : await fetch('/api/library', {cache:'no-store'})
      if (response && !response.ok) throw new Error('Library unavailable')
      const tracks = window.orbitTracks ? window.orbitTracks : await response.json()
      this.favorites.clear()
      for (const track of tracks) { if (track.cover === "512.png") track.cover = "idle.png" }
      this.tracks = tracks
      for(const track of tracks){
        const url=new URL('.'+track.url,location.href)
        if(track.version && location.protocol!=='file:') url.searchParams.set('v',track.version)
        this.urls.set(track.id,url.href)
      }
      if(window.caches && location.protocol!=='file:'){
        try{await this.refreshOffline()}catch{ /* Streaming still works without storage. */ }
      }
      if (!tracks.length) {
        this.tracks = [{id:'empty',title:'No music',artist:'Select Add Files',duration:0,cover:'idle.png'}]
      }
    }
    try{this.mixes=JSON.parse(localStorage.getItem('ipod.mixes')||'[]')}catch{}
    try{this.favorites=new Set(JSON.parse(localStorage.getItem('ipod.favorites')||'[]'))}catch{}
    this.tracks=this.tracks.filter(t=>t.id!=='empty')
    try {
      const saved=await this.storage('readonly',store=>store.getAll())
      for(const record of saved){
        if(record.hidden){
          this.tracks=this.tracks.filter(t=>t.id!==record.id)
          this.urls.delete(record.id)
        }else this.attach(record)
      }
    } catch(error){ console.warn(error) }
    this.organize()
    this.queue=this.tracks
    const audio = this.audio
    for(const type of ['playing','pause','timeupdate','loadedmetadata','ended','error']){
      audio.addEventListener(type,()=>{
        if(!this.mediaSession || audio.currentSrc !== this.urls.get(this.track?.id)) return
        this.time = audio.currentTime
        if(Number.isFinite(audio.duration)) this.track.duration = audio.duration
        this.playing = !audio.paused
        if(type === 'ended') this.finish()
        else this.emit(({pause:'paused',loadedmetadata:'timeupdate'})[type] || type)
      })
    }
    this.loadTrack(this.tracks[0] || {id:'empty',title:'No music',artist:'Select Add Files',duration:0,cover:'idle.png'})
  }
  onStateChange(callback){
    this.listeners.add(callback)
    return ()=>this.listeners.delete(callback)
  }
  emit(type){
    for(const callback of this.listeners)
      callback({type,track:this.track,time:this.time,duration:this.track.duration,playing:this.playing})
  }

  clean(value){
    return (value || '').replace(/\[[^\]]*\]/g,'').trim()
  }
  key(value){
    return this.clean(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'') || value
  }
  organize(){
    const artists=new Map()
    const releases=new Map()
    for(const track of this.tracks){
      const parts=track.id.startsWith('import:') ? [] : track.id.split('/')
      const filename=(parts.pop()||track.title||'').replace(/\.(mp3|flac)$/i,'').split(/\s+[-–—]\s+/)
      const folders=track.folder && track.folder!=='.' ? track.folder.split('/') : parts
      const artist=this.clean(folders[0]) || this.clean(track.artist) || (filename.length>1 && filename[0]) || parts[0] || 'Unknown Artist'
      const key=this.key(artist)
      const label=artist.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/\b[a-z]/g,c=>c.toUpperCase())
      if(!artists.has(key) || label.includes(' ')) artists.set(key,label)
      track.artistKey=key
      // Folder structure defines albums for disk tracks. Phone imports only have tags.
      if(track.id.startsWith('import:')){
        track.release ??= track.album || ''
        track.album=this.clean(track.release).replace(/^(?:https?:\/\/)?(?:www\.)?[\w-]+\.(fm|me|kz|ru|com|net)\/?$/i,'')
        if(/\s[-–—]\s*single$/i.test(track.album)) track.album=''
      }else{
        track.album=folders.length>1 ? folders[1] : ''
      }
      track.title=this.clean(track.title) || filename.at(-1)
      if(track.album){
        const release=JSON.stringify([key,track.album.normalize('NFKC').toLowerCase().replace(/\s+/g,' ')])
        if(!releases.has(release)) releases.set(release,[])
        releases.get(release).push(track)
      }
    }
    // Preserve explicit disk folders. Re-evaluate loose phone files on every import.
    for(const group of releases.values()){
      const disk=group.find(t=>!t.id.startsWith('import:'))
      const album=disk?.album || (group.length>1 || group[0].total>1 ? group[0].album : '')
      for(const track of group) track.album=album
    }
    for(const track of this.tracks) track.artist=artists.get(track.artistKey)
    const compare=(a,b)=>a.localeCompare(b,'en',{numeric:true,sensitivity:'base'})
    this.tracks.sort((a,b)=>compare(a.artist,b.artist)||compare(a.title,b.title))
  }
  getPlaylists(){
    const artists=new Map()
    for(const track of this.tracks){
      if(track.id==='empty') continue
      if(!artists.has(track.artistKey)) artists.set(track.artistKey,{
        id:'artist:'+track.artistKey,title:track.artist,albums:[]
      })
      const albums=artists.get(track.artistKey).albums
      if(track.album && !albums.some(a=>a.title===track.album)){
        albums.push({id:JSON.stringify([track.artistKey,track.album]),title:track.album})
      }
    }
    for(const artist of artists.values()) artist.albums.sort((a,b)=>a.title.localeCompare(b.title))
    return [...artists.values(),{id:'fav',title:'Favorites'},{id:'all',title:'All Songs'},...this.mixes]
  }
  saveMixes(){
    localStorage.setItem('ipod.mixes',JSON.stringify(this.mixes))
    this.emit('library')
  }
  addToMix(title,track){
    let mix=this.mixes.find(m=>m.title.toLowerCase()===title.toLowerCase())
    if(!mix){
      mix={id:'mix:'+crypto.randomUUID(),title,ids:[]}
      this.mixes.push(mix)
    }
    if(!mix.ids.includes(track.id)) mix.ids.push(track.id)
    this.saveMixes()
  }
  removeFromMix(mix,track){
    mix.ids=mix.ids.filter(id=>id!==track.id)
    this.mixes=this.mixes.filter(m=>m.ids.length)
    this.saveMixes()
  }
  getTracks(id){
    if(id==='downloads') return this.tracks.filter(track=>this.isSaved(track))
    if(id.startsWith('mix:')){
      const songs=new Map(this.tracks.map(t=>[t.id,t]))
      return this.mixes.find(m=>m.id===id)?.ids.map(key=>songs.get(key)).filter(Boolean)||[]
    }
    if(id.startsWith('artist:')) return this.tracks.filter(t=>t.artistKey===id.slice(7))
    if(id.startsWith('[')) return this.tracks.filter(t=>JSON.stringify([t.artistKey,t.album])===id)
      .sort((a,b)=>(a.disc||1)-(b.disc||1)||(a.number||0)-(b.number||0))
    return this.tracks.filter(t=>t.id!=='empty' && (id!=='fav'||this.favorites.has(t.id)))
  }
  savedUrls = new Set()
  async refreshOffline(){
    const cache=await caches.open('ipod-music-v1')
    this.savedUrls=new Set((await cache.keys()).map(request=>request.url))
    return cache
  }
  isSaved(track){
    const url=this.urls.get(track.id)
    return url?.startsWith('blob:') || this.savedUrls.has(url)
  }
  async saveOffline(track,signal){
    const url=this.urls.get(track.id)
    if(!url || this.isSaved(track)) return
    const cache=await caches.open('ipod-music-v1')
    const response=await fetch(url,{signal,cache:'no-store'})
    if(response.status!==200 || response.headers.get('Content-Type')?.includes('text/html')){
      throw Error('Download failed')
    }
    const blob=await response.blob()
    if(!blob.size || (track.size && blob.size!==track.size)) throw Error('Incomplete download')
    if(signal.aborted || this.urls.get(track.id)!==url) return
    await cache.put(url,new Response(blob,{headers:{'Content-Type':blob.type||'audio/mpeg','Content-Length':String(blob.size)}}))
    this.savedUrls.add(url)
    if(track.cover?.startsWith('artwork/')){
      try{await fetch(track.cover,{signal})}catch{ /* Audio is already saved. */ }
    }
    // Retire earlier versions only after the replacement has been saved.
    for(const old of this.savedUrls){
      if(old!==url && new URL(old).pathname===new URL(url).pathname){
        await cache.delete(old)
        this.savedUrls.delete(old)
      }
    }
  }
  async clearOffline(){
    await caches.delete('ipod-music-v1')
    this.savedUrls.clear()
  }
  async storage(mode,action){
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('ipod-library',1)
      request.onupgradeneeded=()=>request.result.createObjectStore('songs',{keyPath:'id'})
      request.onsuccess=()=>resolve(request.result)
      request.onerror=()=>reject(request.error)
    })
    try {
      return await new Promise((resolve,reject)=>{
        const tx=db.transaction('songs',mode)
        const request=action(tx.objectStore('songs'))
        tx.oncomplete=()=>resolve(request.result)
        tx.onabort=()=>reject(tx.error)
      })
    } finally { db.close() }
  }
  attach(record){
    const {file,...track}=record
    if(file) this.urls.set(track.id,URL.createObjectURL(file))
    this.tracks.push(track)
  }
  async removeTrack(track){
    const current=this.track.id===track.id
    await this.storage('readwrite',store=>track.id.startsWith('import:')
      ? store.delete(track.id) : store.put({id:track.id,hidden:true}))
    this.tracks=this.tracks.filter(t=>t.id!==track.id)
    this.queue=this.queue.filter(t=>t.id!==track.id)
    if(!this.queue.length) this.queue=this.tracks
    if(this.favorites.has(track.id)) this.toggleFavorite(track)
    for(const mix of this.mixes) mix.ids=mix.ids.filter(id=>id!==track.id)
    this.mixes=this.mixes.filter(m=>m.ids.length)
    try{localStorage.setItem('ipod.mixes',JSON.stringify(this.mixes))}catch{}
    if(current){
      this.pause()
      this.audio.removeAttribute('src')
      this.audio.load()
    }
    const url=this.urls.get(track.id)
    if(this.savedUrls.delete(url)){
      try{await (await caches.open('ipod-music-v1')).delete(url)}catch{}
    }
    if(url?.startsWith('blob:')) URL.revokeObjectURL(url)
    this.urls.delete(track.id)
    if(current) this.loadTrack(this.queue[0] || {id:'empty',title:'No music',artist:'Select Add Files',cover:'idle.png',duration:0},this.queue)
    this.organize()
    this.emit('library')
  }
  toggleFavorite(track){
    if(this.favorites.has(track.id)) this.favorites.delete(track.id)
    else this.favorites.add(track.id)
    try{localStorage.setItem('ipod.favorites',JSON.stringify([...this.favorites]))}catch{}
  }
  importFiles(){
    const input = document.createElement('input')
    input.type='file'
    input.multiple=true
    input.accept='.mp3,.flac,.m4a,audio/mpeg,audio/flac,audio/mp4'
    input.onchange=async()=>{
      try {
        if(!window.jsmediatags){
          await new Promise((resolve,reject)=>{
            const script=document.createElement('script')
            script.src='./jsmediatags.min.js'
            script.onload=resolve
            script.onerror=()=>reject(Error('Tag reader unavailable'))
            document.head.append(script)
          })
        }
        for(const file of input.files){
          const tags=await new Promise(resolve=>window.jsmediatags.read(file,{
            onSuccess:result=>resolve(result.tags),onError:()=>resolve({})
          }))
          const parts=file.name.replace(/\.[^.]+$/,'').split(/\s+[-–—]\s+/)
          const title=parts.pop()
          const id='import:'+file.name+':'+file.size+':'+file.lastModified
          if(this.urls.has(id)) continue
          let cover='idle.png'
          if(tags.picture){
            const picture=new Blob([new Uint8Array(tags.picture.data)],{type:tags.picture.format})
            cover=await new Promise(resolve=>{
              const reader=new FileReader()
              reader.onload=()=>resolve(reader.result)
              reader.onerror=()=>resolve('idle.png')
              reader.readAsDataURL(picture)
            })
          }
          const [number,total]=String(tags.track||'').split('/').map(Number)
          const albumArtist=tags.albumartist||tags.TPE2?.data||tags.aART?.data
          const record={id,file,title:tags.title||title,artist:(tags.album && typeof albumArtist==='string' && albumArtist)||tags.artist||parts.join(' - ')||'Unknown Artist',
            added:Date.now(),album:tags.album,number,total,disc:parseInt(tags.disk||tags.TPOS?.data)||1,duration:0,cover}
          await this.storage('readwrite',store=>store.put(record))
          this.attach(record)
        }
      } catch(error){console.error(error);alert('Could not save this file. Check available storage.')}
      this.organize()
      if(this.track.id==='empty' && this.tracks.length) this.loadTrack(this.tracks[0])
      this.emit('library')
    }
    input.click()
  }
  loadTrack(track,queue=this.tracks){
    this.pause()
    this.track=track
    this.queue=queue
    this.time=0
    if(this.urls.has(track.id)) this.audio.src=this.urls.get(track.id)
    this.emit('trackChanged')
  }
  async play(){
    if(!this.tracks.length) return
    if(this.mediaSession){
      try{await this.audio.play()}
      catch(error){if(error.name!=='AbortError') this.emit('error')}
      return
    }
    if(this.playing) return
    this.playing=true
    this.emit('playing')
    this.timer=setInterval(()=>{
      this.time++
      this.emit('timeupdate')
      if(this.time>=this.track.duration) this.finish()
    },1000)
  }
  pause(){
    clearInterval(this.timer)
    this.audio.pause()
    this.playing=false
    if(this.track) this.emit('paused')
  }
  finish(){
    this.pause()
    this.emit('ended')
    this.next()
  }
  togglePlay(){return this.playing ? this.pause() : this.play()}
  move(step){
    if(!this.queue.length) return
    const index=this.queue.findIndex(t=>t.id===this.track.id)
    for(let offset=1;offset<=this.queue.length;offset++){
      const track=this.queue[(index+step*offset+this.queue.length)%this.queue.length]
      if(!navigator.onLine && !this.isSaved(track)) continue
      this.loadTrack(track,this.queue)
      return this.play()
    }
    this.emit('error')
  }
  next(){return this.move(1)}
  prev(){return this.move(-1)}
  seek(seconds){
    this.time=Math.max(0,Math.min(seconds,this.track.duration))
    if(this.mediaSession) this.audio.currentTime=this.time
    this.emit('timeupdate')
  }
  setVolume(value){this.audio.volume=Math.max(0,Math.min(1,value))}
}


const player=playerAdapter(new LocalAdapter())
const $=selector=>document.querySelector(selector)
const view=$('#view')
view.addEventListener('error',event=>{
  const img=event.target
  if(img instanceof HTMLImageElement && img.getAttribute('src')!=='idle.png') img.src='idle.png'
},true)
const wheel=$('nav')
const media=navigator.mediaSession
let state, playlists, favorites, rows, gesture, timeout
let page='home', index=0, volume=1, seekMode=false
try { volume=Number(localStorage.getItem("orbit.volume") ?? 1) } catch {}
const stack=[]
const clock=s=>Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0')
function message(text){
  const box=$('output')
  box.hidden=false
  box.textContent=text
  if(text.startsWith('Volume ')){
    const meter=document.createElement('div')
    meter.className='volume-meter'
    meter.style.setProperty('--level',Math.round(volume*100)+'%')
    box.append(meter)
  }
  clearTimeout(timeout)
  timeout=setTimeout(()=>box.hidden=true,2200)
}
function progress(){
  if(page!=='now' || !$('#bar')) return
  const {time,duration}=state
  $('#bar').max=duration||1
  $('#bar').value=time
  $('#bar').style.setProperty('--played',100*time/(duration||1)+'%')
  $('#elapsed').textContent=clock(time)
  $('#left').textContent='−'+clock(Math.max(0,duration-time))
}
let query='', results, flipBack=false
const splitPage=()=>page==='home'||page==='Music'
function render(){
  results=null
  view.getAnimations().forEach(animation=>animation.cancel())
  $('section').classList.toggle('divided',splitPage())
  view.classList.toggle('search',page==='Search')
  view.inert=true
  view.classList.remove('split','opened')
  view.replaceChildren()
  view.scrollTop=0
  view.classList.toggle('playing-page',page==='now')
  view.classList.toggle('flow',page==='Cover Flow')
  const parent=stack.at(-1)
  const flipped=parent?.page==='Cover Flow' && page!=='now' && parent.rows[parent.index][4]
  if(page==='Cover Flow'){
    $('#heading').textContent=page
    drawFlow(rows,index)
    if(flipBack){albumPanel(flipBack,true);flipBack=false}
    return
  }
  $('#heading').textContent=page==='home'?'iPod':page.title||page
  if(page==='now'){
    $('#heading').textContent='Now Playing'
    view.innerHTML='<article><img alt=""><aside><strong></strong><span></span><small></small><button id="star"></button></aside></article><footer><span id="elapsed"></span><input id="bar" type="range" aria-label="Position"><span id="left"></span></footer>'
    const track=state.track
    $('article img').src=track.cover||'idle.png'
    $('strong').textContent=track.title
    $('aside span').textContent=track.artist
    $('aside small').textContent=track.album||''
    const star=$('#star')
    star.hidden=streaming||!player.toggleFavorite
    star.textContent=favorites.some(t=>t.id===track.id)?'★':'☆'
    star.ariaLabel='Toggle favorite'
    star.onclick=async()=>{
      await player.toggleFavorite(track)
      favorites=await player.getTracks('fav')
      if(page==='now') render()
    }
    $('#bar').oninput=e=>player.seek(+e.target.value)
    progress()
    return
  }
  if(flipped){
    view.classList.add('flow')
    $('#heading').textContent='Cover Flow'
    drawFlow(parent.rows,parent.index)
    albumPanel({rows,index})
    return
  }
  if(page==='Offline') rows=offlineRows()
  if(page==='About') return drawAbout()
  if(page==='Search') return searchView()
  if(splitPage()) updateArt()
  view.classList.toggle('split',splitPage())
  index=Math.max(0,Math.min(index,rows.length-1))
  if(page===downloads && !rows.length){
    rows=[['Download Music',offlineMenu]]
  }
  if(!rows.length) view.textContent=page.title==='Favorites'?'Hold the center button on a song for options.':'No songs. Select Add Files.'
  drawRows(view)
}
function drawRows(container){
  rows.forEach(([label,action],i)=>{
    const button=document.createElement('button')
    const title=document.createElement('b')
    if(rows[i][4]) button.classList.add('album')
    title.textContent=label
    const song=rows[i][3]
    if(song){
      const thumb=document.createElement('img')
      thumb.loading='lazy'
      thumb.alt=''
      thumb.src=song.cover||'idle.png'
      const artist=document.createElement('small')
      artist.textContent=song.artist
      title.append(artist)
      button.classList.add('song')
      button.append(thumb)
    }
    button.append(title)
    button.onclick=()=>{index=i;action()}
    container.append(button)
  })
  highlight()
}
function highlight(){
  if(page==='Cover Flow') return positionFlow()
  const container=results||view
  Array.from(container.children).forEach((button,i)=>button.classList.toggle('active',index===i))
  const active=container.children[index]
  if(active){
    const y=active.getBoundingClientRect().top-container.getBoundingClientRect().top
    if(y<0) container.scrollTop+=y
    else if(y+active.offsetHeight>container.clientHeight) container.scrollTop+=y+active.offsetHeight-container.clientHeight
  }
}
function openPage(name,items=[]){
  stack.push({page,index,rows})
  const sleeve=name==='now' ? view.querySelector('.sleeve') : null
  if(name==='now') seekMode=false
  const flip=page==='Cover Flow'
  page=name
  rows=items
  index=name==='Volume'?10-Math.round(volume*10):0
  render()
  if(!flip && name!=='now' && name!=='Search') view.animate([{transform:'translateX(85%)'},{transform:'none'}],{duration:230,easing:'ease-out'})
  if(name==='now') animateSong(1,sleeve)
}
function animateSong(direction, sleeve){
  if(matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const art=view.querySelector('article img')
  const delay=sleeve ? 145 : 0
  if(sleeve){
    sleeve.getAnimations().forEach(animation=>animation.cancel())
    view.append(sleeve)
    const exit=sleeve.animate([
      {transform:'perspective(600px) rotateY(0deg)'},
      {transform:'perspective(600px) translateX(-27%) rotateY(-90deg) scale(.76)'}
    ],{duration:delay,easing:'ease-in',fill:'forwards'})
    exit.onfinish=()=>sleeve.remove()
  }

  const easing='cubic-bezier(.18,.74,.22,1)'
  const angle=direction*88
  art.animate([
    {transform:'perspective(95cqw) translateX(14%) rotateY('+angle+'deg)',opacity:0},
    {opacity:1,offset:.12},
    {transform:'perspective(95cqw) translateX(0%) rotateY(18deg)',opacity:1}
  ],{delay,duration:390,easing,fill:'backwards'})

  animateDetails(delay)
}
// Keep the same cover in place while the new artwork decodes.
function switchSong(){
  const direction=slideDirection
  slideDirection=1
  const current=view.querySelector('article img')
  render()
  if(!current || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const next=view.querySelector('article img')
  current.getAnimations().forEach(animation=>animation.cancel())
  next.replaceWith(current)
  animateDetails(0)

  // A quick second skip continues from the visible angle.
  const turn=Symbol()
  current.turn=turn
  async function spin(){
    try{
      await next.decode()
    }catch{
      next.src='idle.png'
    }
    if(!current.isConnected || current.turn!==turn) return
    const startAngle=current.visibleAngle ?? 18
    const endAngle=18-direction*180
    let visible=current
    let start
    function frame(now){
      if(!visible.isConnected || visible.turn!==turn) return
      start ??= now
      const t=Math.min(1,(now-start)/525)
      // Ease over the first and last fifth, keeping the middle speed steady.
      const ramp=Math.min(t,1-t)
      const distance=ramp<0.2 ? ramp*ramp/0.4 : ramp-0.1
      const progress=t<0.5 ? distance/0.8 : 1-distance/0.8
      const angle=startAngle+(endAngle-startAngle)*progress
      const edge=direction===1 ? -90 : 90
      const swapping=visible===current && (angle-edge)*direction<=0
      if(swapping){
        next.turn=turn
        current.replaceWith(next)
        visible=next
      }
      // Show the artwork upright on both faces of the sleeve.
      const face=angle-180*Math.round(angle/180)
      visible.visibleAngle=face
      visible.style.transform='perspective(95cqw) rotateY('+face+'deg)'
      if(t<1) requestAnimationFrame(frame)
      else {
        visible.style.removeProperty('transform')
        delete visible.visibleAngle
        delete visible.turn
      }
    }
    requestAnimationFrame(frame)
  }
  spin()
}

function animateDetails(delay){
  const easing='cubic-bezier(.18,.74,.22,1)'
  let rowDelay=delay+200
  for(const row of view.querySelectorAll('aside > *')){
    if(row.hidden || !row.textContent) continue
    row.animate([
      {transform:'translateX(9cqw)',opacity:0},
      {transform:'translateX(0)',opacity:1}
    ],{delay:rowDelay,duration:300,easing,fill:'backwards'})
    rowDelay+=48
  }
  view.querySelector('footer').animate([
    {transform:'translateY(5px)',opacity:0},
    {transform:'translateY(0)',opacity:1}
  ],{delay:delay+265,duration:255,easing,fill:'backwards'})
}
function back(){
  if(page==='Search') $('#query').blur()
  if(!stack.length) return
  if(results?.classList.contains('cuts')) flipBack={rows,index}
  const previous=stack.pop()
  page=previous.page
  rows=previous.rows
  index=previous.index
  if(page==='Offline') offlineStatus=''
  if(previous.playlist) list(previous.playlist,true)
  else render()
  if(page==='Offline') refreshOfflineMenu()
  if(page!=='Cover Flow' && !results) view.animate([{transform:'translateX(-70%)'},{transform:'none'}],{duration:210,easing:'ease-out'})
}
async function playPlaylist(playlist){
  const tracks=await player.getTracks(playlist.id)
  if(!tracks.length) return message('No tracks')
  return songRow(tracks[0],tracks)[1]()
}
function songRow(track,queue,playlist){
  const play=async()=>{
    leaveSpotify()
    await player.loadTrack(track,queue)
    openPage('now')
    if(playlist) stack.at(-1).playlist=playlist
    await player.play()
  }
  return [track.title,play,play,track]
}
function folder(p){
  return [p.title,()=>list(p),()=>playPlaylist(p),null,true]
}
async function list(playlist,restore=false){
  const tracks=await player.getTracks(playlist.id)
  const albums=(playlist.albums||[]).map(folder)
  const singles=playlist.albums ? tracks.filter(track=>!track.album) : tracks
  const items=[...albums,...singles.map(track=>songRow(track,tracks,playlist))]
  if(restore){rows=items;render()}
  else openPage(playlist,items)
}


let savedReleases
async function spotifyCards(){
  const session=JSON.parse(sessionStorage.getItem(spotifyKey)||'null')
  if(!session || Date.now()>=session.expires) return []
  const releases=new Map()
  let offset=0
  while(true){
    const response=await fetch('https://api.spotify.com/v1/me/tracks?limit=50&offset='+offset,{
      headers:{Authorization:'Bearer '+session.access}
    })
    if(!response.ok) throw Error('Spotify · '+response.status)
    const result=await response.json()
    for(const item of result.items){
      const song=item.track
      if(!song?.uri || song.is_local || song.is_playable===false) continue
      const album=song.album
      const single=!album?.id || album.album_type==='single' || album.total_tracks===1
      const key=single?song.uri:album.id
      if(!releases.has(key)) releases.set(key,{single,album,songs:[]})
      releases.get(key).songs.push(song)
    }
    if(!result.next || !result.items.length) break
    offset+=result.items.length
  }
  const cards=[]
  for(const {single,album,songs} of releases.values()){
    songs.sort((a,b)=>a.disc_number-b.disc_number||a.track_number-b.track_number)
    const queue=songs.map(song=>song.uri)
    const art=album?.images?.[1]?.url||album?.images?.[0]?.url||'idle.png'
    const title=single?songs[0].name:album.name
    const artist=(single?songs[0].artists:album.artists).map(a=>a.name).join(', ')
    const play=()=>startSpotify(queue[0],queue)
    const browse=()=>openPage({title},songs.map(song=>{
      const launch=()=>startSpotify(song.uri,queue)
      return [song.name,launch,launch,{id:song.uri,artist:song.artists.map(a=>a.name).join(', '),cover:art}]
    }))
    cards.push([title,single?play:browse,play,null,!single,{art,artist:artist+' · Spotify'}])
  }
  return cards
}

async function showFlow(){
  const albums=playlists.flatMap(p=>(p.albums||[]).map(album=>({...album,artist:p.title})))
  const singles=player.getTracks('all').filter(track=>!track.album)

  const cards=albums.map(album=>{
    const tracks=player.getTracks(album.id)
    const art=tracks.find(t=>t.cover && t.cover!=='idle.png')?.cover||'idle.png'
    return [album.title,()=>list(album),()=>playPlaylist(album),null,true,{art,artist:album.artist}]
  })
  for(const song of singles){
    const play=async()=>{
      leaveSpotify()
      await player.loadTrack(song,singles)
      openPage('now')
      await player.play()
    }
    cards.push([song.title,play,play,song,false,{art:song.cover||'idle.png',artist:song.artist}])
  }
  const origin=rows
  if(sessionStorage.getItem(spotifyKey)){
    try{
      if(!savedReleases){
        message('Loading Spotify…')
        savedReleases=spotifyCards().catch(error=>{savedReleases=null;throw error})
      }
      cards.push(...await savedReleases)
    }catch(error){message(error.message)}
  }
  if(rows!==origin) return
  if(!cards.length) return message('No music')
  cards.sort((a,b)=>Number(b[4])-Number(a[4]))
  openPage('Cover Flow',cards)
}
function drawFlow(cards,position){
  const rail=document.createElement('div')
  rail.className='rail'
  view.append(rail,document.createElement('label'))
  positionFlow(cards,position)
}
function positionFlow(cards=rows,position=index){
  const rail=view.firstElementChild
  // Keep only the visible strip decoded, even for large Spotify libraries.
  const existing=new Map(Array.from(rail.children,img=>[+img.dataset.index,img]))
  for(let i=Math.max(0,position-5);i<=Math.min(cards.length-1,position+5);i++){
    const card=existing.get(i)||new Image()
    existing.delete(i)
    if(!card.parentNode){
      card.dataset.index=i
      card.src=cards[i][5].art
      rail.append(card)
    }
    const delta=i-position
    const side=Math.sign(delta)
    card.classList.toggle('front',!side)
    card.style.zIndex=10-Math.abs(delta)
    card.style.transform='translateX('+(side*52+delta*16)+'%) rotateY('+(-side*58)+'deg) scale('+(delta ? .86 : 1)+')'
  }
  for(const card of existing.values()) card.remove()
  view.querySelector('label').textContent=cards[position][0]+'\n'+cards[position][5].artist
}
function albumPanel(selection,reverse=false){
  const panel=document.createElement('div')
  panel.className='sleeve'
  const header=document.createElement('div')
  const artist=document.createElement('small')
  const album=reverse?rows[index]:stack.at(-1).rows[stack.at(-1).index]
  artist.textContent=album[5].artist
  header.append(album[0],artist)
  const cuts=document.createElement('div')
  cuts.className='cuts'
  for(const [title] of selection.rows){
    const button=document.createElement('button')
    const b=document.createElement('b')
    b.textContent=title
    button.append(b)
    cuts.append(button)
  }
  panel.append(header,cuts)
  view.append(panel)
  results=cuts
  if(reverse){
    cuts.children[selection.index]?.classList.add('active')
    cuts.scrollTop=Math.max(0,selection.index-5)*cuts.clientHeight/6
    results=null
  }else highlight()
  if(matchMedia('(prefers-reduced-motion: reduce)').matches){
    if(reverse) panel.remove()
    else view.classList.add('opened')
    return
  }
  const options={duration:370,easing:'cubic-bezier(.35,.05,.25,1)',direction:reverse?'reverse':'normal',fill:'both'}
  const frontTurn=view.querySelector('.front').animate([
    {transform:'rotateY(0deg)'},{transform:'rotateY(-90deg)',offset:.5,opacity:1},
    {transform:'rotateY(-90deg)',opacity:0}
  ],options)
  const fade=view.querySelector('label').animate([{opacity:1},{opacity:0}],options)
  const turn=panel.animate([
    {transform:'perspective(600px) rotateY(90deg) scale(.6)',opacity:0},
    {transform:'perspective(600px) rotateY(90deg) scale(.68)',opacity:1,offset:.5},
    {transform:'perspective(600px) rotateY(0) scale(1)',opacity:1}
  ],options)
  if(reverse) turn.onfinish=()=>{
    if(!panel.isConnected) return
    panel.remove()
    frontTurn.cancel()
    fade.cancel()
  }
}
function toggleShade(){
  const enabled=document.documentElement.classList.toggle('shade')
  try{localStorage.setItem('ipod.shade',String(enabled))}catch{}
  setColor(document.body.dataset.color||'Silver')
  rows[index][0]='Top Shade · '+(enabled?'On':'Off')
  render()
}
try{document.documentElement.classList.toggle('shade',localStorage.getItem('ipod.shade')==='true')}catch{}

function setColor(color){
  document.body.dataset.color=color
  document.documentElement.dataset.color=color
  const tint=getComputedStyle(document.documentElement).getPropertyValue('--status-tint').trim()
  document.querySelector('meta[name="theme-color"]').content=document.documentElement.classList.contains('shade')?'#373737':tint
  try{localStorage.setItem('ipod.color',color)}catch{}
}
try{setColor(localStorage.getItem('ipod.color')||'Silver')}catch{}
function wheelFeedback(){
  navigator.vibrate?.(7)
  try{
    const AudioEngine=window.AudioContext||window.webkitAudioContext
    const ctx=wheelFeedback.context??=new AudioEngine()
    if(ctx.state==='suspended') ctx.resume()
    const buffer=ctx.createBuffer(1,Math.floor(ctx.sampleRate*.035),ctx.sampleRate)
    const samples=buffer.getChannelData(0)
    for(let i=0;i<samples.length;i++){
      const t=i/ctx.sampleRate
      samples[i]=.045*Math.exp(-220*t)*(Math.sin(3700*t)+.42*Math.sin(9600*t)+.3*(Math.random()-.5))
    }
    const source=ctx.createBufferSource()
    source.buffer=buffer
    source.connect(ctx.destination)
    source.start()
  }catch{}
}
const redirect=location.origin+location.pathname

const spotifyKey='ipod.spotify.session'
const spotifyScopes=['user-read-private','user-read-email','user-library-read','streaming','user-modify-playback-state']
function hasSpotifyScopes(scope){
  const granted=new Set((scope||'').split(/\s+/))
  return spotifyScopes.every(permission=>granted.has(permission))
}
let spotifyDevice, deviceReady, streaming=false
function prepareSpotify(){
  if(deviceReady) return deviceReady
  deviceReady=new Promise((resolve,reject)=>{
    function start(){
      spotifyDevice=new Spotify.Player({name:'iPod',getOAuthToken:callback=>{
        const session=JSON.parse(sessionStorage.getItem(spotifyKey))
        if(session && session.expires>Date.now()) callback(session.access)
        else message('Reconnect Spotify')
      }})
      spotifyDevice.addListener('ready',event=>resolve(event.device_id))
      spotifyDevice.addListener('not_ready',()=>{deviceReady=null})
      spotifyDevice.addListener('player_state_changed',syncSpotify)
      for(const type of ['initialization_error','authentication_error','account_error','playback_error']){
        spotifyDevice.addListener(type,error=>{
          if(type==='authentication_error' || /invalid token scopes/i.test(error.message)){
            savedReleases=null
            sessionStorage.removeItem(spotifyKey)
            deviceReady=null
            message('Spotify permissions missing')
          }else message(error.message)
          reject(error)
        })
      }
      spotifyDevice.connect().then(ok=>{if(!ok) reject(Error('Spotify offline'))}).catch(reject)
    }
    if(window.Spotify) return start()
    window.onSpotifyWebPlaybackSDKReady=start
    const script=document.createElement('script')
    script.src='https://sdk.scdn.co/spotify-player.js'
    script.onerror=()=>reject(Error('Spotify SDK unavailable'))
    document.head.append(script)
  }).catch(error=>{deviceReady=null;throw error})
  return deviceReady
}
function syncSpotify(snapshot){
  if(!snapshot || !streaming) return
  const song=snapshot.track_window.current_track
  const changed=state.track.id!==song.uri
  const track=changed?{id:song.uri,title:song.name,artist:song.artists.map(a=>a.name).join(', '),album:song.album.name,cover:song.album.images[0]?.url||'idle.png'}:state.track
  state={track,playing:!snapshot.paused,time:snapshot.position/1000,duration:snapshot.duration/1000}
  $('#status').textContent=state.playing?'▶︎':'Ⅱ'
  if(page==='now' && changed){
    switchSong()
  }
  if(splitPage()) updateArt()
  progress()
}
setInterval(()=>{
  if(streaming && page==='now' && state.playing) spotifyDevice.getCurrentState().then(syncSpotify).catch(()=>{})
},1000)
function leaveSpotify(){
  if(!streaming) return
  streaming=false
  spotifyDevice.pause().catch(()=>{})
}
async function startSpotify(uri,queue){
  const session=JSON.parse(sessionStorage.getItem(spotifyKey))
  if(!hasSpotifyScopes(session?.scope) || Date.now()>=session.expires) return connectSpotify()
  try{
    const ready=prepareSpotify()
    spotifyDevice?.activateElement().catch(()=>{})
    const device=await ready
    if(!sessionStorage.getItem(spotifyKey)) return
    const result=await fetch('https://api.spotify.com/v1/me/player/play?device_id='+encodeURIComponent(device),{
      method:'PUT',headers:{Authorization:'Bearer '+session.access,'Content-Type':'application/json'},
      body:JSON.stringify({uris:queue,offset:{position:queue.indexOf(uri)}})
    })
    if(!result.ok) return message('Spotify playback failed · '+result.status)
    player.pause()
    streaming=true
    syncSpotify(await spotifyDevice.getCurrentState())
    if(streaming && page!=='now') openPage('now')
  }catch(error){message(sessionStorage.getItem(spotifyKey)?error.message:"Spotify permissions missing")}
}
function toggleSource(){
  return streaming ? spotifyDevice.togglePlay() : player.togglePlay()
}

async function likedSongs(offset=0){
  if(!offset) savedReleases=null
  const session=JSON.parse(sessionStorage.getItem(spotifyKey))
  if(!hasSpotifyScopes(session?.scope) || Date.now()>=session.expires) return connectSpotify()
  const originPage=page
  try{
    message('Loading liked songs…')
    const response=await fetch('https://api.spotify.com/v1/me/tracks?limit=50&offset='+offset,{
      headers:{Authorization:'Bearer '+session.access}
    })
    if(page!==originPage) return
    if(!response.ok){
      if(response.status===401){
        savedReleases=null
        sessionStorage.removeItem(spotifyKey)
      }
      return message(response.status===429?'Try again later':'Spotify access denied · '+response.status)
    }
    const result=await response.json()
    if(page!==originPage) return
    const entries=[]
    const queue=[]
    for(const {track} of result.items){
      if(!track?.id || !/^[a-zA-Z0-9]+$/.test(track.id)) continue
      queue.push(track.uri)
      const launch=()=>startSpotify(track.uri,queue)
      entries.push([track.name,launch,launch,{id:'spotify:'+track.id,artist:track.artists.map(a=>a.name).join(', '),cover:track.album?.images?.at(-1)?.url||'idle.png'}])
    }
    if(result.next) entries.push(['Next 50',()=>likedSongs(offset+result.limit)])
    if(!entries.length) entries.push(['No liked songs',back])
    openPage('Liked Songs',entries)
  }catch(error){message('Spotify unavailable')}
}

function spotifyMenu(){
  const account=sessionStorage.getItem(spotifyKey) && localStorage.getItem('spotify.account')
  openPage('Spotify',[
    [account||'Connect Spotify',()=>account?likedSongs():connectSpotify()],
    ['Disconnect',()=>{
      if(streaming){
        leaveSpotify()
        player.pause()
      }
      spotifyDevice?.disconnect()
      deviceReady=null
      savedReleases=null
      sessionStorage.removeItem(spotifyKey)
      localStorage.removeItem('spotify.account')
      localStorage.removeItem('spotify.refresh')
      back()
    }]
  ])
}
async function connectSpotify(){
  if(location.protocol!=='https:') return message('Open the HTTPS player')
  const client=localStorage.getItem('spotify.client')||prompt('Spotify Client ID — Redirect URI '+redirect)?.trim()
  if(!client) return
  const encode=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
  const verifier=encode(crypto.getRandomValues(new Uint8Array(48)))
  const state=crypto.randomUUID()
  const challenge=encode(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))))
  sessionStorage.setItem('spotify.auth',JSON.stringify({state,verifier,client}))
  location.assign('https://accounts.spotify.com/authorize?'+new URLSearchParams({
    client_id:client,response_type:'code',redirect_uri:redirect,state,code_challenge:challenge,
    code_challenge_method:'S256',scope:spotifyScopes.join(' ')
  }))
}
async function finishSpotify(){
  const params=new URLSearchParams(location.search)
  const auth=JSON.parse(sessionStorage.getItem('spotify.auth')||'null')
  if(!auth||params.get('state')!==auth.state) return
  sessionStorage.removeItem('spotify.auth')
  history.replaceState(null,'',location.pathname)
  try{
    if(!params.has('code')) throw Error()
    const response=await fetch('https://accounts.spotify.com/api/token',{method:'POST',body:new URLSearchParams({
      grant_type:'authorization_code',code:params.get('code'),redirect_uri:redirect,client_id:auth.client,code_verifier:auth.verifier
    })})
    if(!response.ok) throw Error()
    const token=await response.json()
    if(!hasSpotifyScopes(token.scope)){
      savedReleases=null
      sessionStorage.removeItem(spotifyKey)
      message('Missing Spotify permissions. Reconnect Spotify.')
      return
    }
    localStorage.setItem('spotify.client',auth.client)
    const profile=await fetch('https://api.spotify.com/v1/me',{headers:{Authorization:'Bearer '+token.access_token}})
    if(!profile.ok) throw Error()
    const account=await profile.json()
    sessionStorage.setItem(spotifyKey,JSON.stringify({scope:token.scope,access:token.access_token,expires:Date.now()+token.expires_in*1000}))
    localStorage.setItem('spotify.account',account.display_name||account.id)
    prepareSpotify().catch(error=>message(error.message))
    await likedSongs()
  }catch{message('Spotify connection failed')}
}

const artists=()=>playlists.filter(p=>p.id.startsWith('artist:'))
const albums=()=>artists().flatMap(p=>p.albums.map(a=>({...a,artist:p.title})))
  .sort((a,b)=>a.title.localeCompare(b.title,undefined,{numeric:true}))
function albumRow(album){
  const row=folder(album)
  row[3]={artist:album.artist,cover:player.getTracks(album.id).find(t=>t.cover && t.cover!=='idle.png')?.cover}
  return row
}
let download
let offlineStatus=''
const downloads={id:'downloads',title:'Downloads'}
async function showDownloads(){
  const origin=rows
  if(window.caches){
    try{await player.refreshOffline()}catch{message('Storage unavailable')}
  }
  if(origin===rows) await list(downloads)
}
function offlineRows(){
  const tracks=player.getTracks('all')
  const saved=tracks.filter(track=>player.isSaved(track))
  const pending=tracks.filter(track=>!player.isSaved(track))
  const bytes=pending.reduce((sum,track)=>sum+(track.size||0),0)
  const size=bytes ? ' · '+Math.ceil(bytes/1e6)+' MB' : ''
  const items=[]
  if(download){
    items.push(['Pause Download',()=>download.abort()])
  }else if(pending.length){
    items.push(['Download All'+size,()=>downloadSongs(pending)])
  }
  items.push(['Saved Songs · '+saved.length,showDownloads])
  if(!download && player.savedUrls.size){
    items.push(['Clear Downloads',()=>openPage('Clear Downloads?',[
      ['Cancel',back],
      ['Clear',async()=>{
        try{
          await player.clearOffline()
          offlineStatus=''
          back()
          refreshOfflineMenu()
        }catch{message('Storage unavailable')}
      }]
    ])])
  }
  return items
}
function refreshOfflineMenu(){
  if(page!=='Offline') return
  const tracks=player.getTracks('all')
  const count=tracks.filter(track=>player.isSaved(track)).length
  const title='Offline · '+count+'/'+tracks.length
  const items=offlineRows()
  if(rows.length!==items.length || rows.some((row,i)=>row[0]!==items[i][0])){
    rows=items
    render()
  }
  $('#heading').textContent=offlineStatus||title
}
async function offlineMenu(){
  if(!window.caches || !navigator.serviceWorker) return message('Open the HTTPS player')
  const origin=rows
  try{
    await player.refreshOffline()
    if(origin!==rows) return
    openPage('Offline',offlineRows())
    refreshOfflineMenu()
  }catch{message('Storage unavailable')}
}
async function downloadSongs(songs){
  if(download) return message('Download in progress')
  if(!navigator.onLine) return message('Connect to download')
  download=new AbortController()
  offlineStatus=''
  refreshOfflineMenu()
  let failures=0
  try{
    if(!navigator.serviceWorker?.controller) throw Error('Reopen after update')
    navigator.storage?.persist?.().catch(()=>{})
    for(const track of songs){
      if(download.signal.aborted) break
      try{
        await player.saveOffline(track,download.signal)
      }catch(error){
        if(download.signal.aborted) break
        if(error.name==='QuotaExceededError') throw Error('Storage full')
        if(!navigator.onLine || ++failures>=3) throw Error('Paused · Retry')
      }
      refreshOfflineMenu()
    }
    offlineStatus=download.signal.aborted?'Paused':failures?'Retry missing songs':''
    message(offlineStatus||'Saved offline')
  }catch(error){
    offlineStatus=error.message
    message(offlineStatus)
  }finally{
    download=null
    refreshOfflineMenu()
  }
}

function music(){
  openPage('Music',[
    ['Cover Flow',showFlow],
    ['Playlists',()=>openPage('Playlists',[
      ...playlists.filter(p=>!p.id.startsWith('artist:')).map(folder),
      ['Recently Added',()=>recent()],
      ['Shuffle Songs',shuffle],
      ['Spotify · Liked Songs',()=>likedSongs()]
    ])],
    ['Artists',()=>openPage('Artists',artists().map(folder))],
    ['Albums',()=>openPage('Albums',albums().map(albumRow))],
    ['Downloads',showDownloads],
    ['Offline',offlineMenu],
    ['Search',()=>{query='';openPage('Search');$('#query').focus({preventScroll:true})}]
  ])
}
function recent(){
  const tracks=player.getTracks('all').filter(t=>t.id.startsWith('import:')).sort((a,b)=>(b.added||0)-(a.added||0))
  openPage('Recently Added',tracks.map(t=>songRow(t,tracks)))
}
function shuffle(){
  const tracks=[...player.getTracks('all')]
  if(!tracks.length) return message('No music')
  for(let i=tracks.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1))
    ;[tracks[i],tracks[j]]=[tracks[j],tracks[i]]
  }
  songRow(tracks[0],tracks)[1]()
}
function searchView(){
  view.inert=false
  const input=document.createElement('input')
  input.type='search'
  input.id='query'
  input.placeholder='Song, artist or album'
  input.setAttribute('aria-label',input.placeholder)
  input.enterKeyHint='done'
  input.value=query
  results=document.createElement('div')
  results.className='matches'
  results.inert=true
  view.append(input,results)
  const normalize=value=>value.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
  const songs=player.getTracks('all')
  const entries=[
    ...artists().map(p=>[p.title,'',()=>folder(p)]),
    ...albums().map(p=>[p.title,p.artist,()=>albumRow(p)]),
    ...songs.map(t=>[t.title,t.artist+' '+(t.album||''),queue=>songRow(t,queue),t])
  ].map(([label,extra,row,song])=>({name:normalize(label),text:normalize(label+' '+extra),row,song}))
  function find(){
    query=input.value
    const q=normalize(query)
    const words=query.split(/\s+/).map(normalize).filter(Boolean)
    const rank=e=>e.name===q?0:e.name.startsWith(q)?1:e.name.includes(q)?2:3
    const hits=q?entries.filter(e=>e.text.includes(q)||words.every(w=>e.text.includes(w))).sort((a,b)=>rank(a)-rank(b)):[]
    const queue=hits.map(e=>e.song).filter(Boolean)
    rows=hits.map(e=>e.row(queue))
    results.replaceChildren()
    results.scrollTop=0
    if(!rows.length) results.textContent=q?'No matches':'Press Select to type'
    else drawRows(results)
  }
  input.oninput=()=>{index=0;find()}
  input.onkeydown=e=>{
    if(e.key==='Enter'||e.key==='Escape'){e.preventDefault();input.blur()}
  }
  find()
}
function drawAbout(){
  const songs=player.getTracks('all')
  const details=document.createElement('dl')
  details.className='about'
  for(const [label,value] of [
    ['Model','iPod classic'],
    ['Songs',songs.length],
    ['Artists',artists().length],
    ['Albums',albums().length],
    ['On Device',songs.filter(song=>player.isSaved(song)).length]
  ]){
    const name=document.createElement('dt')
    const count=document.createElement('dd')
    name.textContent=label
    count.textContent=value
    details.append(name,count)
  }
  const credit=document.createElement('div')
  credit.textContent='Made by Vynnytskyy'
  details.append(credit)
  view.append(details)
}
function home(){
  stack.length=0
  page='home'
  index=0
  rows=[['Music',music],
    ['Spotify',()=>openPage('Spotify',[['Liked Songs',()=>likedSongs()]])],
    ['Now Playing',()=>openPage('now'),()=>toggleSource()],
    ...(player.importFiles?[['Add Files',()=>player.importFiles()]]:[]),
    ['Settings',()=>openPage('Settings',[
      ['About',()=>openPage('About')],
      ['Source · '+player.name,()=>player.importFiles ? player.importFiles() : message(player.name)],
      ['Spotify',spotifyMenu],
      ['Player Color',()=>openPage('Player Color',['Silver','Pink','Black'].map(color=>[color,()=>{setColor(color);back()}]))],
      ['Top Shade · '+(document.documentElement.classList.contains('shade')?'On':'Off'),toggleShade],
      ['Volume',()=>openPage('Volume',volumeRows())]
    ])]]
  render()
}
function volumeRows(){
  return Array.from({length:11},(_,i)=>[(10-i)*10+'%',()=>{
    volume=(10-i)/10
    if(streaming) spotifyDevice.setVolume(volume).catch(()=>{})
    player.setVolume(volume)
    try { localStorage.setItem("orbit.volume",String(volume)) } catch {}
    message('Volume '+Math.round(volume*100)+'%')
    highlight()
  }])
}
function rotate(step){
  if(page==='Search') $('#query').blur()
  if(page==='now'){
    if(seekMode && streaming) spotifyDevice.seek(Math.max(0,Math.min(state.duration,state.time+step*5))*1000)
    else if(seekMode) player.seek(state.time+step*5)
    else {
      volume=Math.max(0,Math.min(1,Math.round((volume+step/10)*10)/10))
      if(streaming) spotifyDevice.setVolume(volume).catch(()=>{})
      player.setVolume(volume)
      try { localStorage.setItem("orbit.volume",String(volume)) } catch {}
      message('Volume '+Math.round(volume*100)+'%')
    }
  }else if(rows.length){
    index=(index+step+rows.length)%rows.length
    highlight()
  }
}
function select(){
  if(page==='Search' && !rows.length) return $('#query').focus({preventScroll:true})
  if(page==='now'){
    seekMode=!seekMode
    message(seekMode?'Seek':'Volume')
  }
  else rows[index]?.[1]()
}
let holdTimer, suppressClick=false
async function trackOptions(track){
  const mix=page.ids?page:null
  const add=title=>{
    if(!title) return
    try{player.addToMix(title,track);message('Added to '+title)}
    catch{message('Cannot save playlist')}
  }
  openPage('Track Options',[
    ...(window.caches && navigator.serviceWorker && !player.isSaved(track)
      ? [['Save Offline',()=>{back();downloadSongs([track])}]] : []),
    ...(player.addToMix?[['Add to Playlist',()=>openPage('Add to Playlist',[
      ['New Playlist',()=>add(prompt('Playlist name')?.trim())],
      ...playlists.filter(p=>p.ids).map(p=>[p.title,()=>add(p.title)])
    ])]]:[]),
    ...(mix?[['Remove from Playlist',()=>player.removeFromMix(mix,track)]]:[]),
    ['Toggle Favorite',async()=>{
      await player.toggleFavorite(track)
      favorites=await player.getTracks('fav')
      home()
    }],
    ['Remove from Library',()=>openPage('Remove Song?',[
      ['Cancel',back],
      ['Remove',()=>player.removeTrack(track).catch(()=>message('Could not remove song'))]
    ])],
    ['Cancel',back]
  ])
}
wheel.onselectstart=wheel.oncontextmenu=wheel.ondragstart=e=>e.preventDefault()
wheel.onpointerdown=e=>{
  if(!e.isPrimary) return
  suppressClick=false

  clearTimeout(holdTimer)
  const track=page==='now'?state.track:rows[index]?.[3]
  if(e.target.closest('#select') && track?.id && !track.id.startsWith('spotify:') && track.id!=='empty'){
    holdTimer=setTimeout(()=>{
      if(!gesture) return
      gesture.moved=true
      trackOptions(track)
    },650)
  }
  gesture={button:e.target.closest('button'),angle:angle(e),sum:0,moved:false}
}
function angle(e){
  const rect=wheel.getBoundingClientRect()
  return Math.atan2(e.clientY-rect.top-rect.height/2,e.clientX-rect.left-rect.width/2)
}
wheel.onpointermove=e=>{
  if(!gesture || gesture.button?.id==='select') return
  const a=angle(e)
  const delta=a-gesture.angle
  gesture.sum+=Math.atan2(Math.sin(delta),Math.cos(delta))
  gesture.angle=a
  if(Math.abs(gesture.sum)>.44){
    wheel.setPointerCapture(e.pointerId)
    rotate(Math.sign(gesture.sum))
    gesture.moved=true
    gesture.sum=0
  }
}
wheel.onpointercancel=()=>{clearTimeout(holdTimer);gesture=null}
wheel.onpointerup=()=>{
  clearTimeout(holdTimer)
  suppressClick=!!gesture?.moved
  gesture=null
}
wheel.addEventListener('click',event=>{
  if(suppressClick && event.detail){
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  suppressClick=false
},true)
async function playHighlighted(){
  if(page==='now' || !rows?.length || !rows[index]) return toggleSource()
  if(rows[index][2]) return rows[index][2]()
  return toggleSource()
}
let slideDirection=1
function skipSong(direction){
  slideDirection=direction
  if(streaming) return direction<0 ? spotifyDevice.previousTrack() : spotifyDevice.nextTrack()
  return direction<0 ? player.prev() : player.next()
}
const controls={menu:back,prev:()=>page==='Search'?$('#query').focus({preventScroll:true}):skipSong(-1),next:()=>skipSong(1),toggle:playHighlighted,select}
$('#select').oncontextmenu=e=>{
  e.preventDefault()
}
for(const [id,action] of Object.entries(controls)) $('#'+id).onclick=()=>{wheelFeedback();return action()}
function updateArt(){
  const art=state?.playing ? state.track.cover : 'idle.png'
  view.classList.toggle('artwork',!!art && art!=='idle.png')
  view.style.setProperty('--art','url("'+encodeURI(art||'idle.png')+'")')
}
player.onStateChange(event=>{
  if(streaming && event.type!=='library') return
  if(event.type==='library'){playlists=player.getPlaylists();favorites=player.getTracks('fav');home();return}
  if(splitPage() && (state?.playing!==event.playing || state?.track!==event.track)){
    state=event
    updateArt()
  }
  state=event
  $('#status').textContent=event.playing?'▶︎':'Ⅱ'
  if(event.type==='error') message(navigator.onLine?'Playback failed':'Music → Downloads')
  if(event.type==='trackChanged' && page==='now'){
    switchSong()
  }
  progress()
  if(media && player.mediaSession){
    if(event.type==='trackChanged'){
      const {title,artist,cover}=event.track
      media.metadata=new MediaMetadata({title,artist,artwork:cover?[{src:new URL(cover,location.href).href}]:[]})
    }
    media.playbackState=event.playing?'playing':'paused'
  }
})
if(location.protocol!=='file:' && 'serviceWorker' in navigator){
  navigator.serviceWorker.register('./sw.js').catch(error=>console.warn(error))
}
await player.init()
finishSpotify()
player.setVolume(volume)
playlists=await player.getPlaylists()
favorites=await player.getTracks('fav')
home()
if(media){
  for(const [action,handler] of Object.entries({
    play:()=>player.play(),pause:()=>player.pause(),nexttrack:controls.next,
    previoustrack:controls.prev,seekto:e=>player.seek(e.seekTime)
  })){
    try{media.setActionHandler(action,handler)}catch{}
  }
}

if(location.protocol==='https:' && window.orbitTracks){
  const version=document.querySelector('meta[name="catalog-version"]')?.content
  let checking=false
  async function checkLibrary(){
    if(download || checking || document.hidden || !navigator.onLine || page!=='home' || streaming || state?.playing || state?.time || gesture) return
    checking=true
    try{
      const response=await fetch('./catalog-version.txt',{cache:'no-store',signal:AbortSignal.timeout(8000)})
      if(!response.ok) return
      const latest=(await response.text()).trim()
      if(sessionStorage.getItem('ipod.lastRefresh')===latest) return
      if(/^[a-f0-9]{64}$/.test(latest) && latest!==version && !download && page==='home' && !streaming && !state?.playing && !state?.time && !gesture && !document.hidden){
        sessionStorage.setItem('ipod.lastRefresh',latest)
        location.reload()
      }
    }catch{ /* Keep the offline library available until the next check. */ }
    finally{checking=false}
  }
  if(version){
    if(sessionStorage.getItem('ipod.lastRefresh')===version) sessionStorage.removeItem('ipod.lastRefresh')
    document.addEventListener('visibilitychange',checkLibrary)
    window.addEventListener('online',checkLibrary)
    setInterval(checkLibrary,60000)
  }
}


})().catch(error=>{console.error(error);document.querySelector("#view").textContent="Library unavailable"})
