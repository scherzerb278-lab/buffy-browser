// Real YouTube pages rendered from youtube.com's own data.
//
// The YouTube app cannot be framed (X-Frame-Options) or mirrored (its SPA
// assumes it owns the host root), so this module reads the same pages the site
// serves and renders them inside the browser shell. Search, watch, Shorts and
// channel pages all use live YouTube data; playback uses YouTube's official
// embed, which is the real YouTube player.

const YT = 'https://www.youtube.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
const CACHE_TTL = 10 * 60 * 1000;
const SHORTS_TTL = 30 * 60 * 1000;

const cache = new Map();

function cached(key, ttl, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  if (value && typeof value.then === 'function') value.catch(() => cache.delete(key));
  if (cache.size > 80) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) cache.delete(oldest[0]);
  }
  return value;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Link to a YouTube page inside the browser shell's proxy. */
function ytLink(pathAndQuery) {
  return '/p/https://www.youtube.com' + pathAndQuery;
}

function videoLink(id) {
  return ytLink(`/watch?v=${encodeURIComponent(id)}`);
}

function shortLink(id) {
  return ytLink(`/shorts/${encodeURIComponent(id)}`);
}

/* ----------------------------------------------------------------- fetching */

async function fetchInitial(pathAndQuery) {
  const response = await fetch(YT + pathAndQuery, {
    headers: {
      'user-agent': UA,
      'accept-language': 'en-US,en;q=0.9',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      cookie: 'PREF=hl=en&gl=US; SOCS=CAI',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`YouTube returned ${response.status}`);
  const html = await response.text();
  const match = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!match) throw new Error('YouTube sent a page without data');
  return JSON.parse(match[1]);
}

async function oembed(id) {
  try {
    const response = await fetch(
      `${YT}/oembed?url=${encodeURIComponent(`${YT}/watch?v=${id}`)}&format=json`,
      { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(5000) }
    );
    if (!response.ok) return null;
    const data = await response.json();
    return { title: String(data.title || ''), author: String(data.author_name || '') };
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------- extraction */

function collect(node, key, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collect(item, key, out);
    return out;
  }
  for (const name of Object.keys(node)) {
    if (name === key) out.push(node[name]);
    else collect(node[name], key, out);
  }
  return out;
}

function findFirst(node, key) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findFirst(item, key);
      if (found) return found;
    }
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(node, key) && node[key]) return node[key];
  for (const name of Object.keys(node)) {
    const found = findFirst(node[name], key);
    if (found) return found;
  }
  return null;
}

function textOf(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (value.simpleText) return value.simpleText;
  if (value.content) return value.content;
  if (Array.isArray(value.runs)) return value.runs.map((run) => run.text || '').join('');
  if (Array.isArray(value)) return value.map(textOf).join('');
  return '';
}

function thumbFor(id) {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

function videoFromRenderer(renderer) {
  if (!renderer || !renderer.videoId) return null;
  const id = renderer.videoId;
  const badge = textOf(renderer.badges?.[0]?.metadataBadgeRenderer?.label || renderer.badges?.[0]?.metadataBadgeRenderer?.style);
  return {
    id,
    title: textOf(renderer.title) || 'Untitled video',
    channel: textOf(renderer.ownerText || renderer.longBylineText || renderer.shortBylineText),
    channelPath: renderer.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || '',
    views: textOf(renderer.viewCountText || renderer.shortViewCountText),
    published: textOf(renderer.publishedTimeText),
    duration: textOf(renderer.lengthText),
    badge,
    live: /live/i.test(badge) || renderer.isLive === true,
    thumb: renderer.thumbnail?.thumbnails?.slice(-1)[0]?.url || thumbFor(id),
  };
}

function videoFromLockup(lockup) {
  if (!lockup) return null;
  if (lockup.contentType && !/VIDEO/.test(lockup.contentType)) return null;
  const meta = lockup.metadata?.lockupMetadataViewModel;
  const sources = lockup.contentImage?.thumbnailViewModel?.image?.sources || [];
  const thumb = sources.slice(-1)[0]?.url || '';
  const id = lockup.contentId || (thumb.match(/\/vi\/([\w-]{11})\//) || [])[1] || '';
  if (!id) return null;
  const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || [];
  const parts = rows.flatMap((row) => (row.metadataParts || []).map((part) => part.text?.content).filter(Boolean));
  const badge = (lockup.contentImage?.thumbnailViewModel?.overlays || [])
    .flatMap((overlay) => overlay.thumbnailBottomOverlayViewModel?.badges || [])
    .map((item) => item.thumbnailBadgeViewModel?.text)
    .filter(Boolean)[0] || '';
  return {
    id,
    title: meta?.title?.content || 'Untitled video',
    channel: parts[0] || '',
    channelPath: '',
    views: parts.find((part) => /views?|watching|streamed/i.test(part)) || parts[1] || '',
    published: parts.find((part) => /ago|premiere|streamed/i.test(part)) || '',
    duration: badge,
    badge: '',
    live: /live/i.test(badge),
    thumb: thumb || thumbFor(id),
  };
}

function videoFromCompact(renderer) {
  if (!renderer || !renderer.videoId) return null;
  const id = renderer.videoId;
  return {
    id,
    title: textOf(renderer.title) || 'Untitled video',
    channel: textOf(renderer.longBylineText || renderer.shortBylineText),
    channelPath: renderer.longBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || '',
    views: textOf(renderer.viewCountText),
    published: textOf(renderer.publishedTimeText),
    duration: textOf(renderer.lengthText),
    badge: '',
    live: false,
    thumb: renderer.thumbnail?.thumbnails?.slice(-1)[0]?.url || thumbFor(id),
  };
}

function videosFrom(data) {
  const out = [];
  const seen = new Set();
  const add = (video) => {
    if (!video || !video.id || seen.has(video.id)) return;
    seen.add(video.id);
    out.push(video);
  };
  for (const renderer of collect(data, 'videoRenderer')) add(videoFromRenderer(renderer));
  for (const renderer of collect(data, 'lockupViewModel')) add(videoFromLockup(renderer));
  for (const renderer of collect(data, 'compactVideoRenderer')) add(videoFromCompact(renderer));
  return out;
}

function shortFrom(renderer) {
  if (!renderer) return null;
  const wrapper = renderer.shortsLockupViewModel || renderer.reelItemRenderer || renderer;
  const endpoint = wrapper.onTap?.innertubeCommand?.reelWatchEndpoint
    || wrapper.navigationEndpoint?.reelWatchEndpoint
    || wrapper.reelWatchEndpoint;
  const id = wrapper.videoId
    || endpoint?.videoId
    || (wrapper.entityId || '').split('-').slice(-1)[0]
    || (wrapper.accessibilityText || '').match(/\b([\w-]{11})\b/)?.[1];
  if (!id || id.length !== 11) return null;
  const accessible = wrapper.accessibilityText || '';
  const parsed = /^(.*?),\s*([\d.,]+[KMB]?\s+views?)\s*-\s*play Short$/i.exec(accessible);
  const overlay = wrapper.overlayMetadata || {};
  return {
    id,
    title: (parsed ? parsed[1] : overlay.primaryText?.content || wrapper.headline?.simpleText || accessible.replace(/\s*-\s*play Short$/i, '')) || 'Short',
    views: parsed ? parsed[2] : overlay.secondaryText?.content || '',
    thumb: endpoint?.thumbnail?.thumbnails?.slice(-1)[0]?.url || wrapper.thumbnail?.thumbnails?.slice(-1)[0]?.url || `https://i.ytimg.com/vi/${id}/frame0.jpg`,
  };
}

function shortsFrom(data) {
  const out = [];
  const seen = new Set();
  for (const renderer of collect(data, 'shortsLockupViewModel')) {
    const short = shortFrom(renderer);
    if (!short || seen.has(short.id)) continue;
    seen.add(short.id);
    out.push(short);
  }
  return out;
}

function channelsFrom(data) {
  return collect(data, 'channelRenderer').map((renderer) => ({
    title: textOf(renderer.title),
    handle: textOf(renderer.subscriberCountText),
    subscribers: textOf(renderer.subscriberCountText),
    videos: textOf(renderer.videoCountText),
    description: textOf(renderer.descriptionSnippet),
    avatar: renderer.thumbnail?.thumbnails?.slice(-1)[0]?.url || '',
    path: renderer.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl
      || (renderer.channelId ? `/channel/${renderer.channelId}` : ''),
  })).filter((channel) => channel.title);
}

function searchData(data) {
  return {
    videos: videosFrom(data),
    channels: channelsFrom(data),
    shorts: shortsFrom(data),
  };
}

function metaFromWatch(data, id) {
  const primary = findFirst(data, 'videoPrimaryInfoRenderer');
  const secondary = findFirst(data, 'videoSecondaryInfoRenderer');
  const owner = secondary?.owner?.videoOwnerRenderer;
  const description = textOf(secondary?.attributedDescription || secondary?.description);
  const likeMatch = JSON.stringify(data).match(/"likeCountIfNotMember":"?([\d,]+)"?/);
  return {
    title: textOf(primary?.title) || '',
    views: textOf(primary?.viewCount?.videoViewCountRenderer?.viewCount) || '',
    date: textOf(primary?.dateText) || '',
    likes: likeMatch ? Number(likeMatch[1].replace(/,/g, '')).toLocaleString('en-US') : '',
    channel: textOf(owner?.title) || '',
    channelPath: owner?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl
      || owner?.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl
      || '',
    subscribers: textOf(owner?.subscriberCountText) || '',
    avatar: owner?.thumbnail?.thumbnails?.slice(-1)[0]?.url || '',
    description,
    related: videosFrom(data).filter((video) => video.id !== id),
    shorts: shortsFrom(data),
  };
}

function channelMeta(data) {
  const meta = findFirst(data, 'channelMetadataRenderer') || {};
  const subscriber = textOf(findFirst(data, 'subscriberCountText'));
  const videos = videosFrom(data);
  return {
    title: meta.title || '',
    description: meta.description || '',
    avatar: meta.avatar?.thumbnails?.slice(-1)[0]?.url || '',
    handle: meta.vanityChannelUrl ? new URL(meta.vanityChannelUrl).pathname : '',
    subscribers: subscriber,
    videos,
    shorts: shortsFrom(data),
  };
}

/* ------------------------------------------------------------------- layout */

const STYLES = `
  * { box-sizing: border-box; }
  html { color-scheme: dark; }
  body {
    margin: 0; background: #0f0f0f; color: #f1f1f1;
    font-family: Roboto, "Helvetica Neue", Arial, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 14px; line-height: 1.45;
  }
  a { color: inherit; text-decoration: none; }
  a:hover { color: #fff; }
  img { display: block; }
  .top {
    position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 14px;
    padding: 8px 18px; background: rgba(15,15,15,.96); backdrop-filter: blur(14px);
    border-bottom: 1px solid rgba(255,255,255,.08);
  }
  .logo { display: inline-flex; align-items: center; gap: 6px; font-weight: 700; font-size: 19px; letter-spacing: -.6px; flex: none; }
  .logo svg { width: 32px; height: 22px; }
  .search { flex: 1; max-width: 620px; margin: 0 auto; display: flex; min-width: 0; }
  .search input {
    flex: 1; min-width: 0; height: 38px; padding: 0 16px; color: #f1f1f1;
    background: #121212; border: 1px solid #303030; border-right: 0; border-radius: 20px 0 0 20px;
    font: inherit; outline: none;
  }
  .search input:focus { border-color: #3ea6ff; box-shadow: inset 0 0 0 1px #3ea6ff; }
  .search button {
    width: 60px; height: 38px; border: 1px solid #303030; border-radius: 0 20px 20px 0;
    background: #222; color: #fff; cursor: pointer; display: grid; place-items: center;
  }
  .search button:hover { background: #303030; }
  .top .home { flex: none; font-size: 12px; color: #aaa; }
  .chips {
    display: flex; gap: 10px; overflow-x: auto; padding: 12px 18px 4px; scrollbar-width: none;
  }
  .chips::-webkit-scrollbar { display: none; }
  .chip {
    flex: none; padding: 7px 13px; border-radius: 9px; background: #272727; color: #f1f1f1;
    font-size: 12.5px; white-space: nowrap;
  }
  .chip:hover { background: #3f3f3f; }
  .wrap { max-width: 1680px; margin: 0 auto; padding: 18px 22px 60px; }
  .section { margin: 0 0 34px; }
  .section-head { display: flex; align-items: baseline; gap: 12px; margin: 0 0 14px; }
  .section-head h2 { font-size: 19px; margin: 0; letter-spacing: -.3px; }
  .section-head a { font-size: 12.5px; color: #3ea6ff; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(255px, 1fr)); gap: 22px 16px; }
  .card { min-width: 0; }
  .thumb { position: relative; aspect-ratio: 16 / 9; border-radius: 11px; overflow: hidden; background: #222; }
  .thumb img { width: 100%; height: 100%; object-fit: cover; }
  .duration {
    position: absolute; right: 6px; bottom: 6px; padding: 2px 4px; border-radius: 4px;
    background: rgba(0,0,0,.82); font-size: 11px; font-weight: 600; letter-spacing: .2px;
  }
  .livebadge { position: absolute; left: 6px; top: 6px; padding: 2px 6px; border-radius: 4px; background: #c00; font-size: 10.5px; font-weight: 700; }
  .card h3 { margin: 9px 0 4px; font-size: 14px; font-weight: 600; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .meta { color: #aaa; font-size: 12.5px; }
  .meta a:hover { color: #ddd; }
  .rows { display: flex; flex-direction: column; gap: 13px; }
  .row { display: flex; gap: 12px; min-width: 0; }
  .row .thumb { width: 168px; flex: none; border-radius: 9px; }
  .row .body { min-width: 0; padding-top: 2px; }
  .row h3 { margin: 0 0 4px; font-size: 14px; font-weight: 600; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .short-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 16px 12px; }
  .short { min-width: 0; }
  .short .thumb { aspect-ratio: 9 / 16; border-radius: 11px; }
  .short h3 { margin: 8px 0 2px; font-size: 13px; font-weight: 600; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .channel-row { display: flex; align-items: center; gap: 14px; padding: 12px 0; border-bottom: 1px solid rgba(255,255,255,.07); }
  .channel-row img { width: 58px; height: 58px; border-radius: 50%; object-fit: cover; background: #333; }
  .channel-row h3 { margin: 0; font-size: 15px; }
  .channel-row p { margin: 3px 0 0; font-size: 12px; color: #aaa; }
  .channel-row .go { margin-left: auto; padding: 7px 14px; border-radius: 18px; background: #272727; font-size: 12px; }
  .channel-row .go:hover { background: #3f3f3f; }
  .page-title { margin: 4px 0 18px; font-size: 22px; letter-spacing: -.4px; }
  .page-title span { color: #aaa; font-size: 14px; font-weight: 400; margin-left: 8px; }
  .watch { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 26px; align-items: start; }
  .player { position: relative; width: 100%; aspect-ratio: 16 / 9; background: #000; border-radius: 12px; overflow: hidden; box-shadow: 0 14px 46px -24px rgba(0,0,0,.9); }
  .player iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
  .watch h1 { margin: 14px 0 7px; font-size: 19px; line-height: 1.32; letter-spacing: -.2px; }
  .watch .sub { color: #aaa; font-size: 12.5px; display: flex; flex-wrap: wrap; gap: 6px 12px; }
  .watch .stats { margin-left: auto; display: flex; gap: 14px; color: #aaa; font-size: 12.5px; }
  .channel-line { display: flex; align-items: center; gap: 11px; margin: 16px 0 10px; padding: 10px 0; border-top: 1px solid rgba(255,255,255,.08); border-bottom: 1px solid rgba(255,255,255,.08); }
  .channel-line img { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; background: #333; }
  .channel-line strong { font-size: 14px; display: block; }
  .channel-line span { font-size: 11.5px; color: #aaa; }
  .channel-line .visit { margin-left: auto; padding: 7px 14px; border-radius: 18px; background: #272727; font-size: 12px; }
  .channel-line .visit:hover { background: #3f3f3f; }
  details.desc { background: #1c1c1c; border-radius: 10px; padding: 11px 13px; font-size: 12.8px; color: #ddd; }
  details.desc summary { cursor: pointer; color: #f1f1f1; font-weight: 600; list-style: none; font-size: 12.5px; }
  details.desc summary::-webkit-details-marker { display: none; }
  details.desc summary::after { content: " … more"; color: #aaa; font-weight: 400; }
  details.desc[open] summary::after { content: " less"; }
  details.desc p { white-space: pre-wrap; margin: 10px 0 0; line-height: 1.55; }
  .side h2 { margin: 0 0 12px; font-size: 15px; }
  .side .rows { gap: 10px; }
  .side .row .thumb { width: 158px; }
  .side .row h3 { font-size: 12.8px; }
  .side .row .meta { font-size: 11.5px; }
  .shorts-stage { display: flex; justify-content: center; padding: 18px 0 26px; }
  .shorts-player { width: min(420px, 100%); }
  .shorts-frame { position: relative; height: min(calc(100dvh - 210px), 760px); aspect-ratio: 9 / 16; width: auto; max-width: 100%; margin: 0 auto; background: #000; border-radius: 16px; overflow: hidden; box-shadow: 0 20px 60px -25px rgba(0,0,0,.9); }
  .shorts-frame iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
  .shorts-info { padding: 12px 2px 0; }
  .shorts-info h1 { margin: 0 0 4px; font-size: 15px; }
  .shorts-info p { margin: 0; color: #aaa; font-size: 12px; }
  .shorts-nav { display: flex; justify-content: center; align-items: center; gap: 8px; margin: 12px 0 2px; }
  .shorts-nav a { padding: 8px 14px; border-radius: 18px; background: #272727; font-size: 12px; }
  .shorts-nav a:hover { background: #3f3f3f; }
  .channel-hero { display: flex; align-items: center; gap: 20px; margin-bottom: 22px; }
  .channel-hero img { width: 104px; height: 104px; border-radius: 50%; object-fit: cover; background: #333; flex: none; }
  .channel-hero h1 { margin: 0; font-size: 24px; letter-spacing: -.5px; }
  .channel-hero .handle { margin: 4px 0 8px; color: #aaa; font-size: 12.5px; }
  .channel-hero p { margin: 0; color: #ccc; font-size: 12.5px; max-width: 720px; white-space: pre-wrap; }
  .channel-hero .stats { margin-top: 8px; color: #aaa; font-size: 12px; }
  .section-title { margin: 26px 0 12px; font-size: 17px; }
  .empty { padding: 42px 20px; text-align: center; color: #aaa; background: #181818; border-radius: 12px; }
  .empty strong { display: block; color: #f1f1f1; font-size: 16px; margin-bottom: 6px; }
  .note { margin: 16px 0; padding: 11px 14px; border-radius: 9px; background: #1c1c1c; color: #bbb; font-size: 12px; }
  .note a { color: #3ea6ff; }
  @media (max-width: 1050px) {
    .watch { grid-template-columns: 1fr; }
    .side .row .thumb { width: 168px; }
    .side .rows { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 18px 14px; }
  }
  @media (max-width: 640px) {
    .top { padding: 7px 10px; gap: 8px; }
    .top .home { display: none; }
    .logo { font-size: 16px; }
    .logo svg { width: 27px; height: 19px; }
    .search input { height: 35px; padding: 0 11px; }
    .search button { width: 44px; height: 35px; }
    .wrap { padding: 12px 12px 46px; }
    .chips { padding: 9px 12px 2px; gap: 7px; }
    .chip { padding: 6px 10px; font-size: 11.5px; }
    .grid { grid-template-columns: 1fr 1fr; gap: 16px 10px; }
    .grid .card h3 { font-size: 12.5px; }
    .grid .meta { font-size: 11px; }
    .row .thumb { width: 144px; }
    .row h3 { font-size: 12.8px; }
    .short-grid { grid-template-columns: 1fr 1fr; gap: 14px 9px; }
    .channel-hero { gap: 12px; align-items: flex-start; }
    .channel-hero img { width: 66px; height: 66px; }
    .channel-hero h1 { font-size: 18px; }
    .watch h1 { font-size: 16px; }
    .watch .stats { margin-left: 0; width: 100%; }
    .side .rows { grid-template-columns: 1fr; }
  }
`;

const CHIPS = [
  ['All', '/'],
  ['Music', '/results?search_query=music'],
  ['Gaming', '/results?search_query=gaming'],
  ['Movies', '/results?search_query=movie+trailers'],
  ['News', '/results?search_query=news'],
  ['Sports', '/results?search_query=sports'],
  ['Learning', '/results?search_query=learning'],
  ['Podcasts', '/results?search_query=podcasts'],
];

function logo() {
  return `<a class="logo" href="${ytLink('/')}" aria-label="YouTube home">
    <svg viewBox="0 0 32 22" aria-hidden="true"><rect width="32" height="22" rx="6" fill="#ff0033"/><path d="M13 6.2 22 11l-9 4.8V6.2Z" fill="#fff"/></svg>
    <span>YouTube</span></a>`;
}

function searchBar(value = '') {
  return `<form class="search" action="${ytLink('/results')}" method="get" role="search">
    <input type="search" name="search_query" value="${esc(value)}" placeholder="Search" aria-label="Search YouTube" autocomplete="off" spellcheck="false" />
    <button type="submit" aria-label="Search">&#128269;</button>
  </form>`;
}

function layout({ title, body, query = '', chips = true }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${STYLES}</style></head><body>
<header class="top">${logo()}${searchBar(query)}<a class="home" href="${ytLink('/')}">Home</a></header>
${chips ? `<nav class="chips" aria-label="Browse">${CHIPS.map(([label, path]) => `<a class="chip" href="${ytLink(path)}">${esc(label)}</a>`).join('')}</nav>` : ''}
<main class="wrap">${body}</main>
</body></html>`;
}

function videoCard(video) {
  return `<article class="card">
    <a href="${videoLink(video.id)}" aria-label="${esc(video.title)}">
      <div class="thumb">
        <img src="${esc(video.thumb)}" alt="" loading="lazy" />
        ${video.live ? '<span class="livebadge">LIVE</span>' : video.duration ? `<span class="duration">${esc(video.duration)}</span>` : ''}
      </div>
      <h3>${esc(video.title)}</h3>
      <div class="meta">${esc(video.channel)}${video.views ? ` · ${esc(video.views)}` : ''}${video.published ? ` · ${esc(video.published)}` : ''}</div>
    </a>
  </article>`;
}

function videoRow(video) {
  return `<article class="row">
    <a class="thumb" href="${videoLink(video.id)}" aria-label="${esc(video.title)}">
      <img src="${esc(video.thumb)}" alt="" loading="lazy" />
      ${video.duration ? `<span class="duration">${esc(video.duration)}</span>` : ''}
    </a>
    <div class="body">
      <a href="${videoLink(video.id)}"><h3>${esc(video.title)}</h3>
      <div class="meta">${esc(video.channel)}</div>
      <div class="meta">${esc(video.views)}${video.published ? ` · ${esc(video.published)}` : ''}</div></a>
    </div>
  </article>`;
}

function shortCard(short) {
  return `<article class="short">
    <a href="${shortLink(short.id)}" aria-label="${esc(short.title)}">
      <div class="thumb"><img src="${esc(short.thumb)}" alt="" loading="lazy" /></div>
      <h3>${esc(short.title)}</h3>
      <div class="meta">${esc(short.views)}</div>
    </a>
  </article>`;
}

function shelf(title, path, videos, kind = 'grid') {
  if (!videos.length) return '';
  return `<section class="section">
    <div class="section-head"><h2>${esc(title)}</h2>${path ? `<a href="${ytLink(path)}">View all</a>` : ''}</div>
    <div class="${kind === 'rows' ? 'rows' : 'grid'}">${videos.map(kind === 'rows' ? videoRow : videoCard).join('')}</div>
  </section>`;
}

function shortsShelf(title, shorts) {
  if (!shorts.length) return '';
  return `<section class="section">
    <div class="section-head"><h2>${esc(title)}</h2><a href="${ytLink('/shorts')}">View all</a></div>
    <div class="short-grid">${shorts.slice(0, 12).map(shortCard).join('')}</div>
  </section>`;
}

function errorBlock(message) {
  return `<div class="empty"><strong>YouTube didn't answer</strong>${esc(message)}<br /><br /><a href="${ytLink('/')}" style="color:#3ea6ff">Try the homepage again</a></div>`;
}

/* -------------------------------------------------------------------- pages */

const HOME_SHELVES = [
  { title: 'Trending on YouTube', query: 'trending videos', path: '/results?search_query=trending+videos' },
  { title: 'Music', query: 'music', path: '/results?search_query=music' },
  { title: 'Gaming', query: 'gaming', path: '/results?search_query=gaming' },
  { title: 'Movies & trailers', query: 'movie trailers', path: '/results?search_query=movie+trailers' },
  { title: 'News & politics', query: 'news', path: '/results?search_query=news' },
  { title: 'Learning', query: 'documentary', path: '/results?search_query=documentary' },
];

async function searchResults(query) {
  return cached(`search:${query.toLowerCase()}`, CACHE_TTL, async () => {
    const data = await fetchInitial(`/results?search_query=${encodeURIComponent(query)}`);
    return searchData(data);
  });
}

async function shortsFeed() {
  return cached('shorts:feed', SHORTS_TTL, async () => {
    const data = await fetchInitial('/results?search_query=%23shorts');
    return shortsFrom(data);
  });
}

async function renderHome(res) {
  const results = await Promise.allSettled(HOME_SHELVES.slice(0, 4).map((shelfItem) => searchResults(shelfItem.query)));
  const shorts = await shortsFeed().catch(() => []);
  const sections = HOME_SHELVES.slice(0, 4).map((shelfItem, index) => {
    const result = results[index];
    const videos = result.status === 'fulfilled' ? result.value.videos.slice(0, 12) : [];
    return shelf(shelfItem.title, shelfItem.path, videos);
  }).filter(Boolean);
  if (!sections.length) {
    sendPage(res, layout({ title: 'YouTube', body: errorBlock('The homepage feed is unavailable right now.') }));
    return;
  }
  const body = `${sections[0]}${shorts.length ? shortsShelf('Shorts', shorts) : ''}${sections.slice(1).join('')}`;
  sendPage(res, layout({ title: 'YouTube', body }));
}

async function renderSearch(res, query) {
  if (!query.trim()) return renderHome(res);
  let data;
  try {
    data = await searchResults(query);
  } catch (error) {
    sendPage(res, layout({ title: `${query} - YouTube`, query, body: errorBlock(error.message) }));
    return;
  }
  const channels = data.channels.slice(0, 4);
  const body = `
    ${channels.length ? `<section class="section"><div class="section-head"><h2>Channels</h2></div>${channels.map((channel) => `
      <article class="channel-row">
        <img src="${esc(channel.avatar || '')}" alt="" loading="lazy" />
        <div><h3>${esc(channel.title)}</h3><p>${esc(channel.handle)}${channel.description ? ` · ${esc(channel.description)}` : ''}</p></div>
        ${channel.path ? `<a class="go" href="${ytLink(channel.path)}">View channel</a>` : ''}
      </article>`).join('')}</section>` : ''}
    ${shelf(`Results for “${query}”`, '', data.videos, 'rows')}
    ${shortsShelf('Shorts', data.shorts)}
    ${!data.videos.length && !data.channels.length ? `<div class="empty"><strong>No results</strong>YouTube returned nothing for this search.</div>` : ''}
  `;
  sendPage(res, layout({ title: `${query} - YouTube`, query, body }));
}

async function renderWatch(res, id) {
  let data = null;
  try {
    data = await cached(`watch:${id}`, CACHE_TTL, async () => {
      const initial = await fetchInitial(`/watch?v=${encodeURIComponent(id)}`);
      return metaFromWatch(initial, id);
    });
  } catch {
    data = null;
  }
  const fallback = data && data.title ? null : await oembed(id);
  const title = data?.title || fallback?.title || 'YouTube video';
  const channel = data?.channel || fallback?.author || '';
  const meta = data || { related: [], shorts: [] };
  const body = `
    <div class="watch">
      <div>
        <div class="player">
          <iframe src="https://www.youtube.com/embed/${encodeURIComponent(id)}?autoplay=1&playsinline=1&rel=0&modestbranding=1"
            title="${esc(title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
            allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
        </div>
        <h1>${esc(title)}</h1>
        <div class="sub">
          <span>${esc(meta.views || '')}${meta.date ? ` · ${esc(meta.date)}` : ''}</span>
          <span class="stats">${meta.likes ? `<span>👍 ${esc(meta.likes)}</span>` : ''}<span>via YouTube</span></span>
        </div>
        ${channel ? `<div class="channel-line">
          ${meta.avatar ? `<img src="${esc(meta.avatar)}" alt="" loading="lazy" />` : '<img alt="" />'}
          <div><strong>${esc(channel)}</strong>${meta.subscribers ? `<span>${esc(meta.subscribers)}</span>` : ''}</div>
          ${meta.channelPath ? `<a class="visit" href="${ytLink(meta.channelPath)}">Channel</a>` : ''}
        </div>` : ''}
        ${meta.description ? `<details class="desc"><summary>Description</summary><p>${esc(meta.description)}</p></details>` : ''}
        ${!data ? `<p class="note">YouTube's page details were unavailable, so this player is shown from YouTube's official embed.</p>` : ''}
        <p class="note">Playback uses YouTube's official player. If it says “Video unavailable”, the uploader has disabled embedded playback; pick another video from “Up next”.</p>
      </div>
      <aside class="side">
        ${meta.related?.length ? `<h2>Up next</h2><div class="rows">${meta.related.slice(0, 12).map(videoRow).join('')}</div>` : ''}
        ${meta.shorts?.length ? `<h2 style="margin-top:22px">Shorts</h2><div class="short-grid">${meta.shorts.slice(0, 6).map(shortCard).join('')}</div>` : ''}
      </aside>
    </div>`;
  sendPage(res, layout({ title: `${title} - YouTube`, body, chips: false }));
}

async function renderShorts(res, id) {
  let feed = [];
  try {
    feed = await shortsFeed();
  } catch {
    feed = [];
  }
  if (!id) {
    const body = `<h1 class="page-title">Shorts</h1>
      ${feed.length ? `<div class="short-grid">${feed.map(shortCard).join('')}</div>` : '<div class="empty"><strong>No Shorts available</strong>YouTube returned an empty Shorts feed.</div>'}`;
    sendPage(res, layout({ title: 'Shorts - YouTube', body }));
    return;
  }
  const current = feed.find((short) => short.id === id) || { id, title: 'YouTube Short', views: '', thumb: '' };
  const data = await oembed(id).catch(() => null);
  const title = data?.title || current.title;
  const author = data?.author || '';
  const index = feed.findIndex((short) => short.id === id);
  const prev = index > 0 ? feed[index - 1] : feed[feed.length - 1];
  const next = index >= 0 && index < feed.length - 1 ? feed[index + 1] : feed[0];
  const body = `
    <div class="shorts-stage"><div class="shorts-player">
      <div class="shorts-frame">
        <iframe src="https://www.youtube.com/embed/${encodeURIComponent(id)}?autoplay=1&playsinline=1&rel=0&modestbranding=1"
          title="${esc(title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
          allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
      </div>
      <div class="shorts-info"><h1>${esc(title)}</h1><p>${esc(author)}${current.views ? ` · ${esc(current.views)}` : ''}</p></div>
      <div class="shorts-nav">
        ${prev ? `<a href="${shortLink(prev.id)}">◀ Previous</a>` : ''}
        <a href="${ytLink('/shorts')}">All Shorts</a>
        ${next ? `<a href="${shortLink(next.id)}">Next ▶</a>` : ''}
      </div>
    </div></div>
    ${feed.length > 1 ? `<section class="section"><div class="section-head"><h2>More Shorts</h2></div><div class="short-grid">${feed.filter((short) => short.id !== id).slice(0, 12).map(shortCard).join('')}</div></section>` : ''}
  `;
  sendPage(res, layout({ title: `${title} - Shorts`, body, chips: false }));
}

async function renderChannel(res, pathAndQuery) {
  let meta;
  try {
    meta = await cached(`channel:${pathAndQuery}`, CACHE_TTL, async () => {
      const initial = await fetchInitial(pathAndQuery);
      return channelMeta(initial);
    });
  } catch (error) {
    sendPage(res, layout({ title: 'Channel - YouTube', body: errorBlock(error.message) }));
    return;
  }
  const videos = meta.videos.slice(0, 48);
  const body = `
    <header class="channel-hero">
      ${meta.avatar ? `<img src="${esc(meta.avatar)}" alt="" />` : '<img alt="" />'}
      <div>
        <h1>${esc(meta.title || 'YouTube channel')}</h1>
        ${meta.handle ? `<div class="handle">${esc(meta.handle)}</div>` : ''}
        <div class="stats">${[meta.subscribers, `${meta.videos.length} videos`].filter(Boolean).join(' · ')}</div>
        ${meta.description ? `<p>${esc(meta.description.slice(0, 420))}${meta.description.length > 420 ? '…' : ''}</p>` : ''}
      </div>
    </header>
    ${meta.shorts.length ? shortsShelf('Shorts', meta.shorts) : ''}
    ${videos.length ? `<section class="section"><div class="section-head"><h2>Videos</h2></div><div class="grid">${videos.map(videoCard).join('')}</div></section>` : '<div class="empty"><strong>No videos here</strong>This channel has no public uploads in the mirror.</div>'}
  `;
  sendPage(res, layout({ title: `${meta.title} - YouTube`, body, chips: false }));
}

async function renderPlaylist(res, listId) {
  let data;
  try {
    data = await cached(`playlist:${listId}`, CACHE_TTL, async () => {
      const initial = await fetchInitial(`/playlist?list=${encodeURIComponent(listId)}`);
      return { videos: videosFrom(initial), title: textOf(findFirst(initial, 'playlistHeaderRenderer')?.title) };
    });
  } catch (error) {
    sendPage(res, layout({ title: 'Playlist - YouTube', body: errorBlock(error.message) }));
    return;
  }
  const body = `<h1 class="page-title">${esc(data.title || 'YouTube playlist')}<span>${data.videos.length} videos</span></h1>
    ${data.videos.length ? `<div class="rows">${data.videos.map(videoRow).join('')}</div>` : '<div class="empty"><strong>Empty playlist</strong></div>'}`;
  sendPage(res, layout({ title: `${data.title || 'Playlist'} - YouTube`, body, chips: false }));
}

function sendPage(res, html) {
  const output = Buffer.from(html);
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': output.length,
    'cache-control': 'no-store',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-content-type-options': 'nosniff',
    'content-security-policy': [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      "img-src https: data:",
      'frame-src https://www.youtube.com https://www.youtube-nocookie.com https://consent.youtube.com',
      "base-uri 'none'",
      "form-action 'self'",
    ].join('; '),
  });
  res.end(output);
}

/* ------------------------------------------------------------------ routing */

function youtubeId(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const match = raw.match(/(?:shorts\/|youtu\.be\/|[?&]v=|\/live\/|\/embed\/)([\w-]{11})/) || raw.match(/^([\w-]{11})$/);
  return match ? match[1] : '';
}

export async function handleYoutube(req, res, target) {
  const host = target.hostname.toLowerCase().replace(/^www\./, '');
  if (!['youtube.com', 'm.youtube.com', 'youtu.be'].includes(host)) return false;
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET', 'content-type': 'text/plain; charset=utf-8' });
    res.end('YouTube pages only accept GET requests.');
    return true;
  }

  try {
    if (host === 'youtu.be') {
      const id = youtubeId(target.pathname.split('/').filter(Boolean)[0] || '');
      if (id) {
        await renderWatch(res, id);
        return true;
      }
      await renderHome(res);
      return true;
    }

    const path = target.pathname.replace(/\/+$/, '') || '/';
    const parts = path.split('/').filter(Boolean);

    if (path === '/' || path === '/feed' || path.startsWith('/feed/')) {
      await renderHome(res);
      return true;
    }
    if (parts[0] === 'watch') {
      const id = youtubeId(target.searchParams.get('v') || target.searchParams.get('url') || '');
      if (id) {
        await renderWatch(res, id);
        return true;
      }
      const pasted = `${target.searchParams.get('v') || ''} ${target.searchParams.get('url') || ''}`.trim();
      const fromPaste = youtubeId(pasted);
      if (fromPaste) {
        await renderWatch(res, fromPaste);
        return true;
      }
      await renderHome(res);
      return true;
    }
    if (parts[0] === 'results') {
      await renderSearch(res, target.searchParams.get('search_query') || '');
      return true;
    }
    if (parts[0] === 'shorts') {
      const id = /^[\w-]{11}$/.test(parts[1] || '') ? parts[1] : youtubeId(target.searchParams.get('v') || '');
      await renderShorts(res, id);
      return true;
    }
    if (['live', 'embed', 'v', 'e'].includes(parts[0]) && /^[\w-]{11}$/.test(parts[1] || '')) {
      await renderWatch(res, parts[1]);
      return true;
    }
    if (parts[0] === 'playlist') {
      const list = target.searchParams.get('list') || '';
      if (list) {
        await renderPlaylist(res, list);
        return true;
      }
      await renderHome(res);
      return true;
    }
    if (parts[0]?.startsWith('@') || ['channel', 'c', 'user'].includes(parts[0])) {
      await renderChannel(res, path + (target.search ? target.search : ''));
      return true;
    }

    // Anything else is a part of YouTube the mirror doesn't render.
    const body = `<div class="empty"><strong>This part of YouTube isn't available here</strong>
      The mirror can open home, search, videos, Shorts, playlists and channels.<br /><br />
      <a href="${ytLink('/')}" style="color:#3ea6ff">Go to the YouTube homepage</a></div>`;
    sendPage(res, layout({ title: 'YouTube', body }));
    return true;
  } catch (error) {
    sendPage(res, layout({ title: 'YouTube', body: errorBlock(error.message || 'Unknown error') }));
    return true;
  }
}
