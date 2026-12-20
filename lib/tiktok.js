// Real TikTok pages built from TikTok's own data and player.
//
// TikTok cannot be framed, and its web app is login/bot gated, so the shell
// reads TikTok's server-rendered video and profile data and renders it here.
// Videos play through TikTok's official embed, which is the real player.

const TT = 'https://www.tiktok.com';
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

const TT_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com']);
const VIDEO_TTL = 10 * 60 * 1000;
const FEED_TTL = 15 * 60 * 1000;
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

function link(path) {
  return '/p/https://www.tiktok.com' + path;
}

function profileLink(handle) {
  return link(`/@${encodeURIComponent(handle)}`);
}

function videoLink(id, handle = '') {
  return handle
    ? link(`/@${encodeURIComponent(handle)}/video/${id}`)
    : link(`/video/${id}`);
}

/* ----------------------------------------------------------------- fetching */

async function fetchText(url, userAgent, extra = {}) {
  const response = await fetch(url, {
    headers: {
      'user-agent': userAgent,
      'accept-language': 'en-US,en;q=0.9',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      ...extra,
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`TikTok returned ${response.status}`);
  return response.text();
}

function universalData(html) {
  const match = html.match(
    /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application\/json">([\s\S]*?)<\/script>/
  );
  if (!match) return null;
  try {
    return JSON.parse(match[1]).__DEFAULT_SCOPE__ || null;
  } catch {
    return null;
  }
}

async function resolveShort(url) {
  return cached(`short:${url}`, 6 * 60 * 60 * 1000, async () => {
    let current = url;
    try {
      for (let hop = 0; hop < 4; hop += 1) {
        const response = await fetch(current, {
          redirect: 'manual',
          headers: { 'user-agent': MOBILE_UA, accept: 'text/html,application/xhtml+xml' },
          signal: AbortSignal.timeout(6000),
        });
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location) {
          const next = new URL(location, current);
          if (!TT_HOSTS.has(next.hostname.toLowerCase())) return '';
          current = next.href;
          continue;
        }
        break;
      }
      return current;
    } catch {
      return '';
    }
  });
}

function videoIdFrom(value) {
  const match = String(value || '').match(/\/(?:video|photo)\/(\d{15,25})/);
  return match ? match[1] : '';
}

function handleFrom(value) {
  const match = String(value || '').match(/tiktok\.com\/@([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

function formatCount(value) {
  const count = Number(value);
  if (!Number.isFinite(count)) return '';
  if (count >= 1_000_000_000) return `${(count / 1_000_000_000).toFixed(count >= 100_000_000_000 ? 0 : 1)}B`;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 100_000_000 ? 0 : 1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}K`;
  return String(count);
}

function formatDate(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '';
  return new Date(value * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/* -------------------------------------------------------------- data shapes */

async function videoDetails(id, handle = '') {
  return cached(`video:${id}:${handle}`, VIDEO_TTL, async () => {
    const url = `${TT}/@${encodeURIComponent(handle || 'tiktok')}/video/${id}`;
    try {
      const html = await fetchText(url, MOBILE_UA);
      const scope = universalData(html);
      const detail = scope?.['webapp.reflow.video.detail'] || scope?.['webapp.video-detail'];
      if (!detail || detail.statusCode || !detail.itemInfo?.itemStruct) return null;
      const item = detail.itemInfo.itemStruct;
      return {
        id: item.id || id,
        desc: item.desc || '',
        createdAt: item.createTime || '',
        author: {
          handle: item.author?.uniqueId || handle,
          nickname: item.author?.nickname || item.author?.uniqueId || handle,
          avatar: item.author?.avatarLarger || item.author?.avatarMedium || '',
          verified: Boolean(item.author?.verified),
        },
        stats: {
          likes: item.stats?.diggCount,
          comments: item.stats?.commentCount,
          shares: item.stats?.shareCount,
          plays: item.stats?.playCount,
        },
        music: {
          title: item.music?.title || '',
          author: item.music?.authorName || '',
        },
        hashtags: (item.challenges || []).map((challenge) => challenge.title).filter(Boolean).slice(0, 8),
        cover: item.video?.cover || item.video?.originCover || '',
        duration: item.video?.duration,
        width: item.video?.width,
        height: item.video?.height,
      };
    } catch {
      return null;
    }
  });
}

async function profileDetails(handle) {
  return cached(`profile:${handle.toLowerCase()}`, VIDEO_TTL, async () => {
    try {
      const html = await fetchText(`${TT}/@${encodeURIComponent(handle)}`, MOBILE_UA);
      const scope = universalData(html);
      const info = scope?.['webapp.user-detail']?.userInfo;
      if (!info?.user) return null;
      return {
        handle: info.user.uniqueId || handle,
        nickname: info.user.nickname || handle,
        avatar: info.user.avatarLarger || info.user.avatarMedium || '',
        signature: info.user.signature || '',
        verified: Boolean(info.user.verified),
        privateAccount: Boolean(info.user.privateAccount),
        stats: {
          followers: info.stats?.followerCount,
          following: info.stats?.followingCount,
          likes: info.stats?.heartCount ?? info.stats?.heart,
          videos: info.stats?.videoCount,
        },
      };
    } catch {
      return null;
    }
  });
}

async function creatorVideos(handle) {
  return cached(`creator:${handle.toLowerCase()}`, FEED_TTL, async () => {
    try {
      const html = await fetchText(`${TT}/embed/@${encodeURIComponent(handle)}`, DESKTOP_UA);
      for (const match of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
        const source = match[1].trim();
        if (!source.startsWith('{') || !source.includes('"videoList"')) continue;
        let parsed;
        try {
          parsed = JSON.parse(source);
        } catch {
          continue;
        }
        const data = parsed?.source?.data || {};
        const entry = Object.entries(data).find(([key, value]) => key.startsWith('/embed/') && Array.isArray(value?.videoList));
        if (!entry) continue;
        return entry[1].videoList.map((video) => ({
          id: String(video.id || ''),
          desc: video.desc || '',
          cover: video.coverUrl || video.originCoverUrl || '',
          plays: video.playCount,
          handle: video.authorUniqueId || handle,
        })).filter((video) => video.id);
      }
      return [];
    } catch {
      return [];
    }
  });
}

/* -------------------------------------------------------------------- layout */

const STYLES = `
  * { box-sizing: border-box; }
  html { color-scheme: dark; }
  body {
    margin: 0; background: #000; color: #f1f1f2;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    font-size: 14px; line-height: 1.45;
  }
  a { color: inherit; text-decoration: none; }
  a:hover { color: #fff; }
  img { display: block; }
  .top {
    position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 14px;
    padding: 9px 18px; background: rgba(0,0,0,.94); backdrop-filter: blur(14px);
    border-bottom: 1px solid rgba(255,255,255,.1);
  }
  .logo { display: inline-flex; align-items: center; gap: 8px; font-weight: 800; font-size: 19px; letter-spacing: -.7px; flex: none; }
  .logo .mark {
    width: 27px; height: 27px; border-radius: 8px; display: grid; place-items: center;
    background: linear-gradient(135deg, #25f4ee, #fe2c55); color: #08080d; font-size: 15px; font-weight: 900;
  }
  .search { flex: 1; max-width: 560px; margin: 0 auto; display: flex; min-width: 0; }
  .search input {
    flex: 1; min-width: 0; height: 36px; padding: 0 14px; color: #f1f1f2;
    background: #121212; border: 1px solid #2f2f2f; border-right: 0; border-radius: 9px 0 0 9px;
    font: inherit; font-size: 13px; outline: none;
  }
  .search input:focus { border-color: #25f4ee; }
  .search button {
    width: 46px; height: 36px; border: 1px solid #2f2f2f; border-radius: 0 9px 9px 0;
    background: #1c1c1c; color: #fff; cursor: pointer; font-size: 15px;
  }
  .search button:hover { background: #2a2a2a; }
  .top .home { flex: none; font-size: 12.5px; color: #a8a8b3; }
  .wrap { max-width: 1280px; margin: 0 auto; padding: 22px 20px 64px; }
  .hero {
    display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px;
    padding: 34px 20px 30px; border-radius: 18px; margin-bottom: 30px;
    background:
      radial-gradient(700px 260px at 15% 0%, rgba(37,244,238,.16), transparent 65%),
      radial-gradient(700px 260px at 85% 10%, rgba(254,44,85,.17), transparent 65%),
      #101014;
    border: 1px solid rgba(255,255,255,.09);
  }
  .hero .big { width: 58px; height: 58px; border-radius: 16px; display: grid; place-items: center; font-size: 30px; font-weight: 900; color: #08080d; background: linear-gradient(135deg,#25f4ee,#fe2c55); }
  .hero h1 { margin: 2px 0 0; font-size: 27px; letter-spacing: -.9px; }
  .hero p { margin: 0; max-width: 540px; color: #b8b8c2; font-size: 13px; }
  .hero form { display: flex; gap: 7px; width: min(100%, 520px); margin-top: 8px; }
  .hero input {
    flex: 1; min-width: 0; height: 42px; padding: 0 14px; border-radius: 11px;
    border: 1px solid rgba(255,255,255,.18); background: rgba(0,0,0,.45); color: #fff; font: inherit; font-size: 13px;
  }
  .hero input:focus { outline: none; border-color: #25f4ee; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    height: 42px; padding: 0 17px; border: 0; border-radius: 11px; cursor: pointer;
    background: linear-gradient(135deg,#25f4ee,#fe2c55); color: #0b0b0f; font: inherit; font-size: 13px; font-weight: 800;
  }
  .btn:hover { filter: brightness(1.08); }
  .chips { display: flex; gap: 9px; overflow-x: auto; padding: 0 2px 18px; scrollbar-width: none; }
  .chips::-webkit-scrollbar { display: none; }
  .chip { flex: none; padding: 7px 12px; border-radius: 9px; background: #1b1b1f; font-size: 12px; color: #ddd; }
  .chip:hover { background: #2a2a30; }
  .section-head { display: flex; align-items: baseline; gap: 12px; margin: 0 0 14px; }
  .section-head h2 { margin: 0; font-size: 19px; letter-spacing: -.4px; }
  .section-head span { color: #8d8d99; font-size: 12px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 20px 12px; }
  .card { min-width: 0; }
  .cover { position: relative; aspect-ratio: 9 / 16; border-radius: 12px; overflow: hidden; background: #16161a; }
  .cover img { width: 100%; height: 100%; object-fit: cover; }
  .cover::after { content: ""; position: absolute; inset: auto 0 0; height: 38%; background: linear-gradient(transparent, rgba(0,0,0,.66)); pointer-events: none; }
  .plays { position: absolute; left: 7px; bottom: 7px; z-index: 1; display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; font-weight: 700; text-shadow: 0 1px 4px rgba(0,0,0,.7); }
  .plays::before { content: "▶"; font-size: 9px; }
  .card h3 { margin: 8px 0 2px; font-size: 12.5px; font-weight: 600; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .card .who { color: #8d8d99; font-size: 11px; }
  .watch { display: grid; grid-template-columns: minmax(0, 1fr) 410px; gap: 26px; align-items: start; }
  .stage { background: #08080b; border: 1px solid rgba(255,255,255,.1); border-radius: 16px; padding: 12px; }
  .frame { position: relative; margin: 0 auto; width: min(100%, 380px); aspect-ratio: 9 / 16; border-radius: 12px; overflow: hidden; background: #000; }
  .frame iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
  .panel { min-width: 0; }
  .author { display: flex; align-items: center; gap: 12px; }
  .author img { width: 52px; height: 52px; border-radius: 50%; object-fit: cover; background: #222; flex: none; }
  .author h1 { margin: 0; font-size: 17px; letter-spacing: -.3px; display: flex; align-items: center; gap: 6px; }
  .author .handle { color: #9a9aa6; font-size: 12.5px; margin-top: 1px; }
  .verified { display: inline-grid; place-items: center; width: 15px; height: 15px; border-radius: 50%; background: #20d5ec; color: #071014; font-size: 10px; font-weight: 900; flex: none; }
  .visit { margin-left: auto; padding: 8px 14px; border-radius: 9px; background: #fe2c55; color: #fff; font-size: 12px; font-weight: 700; flex: none; }
  .visit:hover { background: #ff4d6d; color: #fff; }
  .caption { margin: 16px 0 0; font-size: 14.5px; line-height: 1.5; white-space: pre-wrap; }
  .tag { color: #25f4ee; }
  .stats { display: flex; gap: 18px; flex-wrap: wrap; margin: 16px 0 0; padding: 13px 0; border-top: 1px solid rgba(255,255,255,.1); border-bottom: 1px solid rgba(255,255,255,.1); }
  .stat { display: flex; flex-direction: column; gap: 2px; }
  .stat b { font-size: 16px; }
  .stat span { color: #8d8d99; font-size: 11px; }
  .meta-line { margin: 12px 0 0; color: #b4b4bf; font-size: 12.5px; display: flex; gap: 8px; align-items: center; }
  .meta-line .music { color: #f1f1f2; }
  .note { margin: 16px 0 0; padding: 11px 13px; border-radius: 9px; background: #141419; color: #9a9aa6; font-size: 12px; }
  .profile-hero { display: flex; align-items: center; gap: 20px; margin-bottom: 26px; }
  .profile-hero img { width: 96px; height: 96px; border-radius: 50%; object-fit: cover; background: #222; flex: none; }
  .profile-hero h1 { margin: 0; font-size: 24px; letter-spacing: -.6px; display: flex; align-items: center; gap: 7px; }
  .profile-hero .handle { margin: 3px 0 8px; color: #9a9aa6; font-size: 13px; }
  .profile-hero p { margin: 0 0 8px; max-width: 640px; color: #d6d6dd; font-size: 13px; white-space: pre-wrap; }
  .profile-hero .stats { margin: 0; padding: 0; border: 0; gap: 22px; }
  .profile-hero .stat b { font-size: 15px; }
  .empty { padding: 40px 20px; text-align: center; color: #9a9aa6; background: #111116; border-radius: 13px; }
  .empty strong { display: block; color: #f1f1f2; font-size: 16px; margin-bottom: 6px; }
  @media (max-width: 950px) {
    .watch { grid-template-columns: 1fr; }
    .frame { width: min(100%, 360px); }
  }
  @media (max-width: 620px) {
    .top { padding: 7px 10px; gap: 8px; }
    .top .home { display: none; }
    .logo { font-size: 16px; }
    .logo .mark { width: 24px; height: 24px; border-radius: 7px; font-size: 13px; }
    .search input { height: 34px; padding: 0 10px; font-size: 12px; }
    .search button { height: 34px; width: 38px; }
    .wrap { padding: 14px 11px 48px; }
    .hero { padding: 24px 14px; border-radius: 15px; margin-bottom: 22px; }
    .hero h1 { font-size: 23px; }
    .grid { grid-template-columns: 1fr 1fr; gap: 16px 9px; }
    .card h3 { font-size: 11.5px; }
    .profile-hero { gap: 12px; align-items: flex-start; }
    .profile-hero img { width: 64px; height: 64px; }
    .profile-hero h1 { font-size: 18px; }
    .profile-hero .stats { gap: 14px; }
    .visit { padding: 7px 10px; font-size: 11px; }
  }
`;

function logo() {
  return `<a class="logo" href="${link('/')}" aria-label="TikTok home"><span class="mark">♪</span><span>TikTok</span></a>`;
}

function searchBar(value = '') {
  return `<form class="search" action="${link('/')}" method="get" role="search">
    <input type="search" name="v" value="${esc(value)}" placeholder="Paste a TikTok link, ID or @profile" aria-label="TikTok link, video ID or profile" autocomplete="off" spellcheck="false" />
    <button type="submit" aria-label="Open">→</button>
  </form>`;
}

function layout({ title, body, query = '', chips = '' }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${STYLES}</style></head><body>
<header class="top">${logo()}${searchBar(query)}<a class="home" href="${link('/')}">Home</a></header>
<main class="wrap">${chips}<h1 style="position:absolute;left:-9999px">TikTok</h1>${body}</main>
</body></html>`;
}

function videoCard(video) {
  return `<article class="card">
    <a href="${videoLink(video.id, video.handle)}" aria-label="${esc(video.desc || 'TikTok video')}">
      <div class="cover">
        ${video.cover ? `<img src="${esc(video.cover)}" alt="" loading="lazy" />` : ''}
        ${video.plays ? `<span class="plays">${formatCount(video.plays)}</span>` : ''}
      </div>
      <h3>${esc(video.desc || 'TikTok video')}</h3>
      <div class="who">@${esc(video.handle || '')}</div>
    </a>
  </article>`;
}

function errorBlock(message) {
  return `<div class="empty"><strong>TikTok didn't answer</strong>${esc(message)}<br /><br /><a href="${link('/')}" style="color:#25f4ee">Back to TikTok</a></div>`;
}

/* -------------------------------------------------------------------- pages */

const HOME_CREATORS = ['tiktok', 'nba', 'netflix', 'espn'];

async function renderHome(res, notice = '') {
  const lists = await Promise.all(HOME_CREATORS.map((handle) => creatorVideos(handle)));
  const feed = [];
  const seen = new Set();
  for (const list of lists) {
    for (const video of list.slice(0, 8)) {
      if (!video.id || seen.has(video.id)) continue;
      seen.add(video.id);
      feed.push(video);
    }
  }
  const creators = await Promise.all(HOME_CREATORS.map((handle) => profileDetails(handle)));
  const chips = `<nav class="chips" aria-label="TikTok creators">${creators.filter(Boolean).map((creator) => `<a class="chip" href="${profileLink(creator.handle)}">@${esc(creator.handle)}</a>`).join('')}</nav>`;
  const body = `
    <section class="hero">
      <div class="big">♪</div>
      <h1>TikTok</h1>
      <p>Watch real TikToks with their real captions, creators and stats. Paste a video link, a video ID or a profile below.</p>
      <form action="${link('/')}" method="get">
        <input name="v" type="text" placeholder="@profile, video link or ID" aria-label="TikTok profile, video link or ID" autocomplete="off" spellcheck="false" required />
        <button class="btn" type="submit">Open</button>
      </form>
      ${notice ? `<p class="note">${esc(notice)}</p>` : ''}
    </section>
    ${feed.length ? `<section><div class="section-head"><h2>Popular on TikTok</h2><span>real videos from public creators</span></div><div class="grid">${feed.slice(0, 24).map(videoCard).join('')}</div></section>` : `<div class="empty"><strong>Nothing to show</strong>TikTok's public feeds did not load. Paste a video link to watch it directly.</div>`}
    <p class="note">The personalised For You feed needs a TikTok sign-in and signatures the browser can't produce here. Public videos, profiles and playback all work.</p>`;
  sendPage(res, layout({ title: 'TikTok', body, chips }));
}

async function renderVideo(res, id, handle = '') {
  const details = await videoDetails(id, handle);
  const creator = details?.author.handle || handle;
  const [profile, more] = await Promise.all([
    creator ? profileDetails(creator) : null,
    creator ? creatorVideos(creator) : [],
  ]);
  const title = details?.desc?.split('\n')[0]?.slice(0, 90) || 'TikTok video';
  const tags = (details?.hashtags || []).map((tag) => `#${tag}`);
  const moreVideos = more.filter((video) => video.id !== id).slice(0, 8);
  const caption = details?.desc
    ? esc(details.desc).replace(/(^|\s)(#[\w]+)/g, '$1<span class="tag">$2</span>')
    : '';
  const body = `
    <div class="watch">
      <div class="stage">
        <div class="frame">
          <iframe src="https://www.tiktok.com/player/v1/${encodeURIComponent(id)}?embed_from=oembed&music_info=1&description=1&autoplay=1&muted=1"
            title="${esc(title)}" allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
        </div>
      </div>
      <aside class="panel">
        ${details ? `
        <div class="author">
          ${profile?.avatar || details.author.avatar ? `<img src="${esc(profile?.avatar || details.author.avatar)}" alt="" />` : '<img alt="" />'}
          <div>
            <h1>${esc(profile?.nickname || details.author.nickname)} ${profile?.verified || details.author.verified ? '<span class="verified" title="Verified">✓</span>' : ''}</h1>
            <div class="handle">@${esc(details.author.handle)}</div>
          </div>
          ${creator ? `<a class="visit" href="${profileLink(creator)}">Profile</a>` : ''}
        </div>
        ${caption ? `<p class="caption">${caption}</p>` : ''}
        <div class="stats">
          ${details.stats.likes != null ? `<div class="stat"><b>${formatCount(details.stats.likes)}</b><span>likes</span></div>` : ''}
          ${details.stats.comments != null ? `<div class="stat"><b>${formatCount(details.stats.comments)}</b><span>comments</span></div>` : ''}
          ${details.stats.shares != null ? `<div class="stat"><b>${formatCount(details.stats.shares)}</b><span>shares</span></div>` : ''}
          ${details.stats.plays != null ? `<div class="stat"><b>${formatCount(details.stats.plays)}</b><span>plays</span></div>` : ''}
        </div>
        <div class="meta-line">♪ <span class="music">${esc(details.music.title || 'original sound')}${details.music.author ? ` · ${esc(details.music.author)}` : ''}</span></div>
        ${details.createdAt ? `<div class="meta-line">${esc(formatDate(details.createdAt))}</div>` : ''}
        ${tags.length ? `<div class="meta-line" style="flex-wrap:wrap">${tags.map((tag) => `<span class="tag">${esc(tag)}</span>`).join(' ')}</div>` : ''}
        ` : `<div class="empty"><strong>TikTok video</strong>This video's details are private, deleted or region-locked. The player above is TikTok's official embed.</div>`}
      </aside>
    </div>
    ${moreVideos.length ? `<section style="margin-top:34px"><div class="section-head"><h2>More from @${esc(creator)}</h2><a href="${profileLink(creator)}" style="color:#25f4ee;font-size:12px">View profile</a></div><div class="grid">${moreVideos.map(videoCard).join('')}</div></section>` : ''}`;
  sendPage(res, layout({ title: `${title} - TikTok`, body }));
}

async function renderProfile(res, handle) {
  const [profile, videos] = await Promise.all([profileDetails(handle), creatorVideos(handle)]);
  if (!profile) {
    sendPage(res, layout({
      title: `@${handle} - TikTok`,
      body: `<div class="empty"><strong>Profile unavailable</strong>TikTok did not return @${esc(handle)}. Check the spelling, or paste a direct video link.</div>`,
    }));
    return;
  }
  const body = `
    <header class="profile-hero">
      ${profile.avatar ? `<img src="${esc(profile.avatar)}" alt="" />` : '<img alt="" />'}
      <div>
        <h1>${esc(profile.nickname)} ${profile.verified ? '<span class="verified" title="Verified">✓</span>' : ''}</h1>
        <div class="handle">@${esc(profile.handle)}</div>
        ${profile.signature ? `<p>${esc(profile.signature)}</p>` : ''}
        <div class="stats">
          <div class="stat"><b>${formatCount(profile.stats.followers)}</b><span>followers</span></div>
          <div class="stat"><b>${formatCount(profile.stats.following)}</b><span>following</span></div>
          <div class="stat"><b>${formatCount(profile.stats.likes)}</b><span>likes</span></div>
          <div class="stat"><b>${formatCount(profile.stats.videos)}</b><span>videos</span></div>
        </div>
      </div>
    </header>
    ${videos.length ? `<section><div class="section-head"><h2>Latest videos</h2><span>${videos.length} public posts</span></div><div class="grid">${videos.map(videoCard).join('')}</div></section>` : `<div class="empty"><strong>No public videos</strong>TikTok didn't expose this profile's posts. Paste a direct video link to watch one.</div>`}`;
  sendPage(res, layout({ title: `@${profile.handle} - TikTok`, body }));
}

/* ------------------------------------------------------------------ routing */

async function targetFromInput(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  if (value.startsWith('@')) return { type: 'profile', handle: value.slice(1) };
  if (/^\d{15,25}$/.test(value)) return { type: 'video', id: value, handle: '' };
  if (/^[\w.]{2,30}$/.test(value)) return { type: 'profile', handle: value };

  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!TT_HOSTS.has(host) && !tiktokShortHost(host)) return null;

  if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com' || /^\/t\//.test(url.pathname)) {
    const resolved = await resolveShort(url.href);
    if (!resolved) return null;
    const id = videoIdFrom(resolved);
    return id ? { type: 'video', id, handle: handleFrom(resolved) } : null;
  }
  const id = videoIdFrom(url.pathname);
  if (id) return { type: 'video', id, handle: handleFrom(url.pathname) };
  const handle = handleFrom(url.pathname);
  if (handle) return { type: 'profile', handle };
  return null;
}

function tiktokShortHost(host) {
  return host === 'vm.tiktok.com' || host === 'vt.tiktok.com';
}

function redirect(res, path) {
  res.writeHead(302, { location: path, 'cache-control': 'no-store' });
  res.end();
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
      'frame-src https://www.tiktok.com',
      "base-uri 'none'",
      "form-action 'self'",
    ].join('; '),
  });
  res.end(output);
}

export async function handleTiktok(req, res, target) {
  const host = target.hostname.toLowerCase();
  if (!TT_HOSTS.has(host)) return false;
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET', 'content-type': 'text/plain; charset=utf-8' });
    res.end('TikTok pages only accept GET requests.');
    return true;
  }

  try {
    if (tiktokShortHost(host) || /^\/t\//.test(target.pathname)) {
      const fromInput = await targetFromInput(target.href);
      if (fromInput?.type === 'video') {
        redirect(res, videoLink(fromInput.id, fromInput.handle));
        return true;
      }
      await renderHome(res, 'That short link could not be resolved. Paste the full TikTok link instead.');
      return true;
    }

    const path = target.pathname.replace(/\/+$/, '') || '/';
    const parts = path.split('/').filter(Boolean);
    const pasted = (target.searchParams.get('v') || target.searchParams.get('url') || '').trim();

    if (pasted) {
      const parsed = await targetFromInput(pasted);
      if (parsed?.type === 'video') {
        redirect(res, videoLink(parsed.id, parsed.handle));
        return true;
      }
      if (parsed?.type === 'profile') {
        redirect(res, profileLink(parsed.handle));
        return true;
      }
      await renderHome(res, 'That is not a TikTok link, video ID or profile. Try a full tiktok.com link, a raw video ID, or @username.');
      return true;
    }

    if (path === '/' || path === '/explore' || path === '/foryou') {
      await renderHome(res);
      return true;
    }

    const directId = (parts[0] === 'video' || parts[0] === 'photo' || parts[0] === 'embed' || parts[0] === 'player')
      ? (parts[1] || '').match(/^\d{15,25}$/)?.[0]
      : '';
    if (directId) {
      await renderVideo(res, directId, handleFrom(path));
      return true;
    }

    if (parts[0]?.startsWith('@')) {
      const handle = decodeURIComponent(parts[0].slice(1));
      if (parts[1] === 'video' || parts[1] === 'photo') {
        const id = (parts[2] || '').match(/^\d{15,25}$/)?.[0];
        if (id) {
          await renderVideo(res, id, handle);
          return true;
        }
        await renderProfile(res, handle);
        return true;
      }
      await renderProfile(res, handle);
      return true;
    }

    if ((parts[0] === 'tag' || parts[0] === 'music' || parts[0] === 'search' || parts[0] === 'discover') && !pasted) {
      await renderHome(res, 'TikTok search and hashtag feeds need a signed-in app session. Paste a video link or a @profile instead — those work.');
      return true;
    }

    await renderHome(res);
    return true;
  } catch (error) {
    sendPage(res, layout({ title: 'TikTok', body: errorBlock(error.message || 'Unknown error') }));
    return true;
  }
}
