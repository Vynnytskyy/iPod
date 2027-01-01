
export class LocalAdapter {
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

