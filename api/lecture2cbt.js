function parseYouTubeVideoId(url) {
  if (!url || typeof url !== 'string') return null;
  const patterns = [
    /(?:youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
    /(?:youtube\.com\/watch\?.*v=)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
    /(?:youtube\.com\/live\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
    /(?:youtube\.com\/embed\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i,
    /(?:youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})(?:[?&/]|$)/i
  ];
  for (const re of patterns) {
    const m = url.trim().match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}
