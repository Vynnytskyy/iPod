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




const player=playerAdapter(new LocalAdapter())
const $=selector=>document.querySelector(selector)
const view=$('#view')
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
  clearTimeout(timeout)
  timeout=setTimeout(()=>box.hidden=true,2200)
}
function progress(){
  if(page!=='now' || !$('#bar')) return
  const {time,duration}=state
  $('#bar').max=duration||1
  $('#bar').value=time
  $('#elapsed').textContent=clock(time)
  $('#left').textContent='−'+clock(Math.max(0,duration-time))
}
function render(){
  view.inert=true
  view.classList.remove('split')
  view.replaceChildren()
  view.scrollTop=0
  $('#heading').textContent=page==='home'?'Ipod':page
  if(page==='now'){
    $('#heading').textContent='Зараз грає'
    view.innerHTML='<article><img alt=""><aside><strong></strong><span></span><button id="star"></button></aside></article><footer><span id="elapsed"></span><input id="bar" type="range" aria-label="Позиція"><span id="left"></span></footer>'
    const track=state.track
    $('img').src=track.cover||'idle.png'
    $('strong').textContent=track.title
    $('aside span').textContent=track.artist
    const star=$('#star')
    star.hidden=!player.toggleFavorite
    star.textContent=favorites.some(t=>t.id===track.id)?'★':'☆'
    star.ariaLabel='Змінити вибране'
    star.onclick=async()=>{
      await player.toggleFavorite(track)
      favorites=await player.getTracks('fav')
      if(page==='now') render()
    }
    $('#bar').oninput=e=>player.seek(+e.target.value)
    progress()
    return
  }
  if(page==='home') updateArt()
  view.classList.toggle('split',page==='home')
  index=Math.max(0,Math.min(index,rows.length-1))
  if(!rows.length) view.textContent='Натисни ☆ на екрані «Зараз грає», щоб додати трек.'
  rows.forEach(([label,action],i)=>{
    const button=document.createElement('button')
    const title=document.createElement('b')
    title.textContent=label
    button.append(title)
    button.onclick=()=>{index=i;action()}
    view.append(button)
  })
  highlight()
}
function highlight(){
  Array.from(view.children).forEach((button,i)=>button.classList.toggle('active',index===i))
  view.children[index]?.scrollIntoView({block:'nearest'})
}
function openPage(name,items=[]){
  stack.push({page,index,rows})
  page=name
  rows=items
  index=name==='Гучність'?10-Math.round(volume*10):0
  render()
}
function back(){
  if(!stack.length) return
  const previous=stack.pop()
  page=previous.page
  rows=previous.rows
  index=previous.index
  if(previous.playlist) list(previous.playlist,true)
  else render()
}

async function playPlaylist(playlist){
  const tracks=await player.getTracks(playlist.id)
  if(!tracks.length){message('Немає треків');return}
  await list(playlist)
  await rows[0][1]()
}
async function list(playlist,restore=false){
  const tracks=await player.getTracks(playlist.id)
  const items=tracks.map(track=>[track.title,async()=>{
    await player.loadTrack(track,tracks)
    openPage('now')
    stack.at(-1).playlist=playlist
    await player.play()
  }])
  items.forEach(item=>item.push(item[1]))
  if(restore){rows=items;render()}
  else openPage(playlist.title,items)
}
function home(){
  stack.length=0
  page='home'
  index=0
  rows=[['Музика',()=>openPage('Музика',playlists.map(p=>[p.title,()=>list(p),()=>playPlaylist(p)]))],
    ['Зараз грає',()=>openPage('now'),()=>player.togglePlay()],
    ...playlists.filter(p=>['fav','all'].includes(p.id)).map(p=>[p.title,()=>list(p),()=>playPlaylist(p)]),
    ...(player.importFiles?[['Додати файли',()=>player.importFiles()]]:[]),
    ['Налаштування',()=>openPage('Налаштування',[
      ['Джерело · '+player.name,()=>player.importFiles ? player.importFiles() : message(player.name)],
      ['Гучність',()=>openPage('Гучність',volumeRows())]
    ])]]
  render()
}
function volumeRows(){
  return Array.from({length:11},(_,i)=>[(10-i)*10+'%',()=>{
    volume=(10-i)/10
    player.setVolume(volume)
    try { localStorage.setItem("orbit.volume",String(volume)) } catch {}
    message('Гучність '+Math.round(volume*100)+'%')
    highlight()
  }])
}
function rotate(step){
  if(page==='now'){
    if(seekMode) player.seek(state.time+step*5)
    else {
      volume=Math.max(0,Math.min(1,Math.round((volume+step/10)*10)/10))
      player.setVolume(volume)
      try { localStorage.setItem("orbit.volume",String(volume)) } catch {}
      message('Гучність '+Math.round(volume*100)+'%')
    }
  }else if(rows.length){
    index=(index+step+rows.length)%rows.length
    highlight()
  }
}
function select(){
  if(page==='now'){
    seekMode=!seekMode
    message(seekMode?'Перемотування':'Гучність')
  }
  else rows[index]?.[1]()
}
wheel.onpointerdown=e=>{
  if(!e.isPrimary) return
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
wheel.onpointercancel=()=>gesture=null
wheel.onpointerup=()=>{
  if(gesture?.moved){
    wheel.addEventListener('click',event=>{
      event.preventDefault()
      event.stopImmediatePropagation()
    },{capture:true,once:true})
  }
  gesture=null
}
async function playHighlighted(){
  if(page==='now' || !rows?.length || !rows[index]) return player.togglePlay()
  if(rows[index][2]) return rows[index][2]()
  return player.togglePlay()
}
const controls={menu:back,prev:()=>player.prev(),next:()=>player.next(),toggle:playHighlighted,select}
$('#select').oncontextmenu=e=>{
  e.preventDefault()
  if(page==='now') $('#star')?.click()
}
for(const [id,action] of Object.entries(controls)) $('#'+id).onclick=action

function updateArt(){
  const art=state?.playing ? state.track.cover : 'idle.png'
  view.style.setProperty('--art','url("'+encodeURI(art||'idle.png')+'")')
}
player.onStateChange(event=>{
  if(page==='home' && (state?.playing!==event.playing || state?.track!==event.track)){
    state=event
    updateArt()
  }
  state=event
  $('#status').textContent=event.playing?'▶':'Ⅱ'
  if(event.type==='library'){home();list(playlists.find(p=>p.id==='all'));return}
  if(event.type==='error') message('Не вдалося відтворити файл')
  if(event.type==='trackChanged' && page==='now') render()
  progress()
  if(media && player.mediaSession){
    if(event.type==='trackChanged'){
      const {title,artist,cover}=event.track
      media.metadata=new MediaMetadata({title,artist,artwork:cover?[{src:new URL(cover,location.href).href}]:[]})
    }
    media.playbackState=event.playing?'playing':'paused'
  }
})
await player.init()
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
if(location.protocol !== 'file:' && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js')


})().catch(error=>{console.error(error);document.querySelector("#view").textContent="Помилка запуску плеєра"})

