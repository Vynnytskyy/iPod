import {playerAdapter} from './adapters/playerAdapter.js'
import {LocalAdapter} from './adapters/localAdapter.js'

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
if('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js')

