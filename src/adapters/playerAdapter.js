// getPlaylists -> [{id,title}], getTracks -> [{id,title,artist,cover,duration}]
// seek uses absolute seconds. Events: {type,track,time,duration,playing}
// Optional capabilities: importFiles(), toggleFavorite(track), mediaSession.
export function playerAdapter(source) {
  const methods = ['init','getPlaylists','getTracks','loadTrack','play','pause',
    'togglePlay','next','prev','seek','setVolume','onStateChange']
  for (const method of methods) {
    if (typeof source[method] !== 'function') throw new TypeError(method)
  }
  return source
}
