const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const root = __dirname
const music = path.join(root, 'music')
const cache = new Map()
const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css',
  '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg', '.mp3':'audio/mpeg',
  '.m4a':'audio/mp4', '.flac':'audio/flac' }

function metadata(file) {
  const stat = fs.statSync(file)
  const old = cache.get(file)
  if (old && old.size === stat.size && old.mtime === stat.mtimeMs) return old.tags
  const fd = fs.openSync(file, 'r')
  const data = Buffer.alloc(Math.min(stat.size, 16 * 1024 * 1024))
  try { fs.readSync(fd, data, 0, data.length, 0) } finally { fs.closeSync(fd) }
  const tags = {}
  function picture(bytes, mime) {
    if (bytes[0]===255 && bytes[1]===216 && bytes[2]===255) mime='image/jpeg'
    if (bytes.toString('ascii',1,4)==='PNG') mime='image/png'
    if (bytes.length && /^image\/(jpeg|png|webp)$/i.test(mime))
      tags.cover = 'data:' + mime + ';base64,' + bytes.toString('base64')
  }
  if (data.toString('ascii', 0, 3) === 'ID3' && [3,4].includes(data[3])) {
    const size = (b, i) => (b[i]<<21)|(b[i+1]<<14)|(b[i+2]<<7)|b[i+3]
    let pos = 10
    if (data[5] & 0x40) pos += data[3] === 4 ? size(data, pos) : 4 + data.readUInt32BE(pos)
    const end = Math.min(data.length, 10 + size(data, 6))
    while (pos + 10 <= end) {
      const id = data.toString('ascii', pos, pos+4)
      const len = data[3] === 4 ? size(data, pos+4) : data.readUInt32BE(pos+4)
      const flags = data[pos+9]
      pos += 10
      if (!len || pos + len > end || !/^[A-Z0-9]{4}$/.test(id)) break
      const frame = data.subarray(pos, pos+len)
      if (!flags && ['TIT2','TPE1','TALB'].includes(id)) {
        const encoding = frame[0]
        let value = frame.subarray(1)
        if (encoding === 1 || encoding === 2) {
          const swapped = Buffer.from(value.subarray(0, value.length - value.length % 2))
          if (encoding === 2 || swapped[0] === 0xfe) swapped.swap16()
          value = swapped
        }
        tags[id === 'TIT2' ? 'title' : id === 'TALB' ? 'album' : 'artist'] = value.toString(encoding === 0 ? 'latin1' : encoding === 3 ? 'utf8' : 'utf16le').replace(/[\u0000\uFEFF]/g,'').trim()
      }
      if (!flags && id === 'APIC' && !tags.cover) {
        const mimeEnd = frame.indexOf(0, 1)
        if (mimeEnd > 0) {
          let start = mimeEnd + 2
          const wide = frame[0] === 1 || frame[0] === 2
          if (wide) {
            while (start+1 < frame.length && (frame[start] || frame[start+1])) start += 2
            start += 2
          } else {
            start = frame.indexOf(0, start)
            if (start >= 0) start++
          }
          if (start > 0) picture(frame.subarray(start), frame.toString('ascii',1,mimeEnd))
        }
      }
      pos += len
    }
  } else if (data.toString('ascii',0,4) === 'fLaC') {
    let pos = 4
    while (pos+4 <= data.length) {
      const last = data[pos] & 128
      const type = data[pos] & 127
      const len = data.readUIntBE(pos+1,3)
      pos += 4
      const end = pos + len
      if (end > data.length) break
      if (type === 6 && len >= 32) {
        try {
          const mimeLen = data.readUInt32BE(pos+4)
          const mime = data.toString('ascii',pos+8,pos+8+mimeLen)
          const descPos = pos+8+mimeLen
          const imagePos = descPos+4+data.readUInt32BE(descPos)+16
          const imageLen = data.readUInt32BE(imagePos)
          if (imagePos+4+imageLen <= end) picture(data.subarray(imagePos+4,imagePos+4+imageLen),mime)
        } catch {}
      }
      if (type === 4 && len >= 8) {
        try {
          let cursor = pos+4+data.readUInt32LE(pos)
          const count = data.readUInt32LE(cursor)
          cursor += 4
          for (let i=0; i<count && cursor+4 <= end; i++) {
            const n = data.readUInt32LE(cursor)
            cursor += 4
            if (cursor+n > end) break
            const entry = data.toString('utf8',cursor,cursor+n)
            const eq = entry.indexOf('=')
            const key = entry.slice(0,eq).toLowerCase()
            if (['title','artist','album'].includes(key)) tags[key] = entry.slice(eq+1)
            cursor += n
          }
        } catch {}
      }
      pos = end
      if (last) break
    }
  }
  cache.set(file,{size:stat.size,mtime:stat.mtimeMs,tags})
  return tags
}

function library() {
  const tracks = []
  function walk(dir) {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      const file = path.join(dir,entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile() && /\.(mp3|flac|m4a)$/i.test(entry.name)) {
        const relative = path.relative(music,file).split(path.sep).join('/')
        let tags = {}
        try { tags = metadata(file) } catch {}
        const folder = path.posix.dirname(relative)
        const {size,mtimeMs}=fs.statSync(file)
        const version=process.argv.includes('--pages')
          ? require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex')
          : String(mtimeMs)
        tracks.push({id:relative,size,version,folder,album:tags.album||"",title:tags.title || path.parse(entry.name).name,
          artist:tags.artist || (folder === '.' ? 'Unknown Artist' : path.posix.basename(folder)),
          cover:tags.cover || 'idle.png',duration:0,url:'/music/'+relative.split('/').map(encodeURIComponent).join('/')})
      }
    }
  }
  walk(music)
  return tracks.sort((a,b)=>a.id.localeCompare(b.id))
}

// Keep artwork out of the blocking startup path on Pages.
function pagesCatalog(tracks){
  const directory=path.join(root,'artwork')
  fs.mkdirSync(directory,{recursive:true})
  const covers=new Map()
  return tracks.map(track=>{
    const cover=track.cover
    if(!cover?.startsWith('data:')) return track
    if(!covers.has(cover)){
      const match=/^data:image[/](jpeg|png|webp);base64,(.+)$/i.exec(cover)
      if(!match) return {...track,cover:'idle.png'}
      const bytes=Buffer.from(match[2],'base64')
      const hash=require('node:crypto').createHash('sha256').update(bytes).digest('hex')
      const filename=hash+'.'+match[1].toLowerCase().replace('jpeg','jpg')
      fs.writeFileSync(path.join(directory,filename),bytes)
      covers.set(cover,'artwork/'+filename)
    }
    return {...track,cover:covers.get(cover)}
  })
}

if(process.argv.includes('--build-catalog') || process.argv.includes('--open')){
  const catalogFile=path.join(root,'library.js')
  const source=process.argv.includes('--open') && !process.argv.includes('--build-catalog') && !fs.existsSync(catalogFile) ? 'window.orbitTracks=[];' : fs.readFileSync(catalogFile,'utf8').replace(/^\uFEFF/,'').trim()
  const prefix='window.orbitTracks='
  if(!source.startsWith(prefix)) throw new Error('Invalid library.js')
  const old=JSON.parse(source.slice(prefix.length).replace(/;\s*$/,''))
  if(!Array.isArray(old)) throw new Error('Invalid library catalog')
  const known=new Map(old.map(track=>[track.id,track]))
  const tracks=library().map(track=>{
    const previous=known.get(track.id)
    if (!previous) return track
    const tags = cache.get(path.join(music, track.id))?.tags || {}
    return {
      ...previous,
      ...track,
      title: tags.title || previous.title || track.title,
      artist: tags.artist || previous.artist || track.artist,
      album: tags.album || previous.album || track.album,
      cover: tags.cover || previous.cover || track.cover,
      duration: previous.duration || track.duration
    }
  })
  const arg=process.argv.find(value=>value.startsWith('--catalog-out='))
  const output=arg ? arg.slice('--catalog-out='.length) : path.join(root,'library.js')
  const catalog=process.argv.includes('--pages') ? pagesCatalog(tracks) : tracks
  const script='window.orbitTracks='+JSON.stringify(catalog).replaceAll('<','\\u003c')+';'
  fs.writeFileSync(output,script)
  if(process.argv.includes('--pages')){
    const revision = require('node:crypto').createHash('sha256').update(fs.readFileSync(output)).digest('hex')
    const html = path.join(root,'index.html')
    const markup = fs.readFileSync(html,'utf8')
      .replace(/<meta name="catalog-version" content="[^"]*">/g,'')
      .replace('<title>', '<meta name="catalog-version" content="'+revision+'"><title>')
      .replace(/<script id="library-loader">[\s\S]*?<\/script>/,()=>'<script id="library-loader">'+script+'</script>')
    if(!markup.includes('<script id="library-loader">'+script+'</script>')) throw Error('Missing catalog in index.html')
    fs.writeFileSync(html,markup)
    fs.writeFileSync(path.join(root,'catalog-version.txt'),revision)
  }
  if(process.argv.includes('--build-catalog')) process.exit(0)
}
const server = http.createServer((req,res)=>{
  try {
    const pathname = decodeURIComponent(new URL(req.url,'http://localhost').pathname)
    if (pathname === '/api/library') {
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
      return res.end(JSON.stringify(library()))
    }
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname))
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404)
      return res.end()
    }
    const size = fs.statSync(file).size
    const headers = {'Content-Type':types[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Accept-Ranges':'bytes','Cache-Control':'no-cache'}
    let start = 0, end = size-1, status = 200
    if (req.headers.range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range)
      if (!match || +match[1] >= size || (match[2] && +match[2] < +match[1])) {
        res.writeHead(416,{'Content-Range':'bytes */'+size})
        return res.end()
      }
      start = +match[1]
      if (match[2]) end = Math.min(+match[2],end)
      status = 206
      headers['Content-Range'] = 'bytes '+start+'-'+end+'/'+size
    }
    headers['Content-Length'] = Math.max(0,end-start+1)
    res.writeHead(status,headers)
    if (req.method === 'HEAD' || !size) return res.end()
    fs.createReadStream(file,{start,end}).on('error',()=>res.destroy()).pipe(res)
  } catch {
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})
server.listen(8765,'127.0.0.1',()=>{
  console.log('Ipod: http://localhost:8765')
  if (process.argv.includes('--open'))
    require('node:child_process').execFile('cmd.exe',['/c','start','','http://localhost:8765'])
})
