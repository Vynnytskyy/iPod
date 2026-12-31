export class LocalAdapter {
  name = 'Мої файли'
  audio = new Audio()
  listeners = new Set()
  favorites = new Set(['0'])
  tracks = ['Обрій','Полярне сяйво','Після дощу'].map((title,i)=>({
    id:String(i), title, artist:'Демо · без звуку', duration:185+i*17, cover:'idle.png'
  }))
  queue = this.tracks
  urls = new Map()
  time = 0
  get mediaSession(){ return this.urls.size > 0 }
  async init(){
    if (window.orbitTracks || location.protocol !== 'file:') {
      const response = window.orbitTracks ? null : await fetch('/api/library', {cache:'no-store'})
      if (response && !response.ok) throw new Error('Не вдалося прочитати бібліотеку')
      const tracks = window.orbitTracks || await response.json()
      this.favorites.clear()
      for (const track of tracks) { if (track.cover === "512.png") track.cover = "idle.png" }
      this.tracks = tracks
      for (const track of tracks) this.urls.set(track.id, new URL('.'+track.url,location.href).href)
      if (!tracks.length) {
        this.tracks = [{id:'empty',title:'Немає музики',artist:'Обери «Додати файли»',duration:0,cover:'idle.png'}]
      }
    }
    const response=await fetch('./music/kai angel/tracks.json')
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
    this.loadTrack(this.tracks[0])
  }
  onStateChange(callback){
    this.listeners.add(callback)
    return ()=>this.listeners.delete(callback)
  }
  emit(type){
    for(const callback of this.listeners)
      callback({type,track:this.track,time:this.time,duration:this.track.duration,playing:this.playing})
  }
  getPlaylists(){
    const folders = [...new Set(this.tracks.map(t=>t.folder).filter(f=>f && f!=='.'))]
    return [...folders.map(folder=>({id:'folder:'+folder,title:folder})),
      ...(!window.orbitTracks && location.protocol==='file:' ? [{id:'kai',title:'Kai Angel'}] : []),
      {id:'fav',title:'Вибрані треки'},{id:'all',title:'Усі треки'}]
  }
  getTracks(id){
    if(id.startsWith('folder:')) return this.tracks.filter(t=>t.folder===id.slice(7))
    if(id==='kai') return this.tracks.filter(t=>t.id.startsWith('kai/'))
    return id==='fav' ? this.tracks.filter(t=>this.favorites.has(t.id)) : this.tracks.slice()
  }
  toggleFavorite(track){
    if(this.favorites.has(track.id)) this.favorites.delete(track.id)
    else this.favorites.add(track.id)
  }
  importFiles(){
    const input = document.createElement('input')
    input.type='file'
    input.multiple=true
    input.accept='.mp3,.flac,audio/mpeg,audio/flac'
    input.onchange=()=>{
      if(!input.files.length) return
      this.pause()
      if(!this.mediaSession){
        this.tracks=[]
        this.favorites.clear()
      }
      for(const file of input.files){
        const id = 'file'+this.tracks.length
        this.urls.set(id,URL.createObjectURL(file))
        const parts=file.name.replace(/\.[^.]+$/,'').split(' - ')
        const title=parts.pop()
        this.tracks.push({id,title,artist:parts.join(' - ')||'Мої файли',duration:0,cover:'idle.png'})
      }
      this.loadTrack(this.tracks[0])
      this.emit('library')
    }
    input.click()
  }
  loadTrack(track,queue=this.tracks){
    this.pause()
    this.track=track
    this.queue=queue
    this.time=0
    if(this.mediaSession) this.audio.src=this.urls.get(track.id)
    this.emit('trackChanged')
  }
  async play(){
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
    const index=this.queue.findIndex(t=>t.id===this.track.id)
    this.loadTrack(this.queue[(index+step+this.queue.length)%this.queue.length],this.queue)
    return this.play()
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

