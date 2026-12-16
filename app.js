const RS_INDEX = 'https://radiostudent.si/ostalo/glasbene-opreme';
const SPOTIFY_CACHE_KEY = 'rsSpotifyTrackCache:v2';
const QUEUE_SOURCE_KEY = 'rsSpotifyQueueSource:v1';
const LAST_TRACKLIST_KEY = 'rsLastTracklist:v1';
const TRACKLIST_CACHE_KEY = 'rsTracklistCache:v2';
const SPOTIFY_TOKEN_KEY = 'spotifyToken:v1';
const SAVED_PLAYLISTS_KEY = 'rsSavedPlaylists:v1';
const SOUNDIIZ_SPOTIFY_TO_QOBUZ = 'https://soundiiz.com/webapp/tools/jobConvertGlobal?source=spotify&destination=qobuz&type=playlist';
const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
// Optional for GitHub Pages: paste your Spotify app Client ID here.
// This is not a secret when using PKCE; it is safe to ship in static frontend code.
const BUILT_IN_SPOTIFY_CLIENT_ID = '6470ecc276f1465cad092bd8ab210d46';
const SPOTIFY_CLIENT_ID_OVERRIDE_KEY = 'spotifyClientIdOverride:v1';

const $ = (id) => document.getElementById(id);
const state = { tracks: [], currentUrl: '', currentTitle: '', spotifyToken: null, playbackTimer: null, currentPlayback: null, webPlayer: null, webDeviceId: null, availableLists: [], preMatching: false, appQueue: null, enforcingQueue: false, appQueueTimer: null, refreshingToken: null };
const spotifySdkReady = new Promise(resolve => {
  window.onSpotifyWebPlaybackSDKReady = resolve;
});

$('spotifyLogin').addEventListener('click', toggleSpotifyConnection);
setSpotifyConnected(false);
$('loadLatest').addEventListener('click', loadLatestLists);
$('listSelect').addEventListener('change', () => {
  const opt = $('listSelect').selectedOptions[0];
  if (opt?.value) loadTracklist(opt.value, opt.textContent);
});
$('loadUrl').addEventListener('click', () => loadTracklist($('detailUrl').value.trim()));
$('copyTracks').addEventListener('click', copyTracks);
$('createPlaylist').addEventListener('click', () => createPlaylistFromCurrentDay($('createPlaylist')));
$('transferQobuz').addEventListener('click', () => transferCurrentDayToQobuz($('transferQobuz')));
$('playDay').addEventListener('click', () => {
  const source = getQueueSource();
  if (state.currentPlayback?.is_playing && source?.url === state.currentUrl) return spotifyPlayPause(state.currentPlayback);
  playCurrentDay($('playDay'));
});
$('openSpotify').addEventListener('click', () => matchTracksOnly($('openSpotify')));
handleSpotifyRedirect();
restoreLastTracklist();
loadLatestLists();
setAppVersion();
setInterval(() => loadLatestLists({ quiet: true }), REFRESH_INTERVAL_MS);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) loadLatestLists({ quiet: true });
});

function setAppVersion() {
  const commit = window.APP_COMMIT || 'dev';
  $('appVersion').textContent = `version ${String(commit).slice(0, 7)}`;
}

function setStatus(message, isError = false) {
  $('status').textContent = message || '';
  $('status').className = isError ? 'error' : '';
}

function setPlaylistStatus(message, isError = false) {
  $('playlistStatus').textContent = message || '';
  $('playlistStatus').className = `playlistStatus ${isError ? 'error' : ''}`;
}

function setPlaylistStatusLink(message, href, label) {
  setPlaylistStatus(message + ' · ');
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer';
  a.textContent = label;
  $('playlistStatus').append(a);
}

function setPlaylistProgress(current, total) {
  const pct = total ? Math.max(0, Math.min(100, current / total * 100)) : 0;
  $('playlistStatus').style.setProperty('--progress', `${pct}%`);
  $('playlistStatus').classList.add('withProgress');
}

function clearPlaylistProgress() {
  $('playlistStatus').style.removeProperty('--progress');
  $('playlistStatus').classList.remove('withProgress');
}

function setSpotifyConnected(connected) {
  const button = $('spotifyLogin');
  const dot = $('spotifyState');
  button.classList.toggle('connected', connected);
  button.querySelector('.spotifyText').textContent = connected ? 'Connected' : 'Connect';
  button.setAttribute('aria-label', connected ? 'Spotify connected' : 'Connect Spotify');
  button.title = connected ? 'Spotify connected' : 'Connect Spotify';
  dot.className = `connectionDot ${connected ? 'connected' : 'disconnected'}`;
}

function proxied(url) {
  // Jina's reader proxy works reliably for Radio Študent and avoids browser CORS issues.
  return 'https://r.jina.ai/http://r.jina.ai/http://' + url.replace(/^https?:\/\//, 'https://');
}

async function fetchText(url) {
  const res = await fetch(proxied(url));
  if (!res.ok) throw new Error(`Fetch failed (${res.status})`);
  return res.text();
}

async function loadLatestLists({ quiet = false } = {}) {
  try {
    if (!quiet) {
      setStatus('Loading Radio Študent lists…');
      $('lists').textContent = 'Loading…';
    } else {
      $('preloadStatus').textContent = 'refreshing lists…';
    }
    const html = await fetchText(RS_INDEX);
    const lists = parseIndex(html);
    if (!lists.length) throw new Error('Could not find tracklist links. Try another fetch mode.');
    renderLists(lists);
    if (!quiet) setStatus(`Found ${lists.length} recent lists.`);
  } catch (err) {
    if (!quiet) {
      $('lists').textContent = 'Nothing loaded.';
      setStatus(err.message, true);
    } else {
      $('preloadStatus').textContent = 'refresh failed';
      console.warn('Quiet refresh failed', err);
    }
  }
}

function parseIndex(html) {
  if (html.includes('<html')) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const seen = new Set();
    return [...doc.querySelectorAll('a[href*="/ostalo/glasbene-opreme/"]')]
      .map(a => ({
        url: new URL(a.getAttribute('href'), 'https://radiostudent.si').href,
        title: clean(a.textContent)
      }))
      .filter(x => x.title && /seznam/i.test(x.title) && !seen.has(x.url) && seen.add(x.url))
      .slice(0, 30);
  }

  // Markdown-ish fallback for reader proxies. Jina sometimes uses image links
  // whose alt text is not the article title, so collect URLs first and derive a
  // readable title from nearby date/subtitle text when needed.
  const seen = new Set();
  return [...html.matchAll(/\]\((https:\/\/radiostudent\.si\/ostalo\/glasbene-opreme\/[^)]+)\)/gi)]
    .map(m => {
      const url = m[1];
      const before = html.slice(Math.max(0, m.index - 250), m.index);
      const after = html.slice(m.index + m[0].length, m.index + m[0].length + 260);
      const alt = (before.match(/!\[[^:\]]*:\s*([^\]]+)\]$/) || before.match(/\[([^\]]+)\]$/) || [,''])[1];
      const meta = extractIndexMeta(after, url);
      return { url, title: clean(alt || meta || slugTitle(url)) };
    })
    .filter(x => /seznam|glasbe|komadov/i.test(x.url) && !seen.has(x.url) && seen.add(x.url))
    .slice(0, 30);
}

function extractIndexMeta(after, url) {
  return parseIndexTitleFromMarkdownContext(after, url);
}

function slugTitle(url) {
  return decodeURIComponent(url.split('/').pop() || url).replace(/-/g, ' ');
}

function renderLists(lists) {
  state.availableLists = lists;
  $('lists').classList.remove('empty');
  $('lists').innerHTML = '';
  $('listSelect').innerHTML = '<option value="">Select a day…</option>';
  for (const item of lists) {
    const option = document.createElement('option');
    option.value = item.url;
    option.textContent = item.title;
    $('listSelect').append(option);
    const row = document.createElement('div');
    row.className = 'listRow';
    row.dataset.url = item.url;
    const b = document.createElement('button');
    b.className = 'listItem';
    const [, when = '', name = item.title] = item.title.match(/^(.*?\d{1,2}\.\d{2}(?:\s*[–-]\s*\d{1,2}\.\d{2})?)\s*\/\s*(.+)$/) || [];
    b.innerHTML = `<span>${when ? `<span class="listWhen">${escapeHtml(when)}</span>` : ''}<span class="listName">${escapeHtml(name)}</span></span><a class="listExternal" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer" title="Open original Radio Študent page" aria-label="Open original Radio Študent page">↗</a>`;
    b.addEventListener('click', () => loadTracklist(item.url, item.title));
    b.querySelector('.listExternal').addEventListener('click', ev => ev.stopPropagation());
    const play = document.createElement('button');
    play.className = 'listPlay';
    play.dataset.url = item.url;
    play.textContent = '▶';
    play.title = 'Load this day and play it through Spotify';
    play.addEventListener('click', async () => {
      const source = getQueueSource();
      if (state.currentPlayback?.is_playing && source?.url === item.url) {
        return spotifyPlayPause(state.currentPlayback);
      }
      await loadTracklist(item.url, item.title);
      playCurrentDay(play);
    });
    row.append(b, play);
    $('lists').append(row);
  }
  updateDayPlayIndicators(state.currentPlayback);
  markActiveList();
  if (state.currentUrl) $('listSelect').value = state.currentUrl;
  preloadTracklists(lists).then(() => {
    if (state.spotifyToken) preMatchSpotifyForLists(lists);
  });
}

function markActiveList() {
  document.querySelectorAll('.listRow').forEach(row => {
    row.classList.toggle('active', row.dataset.url === state.currentUrl);
  });
}

async function preloadTracklists(lists) {
  const cache = readTracklistCache();
  const pending = lists.filter(item => !cache[item.url]);
  if (!pending.length) {
    $('preloadStatus').textContent = `cached ${lists.length}/${lists.length} lists`;
    return;
  }

  let done = lists.length - pending.length;
  $('preloadStatus').textContent = `caching ${done}/${lists.length} lists…`;
  const workers = Array.from({ length: Math.min(2, pending.length) }, async () => {
    while (pending.length) {
      const item = pending.shift();
      try {
        await fetchAndCacheTracklist(item.url, item.title);
      } catch (err) {
        console.warn('Could not preload tracklist', item.url, err);
      } finally {
        done++;
        $('preloadStatus').textContent = `caching ${done}/${lists.length} lists…`;
      }
    }
  });
  await Promise.all(workers);
  $('preloadStatus').textContent = `cached ${done}/${lists.length} lists`;
}

async function preMatchSpotifyForLists(lists) {
  if (!state.spotifyToken || state.preMatching) return;
  state.preMatching = true;
  try {
    let listsDone = 0;
    let matched = 0;
    let searched = 0;
    let skipped = 0;
    for (const item of lists) {
      const parsed = await getCachedOrFetchTracklist(item.url, item.title);
      for (let i = 0; i < parsed.tracks.length; i++) {
        const track = parsed.tracks[i];
        if (getCachedSpotifyMatch(track) !== undefined) {
          skipped++;
          continue;
        }
        $('preloadStatus').textContent = `matching spotify ${listsDone + 1}/${lists.length} · ${i + 1}/${parsed.tracks.length}`;
        const result = await findSpotifyTrack(track);
        searched++;
        if (result) matched++;
        await new Promise(r => setTimeout(r, 80));
      }
      listsDone++;
      $('preloadStatus').textContent = `matched ${matched}/${searched} new tracks · ${listsDone}/${lists.length} lists`;
    }
    $('preloadStatus').textContent = searched
      ? `spotify cache ready · ${matched}/${searched} new matches (${skipped} cached)`
      : `spotify cache ready · ${skipped} cached`;
  } catch (err) {
    console.warn('Could not pre-match Spotify tracks', err);
    $('preloadStatus').textContent = 'spotify pre-match paused';
  } finally {
    state.preMatching = false;
  }
}

async function loadTracklist(url, knownTitle = '', { force = false } = {}) {
  if (!url) return setStatus('Paste a Radio Študent tracklist URL first.', true);
  try {
    $('playlistTitle').textContent = knownTitle || 'Loading tracklist…';
    $('sourceLink').textContent = '↗';
    $('sourceLink').href = url;
    $('sourceLink').classList.remove('hidden');
    $('tracks').classList.add('empty');
    $('tracks').textContent = 'Loading tracklist…';
    setPlaylistStatus('');

    const parsed = force ? await fetchAndCacheTracklist(url, knownTitle) : await getCachedOrFetchTracklist(url, knownTitle);
    if (!parsed.tracks.length) throw new Error('No tracks found. Try reporting this playlist URL.');
    state.tracks = parsed.tracks;
    state.currentUrl = url;
    state.currentTitle = parsed.title || knownTitle || 'Radio Študent tracklist';
    $('listSelect').value = state.currentUrl;
    markActiveList();
    localStorage.setItem(LAST_TRACKLIST_KEY, JSON.stringify({ url: state.currentUrl, title: state.currentTitle, at: Date.now() }));
    renderTracks();
    setPlaylistStatus(`${state.tracks.length} tracks`);
  } catch (err) {
    setPlaylistStatus(err.message, true);
  }
}

async function getCachedOrFetchTracklist(url, knownTitle = '') {
  const cached = readTracklistCache()[url];
  if (cached?.tracks?.length) return cached;
  return fetchAndCacheTracklist(url, knownTitle);
}

async function fetchAndCacheTracklist(url, knownTitle = '') {
  const html = await fetchText(url);
  const parsed = parseDetail(html, knownTitle);
  const value = { title: parsed.title || knownTitle || slugTitle(url), tracks: parsed.tracks, at: Date.now() };
  if (value.tracks.length) {
    const cache = readTracklistCache();
    cache[url] = value;
    writeTracklistCache(cache);
  }
  return value;
}

function readTracklistCache() {
  try { return JSON.parse(localStorage.getItem(TRACKLIST_CACHE_KEY) || '{}'); }
  catch { return {}; }
}

function writeTracklistCache(cache) {
  const entries = Object.entries(cache).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 80);
  localStorage.setItem(TRACKLIST_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
}

async function restoreLastTracklist() {
  try {
    const last = JSON.parse(localStorage.getItem(LAST_TRACKLIST_KEY) || 'null');
    if (last?.url) await loadTracklist(last.url, last.title);
  } catch (err) {
    console.warn('Could not restore last tracklist', err);
  }
}

function parseDetail(html, knownTitle) {
  if (!html.includes('<html')) return parseMarkdownDetail(html, knownTitle);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const title = clean(doc.querySelector('h1, meta[property="og:title"]')?.textContent || doc.querySelector('meta[property="og:title"]')?.content || knownTitle);
  return { title, tracks: parseTracksFromHtml(html) };
}

function parseMarkdownDetail(md, knownTitle) {
  const title = clean((md.match(/^Title:\s*(.+)$/m) || [,''])[1] || knownTitle);
  return { title, tracks: parseTracksFromMarkdown(md) };
}

function renderTracks() {
  $('playlistTitle').textContent = state.currentTitle;
  $('sourceLink').textContent = '↗';
  $('sourceLink').href = state.currentUrl;
  $('sourceLink').classList.remove('hidden');
  $('tracks').classList.remove('empty');
  $('tracks').innerHTML = '';
  for (const track of state.tracks) {
    const cached = getCachedSpotifyMatch(track);
    if (cached?.uri) track.spotifyUri = cached.uri;
    const li = document.createElement('li');
    const missing = cached === null || track.spotifyMissing;
    if (track.spotifyUri) li.dataset.spotifyUri = track.spotifyUri;
    if (missing) li.classList.add('missing');
    li.innerHTML = `<div class="trackTop"><span class="trackMain"><span class="trackTitle">${escapeHtml(track.artist)}</span> — ${escapeHtml(track.title)}${track.spotifyUri ? '<span class="foundMark" title="Matched on Spotify">matched</span>' : ''}${missing ? '<span class="missingMark" title="Not found on Spotify">not found</span>' : ''}</span><button class="trackPlay" title="Play this track in Spotify" aria-label="Play ${escapeHtml(track.artist)} - ${escapeHtml(track.title)}">▶</button></div>`;
    li.querySelector('.trackPlay').addEventListener('click', async () => {
      if (li.classList.contains('playing')) {
        await updateNowPlaying();
        return spotifyPlayPause(state.currentPlayback || { is_playing: li.querySelector('.trackPlay').textContent === '⏸', item: { uri: track.spotifyUri } });
      }
      playSingleTrack(track);
    });
    $('tracks').append(li);
  }
  $('copyTracks').disabled = $('openSpotify').disabled = $('playDay').disabled = $('createPlaylist').disabled = $('transferQobuz').disabled = false;
}

function toggleSpotifyConnection() {
  if (state.spotifyToken) {
    state.spotifyToken = null;
    sessionStorage.removeItem('spotifyToken');
    localStorage.removeItem(SPOTIFY_TOKEN_KEY);
    state.webPlayer?.disconnect?.();
    state.webPlayer = null;
    state.webDeviceId = null;
    if (state.playbackTimer) clearInterval(state.playbackTimer);
    renderNowPlaying(null);
    setSpotifyConnected(false);
    setStatus('Spotify disconnected.');
    return;
  }
  connectSpotify();
}

async function connectSpotify() {
  const clientId = getSpotifyClientId();
  if (!clientId) return setStatus('Enter your Spotify Client ID first.', true);
  const verifier = randomString(96);
  sessionStorage.setItem('spotifyVerifier', verifier);
  const challenge = await sha256Base64Url(verifier);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: 'streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state playlist-modify-private playlist-modify-public',
    redirect_uri: location.origin + location.pathname,
    code_challenge_method: 'S256',
    code_challenge: challenge
  });
  location.href = 'https://accounts.spotify.com/authorize?' + params;
}

function getSpotifyClientId() {
  return localStorage.getItem(SPOTIFY_CLIENT_ID_OVERRIDE_KEY) || BUILT_IN_SPOTIFY_CLIENT_ID;
}

function readSpotifyToken() {
  try {
    return JSON.parse(localStorage.getItem(SPOTIFY_TOKEN_KEY) || sessionStorage.getItem('spotifyToken') || 'null');
  } catch {
    return null;
  }
}

function saveSpotifyToken(token) {
  const previous = readSpotifyToken() || {};
  const saved = {
    ...previous,
    ...token,
    refresh_token: token.refresh_token || previous.refresh_token,
    expiresAt: Date.now() + (token.expires_in || 3600) * 1000
  };
  localStorage.setItem(SPOTIFY_TOKEN_KEY, JSON.stringify(saved));
  sessionStorage.setItem('spotifyToken', JSON.stringify(saved));
  state.spotifyToken = saved.access_token;
  return saved;
}

async function refreshSpotifyToken() {
  const saved = readSpotifyToken();
  if (!saved?.refresh_token) throw new Error('Reconnect Spotify. Refresh token is missing.');
  const body = new URLSearchParams({
    client_id: getSpotifyClientId(),
    grant_type: 'refresh_token',
    refresh_token: saved.refresh_token
  });
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const token = await safeJson(res);
  if (!res.ok) throw new Error(token?.error_description || token?.error || 'Spotify token refresh failed');
  return saveSpotifyToken(token);
}

async function ensureValidSpotifyToken() {
  const saved = readSpotifyToken();
  if (!saved?.access_token) throw new Error('Connect Spotify first.');
  if (saved.expiresAt && saved.expiresAt > Date.now() + 120000) {
    state.spotifyToken = saved.access_token;
    return saved;
  }
  if (!state.refreshingToken) {
    state.refreshingToken = refreshSpotifyToken().finally(() => { state.refreshingToken = null; });
  }
  return state.refreshingToken;
}

function establishSpotifySession() {
  const saved = readSpotifyToken();
  if (!saved?.access_token) return;
  state.spotifyToken = saved.access_token;
  setSpotifyConnected(true);
  ensureWebPlayer().catch(err => console.warn('Spotify web player unavailable', err));
  startPlaybackPolling();
  if (state.availableLists.length) preMatchSpotifyForLists(state.availableLists);
}

async function handleSpotifyRedirect() {
  const code = new URLSearchParams(location.search).get('code');
  const saved = readSpotifyToken();
  if (saved && !code) {
    try {
      await ensureValidSpotifyToken();
      establishSpotifySession();
    } catch (err) {
      console.warn('Could not refresh saved Spotify token', err);
      sessionStorage.removeItem('spotifyToken');
      setSpotifyConnected(false);
    }
  }
  if (!code) return;

  try {
    const clientId = getSpotifyClientId();
    const verifier = sessionStorage.getItem('spotifyVerifier');
    const body = new URLSearchParams({
      client_id: clientId,
      grant_type: 'authorization_code',
      code,
      redirect_uri: location.origin + location.pathname,
      code_verifier: verifier
    });
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    const token = await res.json();
    if (!res.ok) throw new Error(token.error_description || token.error || 'Spotify auth failed');
    saveSpotifyToken(token);
    establishSpotifySession();
    history.replaceState({}, '', location.origin + location.pathname);
    const pending = JSON.parse(sessionStorage.getItem('pendingPlay') || 'null');
    sessionStorage.removeItem('pendingPlay');
    if (pending?.url) {
      await loadTracklist(pending.url, pending.title);
      playCurrentDay();
    } else {
      setStatus('Spotify connected. Load a day, then click “Play day in Spotify”.');
    }
  } catch (err) {
    setStatus(err.message, true);
  }
}

async function ensureWebPlayer() {
  if (!state.spotifyToken) throw new Error('Connect Spotify first.');
  if (state.webDeviceId) return state.webDeviceId;
  if (!window.Spotify) await spotifySdkReady;
  if (!window.Spotify?.Player) throw new Error('Spotify Web Playback SDK is not available in this browser.');

  return new Promise((resolve, reject) => {
    if (state.webPlayer) return resolve(state.webDeviceId);
    const player = new Spotify.Player({
      name: 'Študent naj bo!',
      getOAuthToken: cb => ensureValidSpotifyToken()
        .then(token => cb(token.access_token))
        .catch(err => {
          console.warn('Could not refresh token for Spotify player', err);
          cb(state.spotifyToken);
        }),
      volume: 0.8
    });
    state.webPlayer = player;
    player.addListener('ready', ({ device_id }) => {
      state.webDeviceId = device_id;
      spotifyApi('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [device_id], play: false }) })
        .catch(err => console.warn('Could not transfer playback to web player', err))
        .finally(() => resolve(device_id));
    });
    player.addListener('not_ready', ({ device_id }) => {
      if (state.webDeviceId === device_id) state.webDeviceId = null;
    });
    player.addListener('initialization_error', ({ message }) => reject(new Error(message)));
    player.addListener('authentication_error', ({ message }) => reject(new Error(message)));
    player.addListener('account_error', ({ message }) => reject(new Error(message)));
    player.addListener('playback_error', ({ message }) => console.warn('Spotify playback error', message));
    player.addListener('player_state_changed', sdkState => handleSdkPlayerState(sdkState));
    player.connect().then(ok => {
      if (!ok) reject(new Error('Could not connect Spotify web player.'));
    });
  });
}

async function getPlaybackDeviceId() {
  try { return await ensureWebPlayer(); }
  catch (err) {
    console.warn('Using existing Spotify device instead of web player:', err);
    const playback = await spotifyApi('/me/player').catch(() => null);
    return playback?.device?.id || null;
  }
}

async function spotifyApi(path, options = {}) {
  await ensureValidSpotifyToken();
  const res = await fetch('https://api.spotify.com/v1' + path, {
    ...options,
    headers: {
      Authorization: 'Bearer ' + state.spotifyToken,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  let data = await safeJson(res);
  if (res.status === 401) {
    await refreshSpotifyToken();
    const retry = await fetch('https://api.spotify.com/v1' + path, {
      ...options,
      headers: {
        Authorization: 'Bearer ' + state.spotifyToken,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
    data = await safeJson(retry);
    if (!retry.ok) throw new Error(data?.error?.message || data?.message || `Spotify API failed (${retry.status})`);
    return data;
  }
  if (!res.ok) throw new Error(data?.error?.message || data?.message || `Spotify API failed (${res.status})`);
  return data;
}

async function safeJson(res) {
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); }
  catch { return { message: text }; }
}

async function findSpotifyTrack(track) {
  const cached = getCachedSpotifyMatch(track);
  if (cached !== undefined) return cached;

  // Spotify search will happily return a vaguely related track when the real one
  // is missing. Search several candidates, then verify artist/title similarity and
  // skip uncertain matches instead of playing wrong songs.
  const searchArtist = spotifySearchArtist(track.artist);
  const searchTitle = spotifySearchTitle(track.title);
  const queries = uniqueStrings([
    `artist:${quoteSpotifyQuery(searchArtist)} track:${quoteSpotifyQuery(searchTitle)}`,
    `artist:${quoteSpotifyQuery(track.artist)} track:${quoteSpotifyQuery(track.title)}`,
    `${searchArtist} ${searchTitle}`,
    `${track.artist} ${track.title}`
  ]);

  const seen = new Set();
  const candidates = [];
  for (const q of queries) {
    const result = await spotifyApi('/search?' + new URLSearchParams({ type: 'track', limit: '10', q }));
    for (const item of result.tracks.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        candidates.push(item);
      }
    }
  }

  let best = null;
  for (const item of candidates) {
    const score = spotifyMatchScore(track, item);
    if (!best || score.total > best.score.total) best = { item, score };
  }

  // Both sides must be plausible. This intentionally prefers missing/skipped
  // tracks over false positives.
  if (best && best.score.title >= 0.62 && best.score.artist >= 0.48 && best.score.total >= 0.60) {
    setCachedSpotifyMatch(track, best.item);
    return best.item;
  }
  setCachedSpotifyMatch(track, null);
  return null;
}

function getCachedSpotifyMatch(track) {
  const cache = readSpotifyCache();
  const hit = cache[spotifyCacheKey(track)];
  if (!hit) return undefined;
  return hit.missing ? null : hit.track;
}

function setCachedSpotifyMatch(track, spotifyTrack) {
  const cache = readSpotifyCache();
  cache[spotifyCacheKey(track)] = spotifyTrack ? {
    at: Date.now(),
    track: {
      id: spotifyTrack.id,
      uri: spotifyTrack.uri,
      name: spotifyTrack.name,
      duration_ms: spotifyTrack.duration_ms,
      artists: spotifyTrack.artists?.map(a => ({ id: a.id, name: a.name })) || [],
      external_urls: spotifyTrack.external_urls || {}
    }
  } : { at: Date.now(), missing: true };
  writeSpotifyCache(cache);
}

function spotifyCacheKey(track) {
  return `${normaliseForMatch(track.artist)}---${normaliseForMatch(track.title)}`;
}

function readSpotifyCache() {
  try { return JSON.parse(localStorage.getItem(SPOTIFY_CACHE_KEY) || '{}'); }
  catch { return {}; }
}

function writeSpotifyCache(cache) {
  // Keep localStorage bounded: retain most recent 1000 entries.
  const entries = Object.entries(cache).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 1000);
  localStorage.setItem(SPOTIFY_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
}

function startPlaybackPolling() {
  if (state.playbackTimer) clearInterval(state.playbackTimer);
  updateNowPlaying();
  state.playbackTimer = setInterval(updateNowPlaying, 5000);
}

async function updateNowPlaying() {
  if (!state.spotifyToken) return;
  try {
    const res = await fetch('https://api.spotify.com/v1/me/player', {
      headers: { Authorization: 'Bearer ' + state.spotifyToken }
    });
    if (res.status === 204 || res.status === 202) return handleNoCurrentPlayback();
    const data = await safeJson(res);
    if (!res.ok || !data?.item) return handleNoCurrentPlayback();
    renderNowPlaying(data);
    enforceAppQueue(data);
  } catch (err) {
    console.warn('Could not update now playing', err);
  }
}

function renderNowPlaying(playback) {
  const box = $('nowPlaying');
  document.querySelectorAll('#tracks li.playing').forEach(li => {
    li.classList.remove('playing');
    const btn = li.querySelector('.trackPlay');
    if (btn) {
      btn.textContent = '▶';
      btn.title = 'Play this track in Spotify';
      btn.setAttribute('aria-label', 'Play this track in Spotify');
    }
  });
  if (!playback?.item) {
    state.currentPlayback = null;
    updateDayPlayIndicators(null);
    box.classList.add('hidden');
    return;
  }

  state.currentPlayback = playback;
  const item = playback.item;
  const source = getQueueSource();
  const artists = item.artists?.map(a => a.name).join(', ') || '';
  const image = item.album?.images?.at(-1)?.url || item.album?.images?.[0]?.url || '';
  const progress = item.duration_ms ? Math.min(100, (playback.progress_ms || 0) / item.duration_ms * 100) : 0;
  box.classList.remove('hidden');
  box.innerHTML = `
    ${image ? `<img src="${escapeHtml(image)}" alt="">` : '<div></div>'}
    <div>
      <div class="nowLabel">${playback.is_playing ? 'Now playing' : 'Paused on Spotify'}</div>
      <div class="nowTitle">${escapeHtml(item.name)}</div>
      <div class="nowArtist">${escapeHtml(artists)}</div>
      ${source ? `<div class="nowSource">Queue from: ${escapeHtml(source.title)}</div>` : ''}
      <div class="nowBar"><span style="width:${progress}%"></span></div>
    </div>
    <div class="nowActions">
      <button id="spotifyPrev" title="Previous track" aria-label="Previous track">⏮</button>
      <button id="spotifyPlayPause" title="${playback.is_playing ? 'Pause' : 'Play'}" aria-label="${playback.is_playing ? 'Pause' : 'Play'}">${playback.is_playing ? '⏸' : '▶'}</button>
      <button id="spotifyNext" title="Next track" aria-label="Next track">⏭</button>
      ${source ? '<button id="goQueueSource">Go to list</button>' : ''}
    </div>`;

  $('spotifyPrev')?.addEventListener('click', () => spotifyTransport('previous', playback.device?.id));
  $('spotifyPlayPause')?.addEventListener('click', () => spotifyPlayPause(playback));
  $('spotifyNext')?.addEventListener('click', () => spotifyTransport('next', playback.device?.id));
  $('goQueueSource')?.addEventListener('click', () => loadTracklist(source.url, source.title));
  const row = document.querySelector(`#tracks li[data-spotify-uri="${CSS.escape(item.uri)}"]`);
  if (row) {
    row.classList.add('playing');
    const btn = row.querySelector('.trackPlay');
    if (btn) {
      btn.textContent = playback.is_playing ? '⏸' : '▶';
      btn.title = playback.is_playing ? 'Pause Spotify' : 'Resume Spotify';
      btn.setAttribute('aria-label', playback.is_playing ? 'Pause Spotify' : 'Resume Spotify');
    }
  }
  updateDayPlayIndicators(playback);
}

function updateDayPlayIndicators(playback) {
  const source = getQueueSource();
  const isPlaying = !!playback?.is_playing;
  document.querySelectorAll('.listPlay').forEach(btn => {
    if (btn.classList.contains('loading')) return;
    const active = isPlaying && source?.url === btn.dataset.url;
    btn.textContent = active ? '⏸' : '▶';
    btn.title = active ? 'Pause this Radio Študent day' : 'Load this day and play it through Spotify';
  });
  const main = $('playDay');
  if (!main.classList.contains('loading')) {
    const active = isPlaying && source?.url === state.currentUrl;
    main.textContent = active ? '⏸' : '▶';
    main.title = active ? 'Pause this Radio Študent day' : 'Play day';
  }
}

function activateSpotifyElement() {
  try { state.webPlayer?.activateElement?.(); }
  catch (err) { console.warn('Could not activate Spotify player element', err); }
}

function startAppQueue(sourceUrl, uris = []) {
  clearAppQueueTimer();
  state.appQueue = { sourceUrl, uris: [...uris], durations: {}, index: 0, startedAt: Date.now() };
}

function appendToAppQueue(uri, durationMs = 0) {
  if (!state.appQueue) startAppQueue(state.currentUrl, []);
  if (!state.appQueue.uris.includes(uri)) state.appQueue.uris.push(uri);
  if (durationMs) state.appQueue.durations[uri] = durationMs;
}

function clearAppQueueTimer() {
  if (state.appQueueTimer) clearTimeout(state.appQueueTimer);
  state.appQueueTimer = null;
}

function scheduleAppQueueAdvance(delayMs) {
  clearAppQueueTimer();
  if (!state.appQueue || !Number.isFinite(delayMs) || delayMs <= 0) return;
  state.appQueueTimer = setTimeout(() => advanceAppQueue().catch(err => console.warn('Could not auto-advance app queue', err)), Math.max(800, delayMs));
}

async function advanceAppQueue() {
  const queue = state.appQueue;
  if (!queue || state.enforcingQueue) return;
  const nextIndex = queue.index + 1;
  if (!queue.uris[nextIndex]) return;
  state.enforcingQueue = true;
  try {
    await playAppQueueIndex(nextIndex, state.webDeviceId);
    setPlaylistStatus(`Playing ${nextIndex + 1}/${queue.uris.length}`);
  } finally {
    state.enforcingQueue = false;
  }
}

function handleSdkPlayerState(sdkState) {
  const queue = state.appQueue;
  const current = sdkState?.track_window?.current_track;
  if (!queue || !current?.uri) return;
  const idx = queue.uris.indexOf(current.uri);
  if (idx < 0) return;
  queue.index = idx;
  if (!sdkState.paused) {
    const duration = sdkState.duration || queue.durations[current.uri] || 0;
    const remaining = duration ? duration - (sdkState.position || 0) + 900 : 0;
    scheduleAppQueueAdvance(remaining);
  } else {
    clearAppQueueTimer();
    const duration = sdkState.duration || queue.durations[current.uri] || 0;
    if (duration && duration - (sdkState.position || 0) < 1200) advanceAppQueue().catch(err => console.warn('Could not advance ended track', err));
  }
}

async function playAppQueueIndex(index, deviceId = state.webDeviceId) {
  if (!state.appQueue?.uris[index]) return;
  state.appQueue.index = index;
  const query = deviceId ? '?' + new URLSearchParams({ device_id: deviceId }) : '';
  await spotifyApi('/me/player/play' + query, {
    method: 'PUT',
    body: JSON.stringify({ uris: [state.appQueue.uris[index]] })
  });
  const duration = state.appQueue.durations[state.appQueue.uris[index]] || 0;
  if (duration) scheduleAppQueueAdvance(duration + 900);
  startPlaybackPolling();
}

async function handleNoCurrentPlayback() {
  renderNowPlaying(null);
  const queue = state.appQueue;
  if (!queue || state.enforcingQueue) return;
  const nextIndex = queue.index + 1;
  if (!queue.uris[nextIndex]) return;
  state.enforcingQueue = true;
  try {
    await playAppQueueIndex(nextIndex, state.webDeviceId);
    setPlaylistStatus(`Playing ${nextIndex + 1}/${queue.uris.length}`);
  } catch (err) {
    console.warn('Could not advance app queue after playback stopped', err);
  } finally {
    state.enforcingQueue = false;
  }
}

async function enforceAppQueue(playback) {
  const queue = state.appQueue;
  if (!queue || state.enforcingQueue || !playback?.item?.uri) return;
  const currentIndex = queue.uris.indexOf(playback.item.uri);
  if (currentIndex >= 0) {
    queue.index = currentIndex;
    const remainingMs = (playback.item.duration_ms || 0) - (playback.progress_ms || 0);
    if (!playback.is_playing && remainingMs >= 0 && remainingMs < 5000 && queue.uris[currentIndex + 1]) {
      state.enforcingQueue = true;
      try {
        await playAppQueueIndex(currentIndex + 1, playback.device?.id || state.webDeviceId);
        setPlaylistStatus(`Playing ${currentIndex + 2}/${queue.uris.length}`);
      } catch (err) {
        console.warn('Could not advance app queue', err);
      } finally {
        state.enforcingQueue = false;
      }
    }
    return;
  }
  const nextIndex = queue.index + 1;
  if (queue.uris[nextIndex]) {
    state.enforcingQueue = true;
    try {
      await playAppQueueIndex(nextIndex, playback.device?.id || state.webDeviceId);
      setPlaylistStatus(`Playing ${nextIndex + 1}/${queue.uris.length}`);
    } catch (err) {
      console.warn('Could not enforce app queue', err);
    } finally {
      state.enforcingQueue = false;
    }
  }
}

async function replacePlaybackKeepingCurrentTrack(uris, deviceId) {
  try {
    const playback = await spotifyApi('/me/player').catch(() => null);
    const currentUri = playback?.item?.uri;
    const offset = Math.max(0, uris.indexOf(currentUri));
    const query = deviceId ? '?' + new URLSearchParams({ device_id: deviceId }) : '';
    await spotifyApi('/me/player/play' + query, {
      method: 'PUT',
      body: JSON.stringify({
        uris: uris.slice(0, 100),
        offset: { position: offset < 0 ? 0 : offset },
        position_ms: playback?.progress_ms || 0
      })
    });
    startPlaybackPolling();
  } catch (err) {
    console.warn('Could not replace Spotify playback queue', err);
  }
}

async function spotifyTransport(action, deviceId) {
  try {
    if (state.appQueue && (action === 'next' || action === 'previous')) {
      const delta = action === 'next' ? 1 : -1;
      const nextIndex = Math.max(0, Math.min(state.appQueue.uris.length - 1, state.appQueue.index + delta));
      await playAppQueueIndex(nextIndex, deviceId || state.webDeviceId);
      setTimeout(updateNowPlaying, 500);
      return;
    }
    const query = deviceId ? '?' + new URLSearchParams({ device_id: deviceId }) : '';
    await spotifyApi(`/me/player/${action}${query}`, { method: 'POST' });
    setTimeout(updateNowPlaying, 700);
  } catch (err) {
    setStatus(friendlySpotifyError(err), true);
  }
}

async function spotifyPlayPause(playback) {
  activateSpotifyElement();
  try {
    const deviceId = playback.device?.id;
    const query = deviceId ? '?' + new URLSearchParams({ device_id: deviceId }) : '';
    if (playback.is_playing) {
      await spotifyApi(`/me/player/pause${query}`, { method: 'PUT' });
    } else {
      try {
        // First try a normal resume. Some Spotify devices reject this with
        // "Restriction violated", so fall back to explicitly starting the current track.
        await spotifyApi(`/me/player/play${query}`, { method: 'PUT' });
      } catch (resumeErr) {
        if (!/restriction violated/i.test(resumeErr.message) || !playback.item?.uri) throw resumeErr;
        await spotifyApi(`/me/player/play${query}`, {
          method: 'PUT',
          body: JSON.stringify({ uris: [playback.item.uri], position_ms: playback.progress_ms || 0 })
        });
      }
    }
    setTimeout(updateNowPlaying, 500);
  } catch (err) {
    setStatus(friendlySpotifyError(err), true);
  }
}

function friendlySpotifyError(err) {
  if (/restriction violated/i.test(err.message)) {
    return 'Spotify would not allow that player command on the current device/context. Try opening Spotify on this device, then press play there once.';
  }
  return err.message;
}

async function matchCurrentDay({ indicatorEl = null } = {}) {
  if (!state.tracks.length) throw new Error('Load a Radio Študent day first.');
  setPlaylistStatus(`Matching 0/${state.tracks.length}`);
  const uris = [];
  for (let i = 0; i < state.tracks.length; i++) {
    const t = state.tracks[i];
    if (indicatorEl) indicatorEl.title = `Searching ${i + 1}/${state.tracks.length}: ${t.artist} — ${t.title}`;
    setPlaylistStatus(`Matching ${i + 1}/${state.tracks.length}`);
    setPlaylistProgress(i, state.tracks.length);
    const match = await findSpotifyTrack(t);
    if (match) {
      t.spotifyUri = match.uri;
      t.spotifyName = match.name;
      t.spotifyDurationMs = match.duration_ms;
      t.spotifyArtists = match.artists?.map(a => a.name).join(', ');
      uris.push(match.uri);
    } else {
      t.spotifyMissing = true;
      console.warn('No confident Spotify match:', t);
    }
    await new Promise(r => setTimeout(r, 80));
  }
  setPlaylistProgress(state.tracks.length, state.tracks.length);
  renderTracks();
  if (!uris.length) throw new Error('Spotify did not match any tracks.');
  setPlaylistStatus(`Matched ${uris.length}/${state.tracks.length}`);
  return uris;
}

async function createSpotifyPlaylist(uris) {
  const playlist = await spotifyApi('/me/playlists', {
    method: 'POST',
    body: JSON.stringify({
      name: state.currentTitle || 'Radio Študent tracklist',
      public: false,
      description: 'Generated from ' + state.currentUrl
    })
  });
  for (let i = 0; i < uris.length; i += 100) {
    await spotifyApi('/playlists/' + playlist.id + '/items', {
      method: 'POST',
      body: JSON.stringify({ uris: uris.slice(i, i + 100) })
    });
  }
  return playlist;
}

async function matchTracksOnly(button) {
  const originalText = button?.textContent;
  try {
    if (!state.spotifyToken) return connectSpotify();
    if (button) {
      button.disabled = true;
      button.textContent = 'Matching…';
    }
    const uris = await matchCurrentDay({ indicatorEl: button });
    setPlaylistStatus(`Matched ${uris.length}/${state.tracks.length}`);
  } catch (err) {
    setPlaylistStatus(err.message, true);
  } finally {
    clearPlaylistProgress();
    if (button) {
      button.disabled = !state.tracks.length;
      button.textContent = originalText || 'Match tracks';
      button.title = 'Match tracks';
    }
  }
}

async function createPlaylistFromCurrentDay(button) {
  const originalText = button?.textContent;
  try {
    if (!state.spotifyToken) return connectSpotify();
    if (button) {
      button.disabled = true;
      button.textContent = 'Saving…';
    }
    const uris = await matchCurrentDay({ indicatorEl: button });
    setPlaylistStatus('Creating playlist…');
    const playlist = await createSpotifyPlaylist(uris);
    rememberSavedPlaylist(playlist, uris.length);
    setPlaylistStatusLink(`Saved ${uris.length}/${state.tracks.length}`, playlist.external_urls.spotify, 'Open in Spotify ↗');
  } catch (err) {
    setPlaylistStatus(err.message, true);
  } finally {
    clearPlaylistProgress();
    if (button) {
      button.disabled = !state.tracks.length;
      button.textContent = originalText || 'Save playlist';
      button.title = 'Save playlist';
    }
  }
}

function readSavedPlaylists() {
  try { return JSON.parse(localStorage.getItem(SAVED_PLAYLISTS_KEY) || '{}'); }
  catch { return {}; }
}

function rememberSavedPlaylist(playlist, trackCount) {
  const saved = readSavedPlaylists();
  saved[state.currentUrl] = { id: playlist.id, name: playlist.name || state.currentTitle, url: playlist.external_urls?.spotify, trackCount, at: Date.now() };
  const entries = Object.entries(saved).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 100);
  localStorage.setItem(SAVED_PLAYLISTS_KEY, JSON.stringify(Object.fromEntries(entries)));
}

async function transferCurrentDayToQobuz(button) {
  // Soundiiz reads playlists from the user's Spotify library, so the day must
  // exist there first. If it already does, open Soundiiz straight from the click
  // (a real user gesture, so popup blockers allow it). Otherwise save it first
  // and offer a link: opening a tab after async work gets blocked, and a tab
  // opened up front leaves this page in the background where browsers throttle it.
  const saved = readSavedPlaylists()[state.currentUrl];
  if (saved) {
    window.open(SOUNDIIZ_SPOTIFY_TO_QOBUZ, '_blank', 'noreferrer');
    setPlaylistStatus(`In Soundiiz, pick “${saved.name}” (${saved.trackCount} tracks)`);
    return;
  }
  const originalText = button?.textContent;
  try {
    if (!state.spotifyToken) return connectSpotify();
    if (button) {
      button.disabled = true;
      button.textContent = 'Saving…';
    }
    const uris = await matchCurrentDay({ indicatorEl: button });
    setPlaylistStatus('Creating Spotify playlist…');
    const playlist = await createSpotifyPlaylist(uris);
    rememberSavedPlaylist(playlist, uris.length);
    const name = playlist.name || state.currentTitle;
    setPlaylistStatusLink(`Saved “${name}” to Spotify (${uris.length} tracks)`, SOUNDIIZ_SPOTIFY_TO_QOBUZ, 'Transfer in Soundiiz ↗');
  } catch (err) {
    setPlaylistStatus(err.message, true);
  } finally {
    clearPlaylistProgress();
    if (button) {
      button.disabled = !state.tracks.length;
      button.textContent = originalText || '→ Qobuz';
    }
  }
}

function rememberQueueSource() {
  if (!state.currentUrl) return;
  localStorage.setItem(QUEUE_SOURCE_KEY, JSON.stringify({ url: state.currentUrl, title: state.currentTitle, at: Date.now() }));
}

function getQueueSource() {
  try { return JSON.parse(localStorage.getItem(QUEUE_SOURCE_KEY) || 'null'); }
  catch { return null; }
}

function spotifySearchArtist(artist) {
  return artist.replace(/^(.+),\s*the$/i, 'The $1').trim();
}

function spotifySearchTitle(title) {
  return title
    .replace(/\([^)]*(studijska verzija|demo|radio edit|remastered|live|v živo)[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueStrings(values) {
  return [...new Set(values.filter(Boolean))];
}

function spotifyMatchScore(wanted, item) {
  const wantedTitle = normaliseForMatch(wanted.title);
  const gotTitle = normaliseForMatch(item.name);
  const wantedArtist = normaliseForMatch(spotifySearchArtist(wanted.artist));
  const gotArtists = item.artists.map(a => normaliseForMatch(a.name)).join(' ');

  const title = Math.max(similarity(wantedTitle, gotTitle), containmentScore(wantedTitle, gotTitle));
  const artist = Math.max(similarity(wantedArtist, gotArtists), containmentScore(wantedArtist, gotArtists));
  return { title, artist, total: title * 0.68 + artist * 0.32 };
}

function quoteSpotifyQuery(value) {
  return '"' + value.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim() + '"';
}

function normaliseForMatch(value) {
  return value
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\b(feat|ft|featuring|prod|produced by|edit|remix|radio edit|original mix)\b\.?/g, ' ')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function containmentScore(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length >= 5 && b.includes(a)) return Math.min(0.98, a.length / b.length + 0.25);
  if (b.length >= 5 && a.includes(b)) return Math.min(0.98, b.length / a.length + 0.25);
  const aTokens = new Set(a.split(' ').filter(x => x.length > 2));
  const bTokens = new Set(b.split(' ').filter(x => x.length > 2));
  if (!aTokens.size || !bTokens.size) return 0;
  const overlap = [...aTokens].filter(x => bTokens.has(x)).length;
  return overlap / Math.max(aTokens.size, bTokens.size);
}

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  return max ? 1 - levenshtein(a, b) / max : 0;
}

function levenshtein(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

async function playSingleTrack(track) {
  activateSpotifyElement();
  try {
    if (!state.spotifyToken) {
      sessionStorage.setItem('pendingPlay', JSON.stringify({ url: state.currentUrl, title: state.currentTitle }));
      return connectSpotify();
    }
    setPlaylistStatus(`Finding track…`);
    const match = await findSpotifyTrack(track);
    if (!match) throw new Error('Spotify did not confidently match this track.');
    track.spotifyUri = match.uri;
    state.appQueue = null;
    renderTracks();
    rememberQueueSource();
    const deviceId = await getPlaybackDeviceId();
    const query = deviceId ? '?' + new URLSearchParams({ device_id: deviceId }) : '';
    await spotifyApi('/me/player/play' + query, { method: 'PUT', body: JSON.stringify({ uris: [match.uri] }) });
    startPlaybackPolling();
    setPlaylistStatus('Playing');
  } catch (err) {
    setPlaylistStatus(err.message, true);
  }
}

async function playCurrentDay(indicatorEl = null) {
  activateSpotifyElement();
  const originalIndicatorText = indicatorEl?.textContent;
  try {
    if (!state.tracks.length) return setStatus('Load a Radio Študent day first.', true);
    if (!state.spotifyToken) {
      sessionStorage.setItem('pendingPlay', JSON.stringify({ url: state.currentUrl, title: state.currentTitle }));
      return connectSpotify();
    }

    $('playDay').disabled = true;
    if (indicatorEl) {
      indicatorEl.disabled = true;
      indicatorEl.textContent = '…';
      indicatorEl.classList.add('loading');
    } else {
      $('playDay').textContent = '…';
    }
    rememberQueueSource();
    state.appQueue = null;
    clearAppQueueTimer();
    const deviceId = await getPlaybackDeviceId();
    const query = deviceId ? '?' + new URLSearchParams({ device_id: deviceId }) : '';

    // Use Spotify's `uris` playback context for the whole day. This is the only
    // reliable way to replace whatever was previously queued; the Web API does
    // not provide a true "clear queue" operation. Background pre-matching keeps
    // this fast in normal use.
    const uris = await matchCurrentDay({ indicatorEl });
    await spotifyApi('/me/player/play' + query, {
      method: 'PUT',
      body: JSON.stringify({ uris: uris.slice(0, 100) })
    });
    startPlaybackPolling();
    setPlaylistStatus(`Playing ${uris.length}/${state.tracks.length}`);
  } catch (err) {
    setPlaylistStatus(err.message, true);
  } finally {
    clearPlaylistProgress();
    $('playDay').disabled = !state.tracks.length;
    $('playDay').textContent = '▶';
    $('playDay').title = 'Play day';
    if (indicatorEl) {
      indicatorEl.disabled = false;
      indicatorEl.textContent = originalIndicatorText || '▶';
      indicatorEl.title = 'Load this day and play it through Spotify';
      indicatorEl.classList.remove('loading');
    }
  }
}

function randomString(length) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  crypto.getRandomValues(new Uint8Array(length));
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), x => chars[x % chars.length]).join('');
}
async function sha256Base64Url(input) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function copyTracks() {
  await navigator.clipboard.writeText(state.tracks.map(t => `${t.artist} - ${t.title}`).join('\n'));
  setStatus('Copied tracklist to clipboard.');
}
function escapeHtml(s) { return s.replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
