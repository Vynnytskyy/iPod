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

async function refreshCatalog(){
  const saved=window.orbitTracks
  if(location.hostname!=='mr-ace-w.github.io' || !saved) return saved
  try{
    const response=await fetch('https://api.github.com/repos/mr-Ace-w/iPod/git/trees/main?recursive=1',{signal:AbortSignal.timeout(6000)})
    if(!response.ok) return saved
    const {tree,truncated}=await response.json()
    if(truncated || !Array.isArray(tree)) return saved
    const files=new Map()
    for(const entry of tree){
      if(entry.type==='blob' && /^music\/.+\.(mp3|m4a|flac)$/i.test(entry.path)){
        files.set(entry.path.slice(6),entry.sha)
      }
    }
    const catalog=[]
    const known=new Set()
    for(const track of saved){
      const path=decodeURIComponent(track.url.slice('/music/'.length))
      if(!files.has(path)) continue
      known.add(path)
      catalog.push({...track,url:track.url+'?v='+files.get(path)})
    }
    for(const [id,sha] of files){
      if(known.has(id)) continue
      const parts=id.split('/')
      const filename=parts.pop().replace(/\.[^.]+$/,'').split(/\s+[-–—]\s+/)
      const url='/music/'+id.split('/').map(encodeURIComponent).join('/')+'?v='+sha
      catalog.push({id,url,folder:parts.join('/')||'.',artist:parts[0]||filename[1]&&filename[0]||'Unknown Artist',title:filename.at(-1),cover:'idle.png',duration:0})
    }
    return catalog
  }catch{ return saved }
}

class LocalAdapter {
  name = 'Local Files'
  audio = new Audio()
  listeners = new Set()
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
      const tracks = window.orbitTracks ? await refreshCatalog() : await response.json()
      this.favorites.clear()
      for (const track of tracks) { if (track.cover === "512.png") track.cover = "idle.png" }
      this.tracks = tracks
      for (const track of tracks) this.urls.set(track.id, new URL('.'+track.url,location.href).href)
      if (!tracks.length) {
        this.tracks = [{id:'empty',title:'No music',artist:'Select Add Files',duration:0,cover:'idle.png'}]
      }
    }
    const response=await fetch('./music/kai angel/tracks.json')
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
        track.album=this.clean(track.album).replace(/^mp3xa\.(fm|me)$/i,'')
      }else{
        track.album=folders.length>1 ? folders[1] : ''
      }
      track.title=this.clean(track.title) || filename.at(-1)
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
    return [...artists.values(),{id:'fav',title:'Favorites'},{id:'all',title:'All Songs'}]
  }
  getTracks(id){
    if(id.startsWith('artist:')) return this.tracks.filter(t=>t.artistKey===id.slice(7))
    if(id.startsWith('[')) return this.tracks.filter(t=>JSON.stringify([t.artistKey,t.album])===id)
    return this.tracks.filter(t=>t.id!=='empty' && (id!=='fav'||this.favorites.has(t.id)))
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
    this.favorites.delete(track.id)
    if(current){
      this.pause()
      this.audio.removeAttribute('src')
      this.audio.load()
    }
    const url=this.urls.get(track.id)
    if(url?.startsWith('blob:')) URL.revokeObjectURL(url)
    this.urls.delete(track.id)
    if(current) this.loadTrack(this.queue[0] || {id:'empty',title:'No music',artist:'Select Add Files',cover:'idle.png',duration:0},this.queue)
    this.organize()
    this.emit('library')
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
    input.onchange=async()=>{
      try {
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
          const record={id,file,title:tags.title||title,artist:tags.artist||tags.albumartist||parts.join(' - ')||'Unknown Artist',album:tags.album,duration:0,cover}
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
  $('#bar').style.setProperty('--played',100*time/(duration||1)+'%')
  $('#elapsed').textContent=clock(time)
  $('#left').textContent='−'+clock(Math.max(0,duration-time))
}
function render(){
  view.inert=true
  view.classList.remove('split')
  view.replaceChildren()
  view.scrollTop=0
  view.classList.toggle('flow',page==='Cover Flow')
  view.classList.toggle('flipped',stack.at(-1)?.page==='Cover Flow')
  if(page==='Cover Flow'){
    $('#heading').textContent=page
    drawFlow()
    return
  }
  $('#heading').textContent=page==='home'?'Ipod':page
  if(page==='now'){
    $('#heading').textContent='Now Playing'
    view.innerHTML='<article><img alt=""><aside><strong></strong><span></span><button id="star"></button></aside></article><footer><span id="elapsed"></span><input id="bar" type="range" aria-label="Position"><span id="left"></span></footer>'
    const track=state.track
    $('img').src=track.cover||'idle.png'
    $('strong').textContent=track.title
    $('aside span').textContent=track.artist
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
  if(page==='home') updateArt()
  view.classList.toggle('split',page==='home')
  index=Math.max(0,Math.min(index,rows.length-1))
  if(!rows.length) view.textContent=page==='Favorites'?'Hold the center button on a song for options.':'No songs. Select Add Files.'
  rows.forEach(([label,action],i)=>{
    const button=document.createElement('button')
    const title=document.createElement('b')
    if(rows[i][4]) button.classList.add('album')
    title.textContent=label
    const song=rows[i][3]
    if(song){
      const thumb=document.createElement('img')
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
    view.append(button)
  })
  highlight()
}
function highlight(){
  if(page==='Cover Flow') return positionFlow()
  Array.from(view.children).forEach((button,i)=>button.classList.toggle('active',index===i))
  view.children[index]?.scrollIntoView({block:'nearest'})
}
function openPage(name,items=[]){
  stack.push({page,index,rows})
  if(page!=='Cover Flow' && name!=='now') view.animate?.([{transform:'translateX(70%)'},{transform:'translateX(0)'}],240)
  const flip=page==='Cover Flow'
  page=name
  rows=items
  index=name==='Volume'?10-Math.round(volume*10):0
  render()
  if(flip) view.animate([{transform:'perspective(600px) rotateY(90deg) scale(.64)'},{transform:'perspective(600px) rotateY(0) scale(1)'}],{duration:230,easing:'ease-out'})
  if(name==='now') animateSong(1)
}
function animateSong(direction){
  const art=view.querySelector('article img')
  art?.animate([{transform:'perspective(500px) translateX('+(direction*75)+'%) rotateY('+(direction*64)+'deg)',opacity:.3},{transform:'translateX(0)',opacity:1}],{duration:310,easing:'ease-out'})
  view.querySelector('aside')?.animate([{opacity:0},{opacity:1}],300)
}
function back(){
  if(!stack.length) return
  view.animate?.([{transform:'translateX(-70%)'},{transform:'translateX(0)'}],240)
  const previous=stack.pop()
  page=previous.page
  rows=previous.rows
  index=previous.index
  if(previous.playlist) list(previous.playlist,true)
  else render()
}
async function playPlaylist(playlist){
  const tracks=await player.getTracks(playlist.id)
  if(!tracks.length){message('No tracks');return}
  await list(playlist)
  const first=rows.find(row=>row[3]?.id===tracks[0].id)
  if(first) await first[1]()
  else await rows.find(row=>row[4])[2]()
}
async function list(playlist,restore=false){
  const tracks=await player.getTracks(playlist.id)
  const albums=(playlist.albums||[]).map(album=>[album.title,()=>list(album),()=>playPlaylist(album),null,true])
  const singles=playlist.albums ? tracks.filter(track=>!track.album) : tracks
  const songs=singles.map(track=>[track.title,async()=>{
    leaveSpotify()
    await player.loadTrack(track,tracks)
    openPage('now')
    stack.at(-1).playlist=playlist
    await player.play()
  }])
  songs.forEach((item,i)=>item.push(item[1],singles[i]))
  const items=[...albums,...songs]
  if(restore){rows=items;render()}
  else openPage(playlist.title,items)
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
    const browse=()=>openPage(title,songs.map(song=>{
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
    const reveal=async()=>{
      const card=view.querySelector('.rail')?.children[index]
      if(!card)return
      const turn=card.animate([{transform:'rotateY(0)'},{transform:'rotateY(-90deg)'}],{duration:180,easing:'ease-in',fill:'forwards'})
      await turn.finished
      if(page==='Cover Flow' && rows[index]?.[0]===album.title && card.isConnected) await list(album)
      turn.cancel()
    }
    return [album.title,reveal,()=>playPlaylist(album),null,false,{art,artist:album.artist}]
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
function drawFlow(){
  const rail=document.createElement('div')
  rail.className='rail'
  for(const row of rows){
    const image=new Image()
    image.src=row[5].art
    rail.append(image)
  }
  view.append(rail,document.createElement('label'))
  positionFlow()
}
function positionFlow(){
  const rail=view.firstElementChild
  Array.from(rail.children).forEach((card,i)=>{
    const delta=i-index
    const side=Math.sign(delta)
    card.style.zIndex=1000-Math.abs(delta)
    card.style.transform='translateX('+ (side*72+delta*22)+'%) rotateY('+(-side*56)+'deg) scale('+(delta ? .86 : 1)+')'
  })
  view.lastElementChild.textContent=rows[index][0]+'\n'+rows[index][5].artist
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
  document.querySelector('meta[name="theme-color"]').content=document.documentElement.classList.contains('shade')?'#373737':getComputedStyle(document.documentElement).getPropertyValue('--edge').trim()||'#c6c6c6'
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
      spotifyDevice=new Spotify.Player({name:'Ipod',getOAuthToken:callback=>{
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
  const track=changed?{id:song.uri,title:song.name,artist:song.artists.map(a=>a.name).join(', '),cover:song.album.images[0]?.url||'idle.png'}:state.track
  state={track,playing:!snapshot.paused,time:snapshot.position/1000,duration:snapshot.duration/1000}
  $('#status').textContent=state.playing?'▶':'Ⅱ'
  if(page==='now' && changed) render()
  if(page==='home') updateArt()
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

function home(){
  stack.length=0
  page='home'
  index=0
  rows=[['Music',()=>openPage('Music',playlists.filter(p=>p.id.startsWith('artist:')).map(p=>[p.title,()=>list(p),()=>playPlaylist(p)]))],
    ['Spotify',()=>openPage('Spotify',[['Liked Songs',()=>likedSongs()]])],
    ['Cover Flow',showFlow],
    ['Now Playing',()=>openPage('now'),()=>toggleSource()],
    ...playlists.filter(p=>['fav','all'].includes(p.id)).map(p=>[p.title,()=>list(p),()=>playPlaylist(p)]),
    ...(player.importFiles?[['Add Files',()=>player.importFiles()]]:[]),
    ['Settings',()=>openPage('Settings',[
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
  if(page==='now'){
    seekMode=!seekMode
    message(seekMode?'Seek':'Volume')
  }
  else rows[index]?.[1]()
}
let holdTimer
async function trackOptions(track){
  openPage('Track Options',[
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

  clearTimeout(holdTimer)
  const track=page==='now'?state.track:rows[index]?.[3]
  if(e.target.closest('#select') && track && !track.id.startsWith('spotify:') && track.id!=='empty'){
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
  if(gesture?.moved){
    wheel.addEventListener('click',event=>{
      event.preventDefault()
      event.stopImmediatePropagation()
    },{capture:true,once:true})
  }
  gesture=null
}
async function playHighlighted(){
  if(page==='now' || !rows?.length || !rows[index]) return toggleSource()
  if(rows[index][2]) return rows[index][2]()
  return toggleSource()
}
let slideDirection=1
function skipSong(direction){
  if(streaming) return direction<0 ? spotifyDevice.previousTrack() : spotifyDevice.nextTrack()
  slideDirection=direction
  return direction<0 ? player.prev() : player.next()
}
const controls={menu:back,prev:()=>skipSong(-1),next:()=>skipSong(1),toggle:playHighlighted,select}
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
  if(page==='home' && (state?.playing!==event.playing || state?.track!==event.track)){
    state=event
    updateArt()
  }
  state=event
  $('#status').textContent=event.playing?'▶':'Ⅱ'
  if(event.type==='library'){
    playlists=player.getPlaylists()
    favorites=player.getTracks('fav')
    home()
    return
  }
  if(event.type==='error') message('Playback failed')
  if(event.type==='trackChanged' && page==='now'){
    render()
    animateSong(slideDirection)
    slideDirection=1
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
if('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js')

})().catch(error=>{console.error(error);document.querySelector("#view").textContent="Library unavailable"})