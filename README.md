# Buffy Browser

**A full tabbed browser that runs in a web page.** Buffy Browser has its own search engine, a security center, games, a game release calendar, and real YouTube and TikTok pages. It runs on a small Node.js server with **zero npm dependencies**.

![Buffy Browser start page](docs/screenshots/shell.png)

## Features

- **Browser shell**: tabs, workspaces, a private workspace, Speed Dial, address bar search, back and forward, bookmarks bar, find in page, zoom, tab search, pop-out video, web panel, and session restore.
- **Buffy Search**: a private meta search engine that queries six sources at once: open web (Marginalia), Wikipedia, Hacker News, GitHub, Stack Overflow, and Open Library. Results are merged round-robin and can be filtered by source.
- **YouTube**: home shelves, search, watch pages, Shorts, channels, and playlists. Pages use live YouTube data, and videos play in the official YouTube player.
- **TikTok**: home feed, video pages with real captions and stats, and creator profiles. Accepts video links, raw IDs, `@handles`, and short links. Videos play in the official TikTok player.
- **Security**:
  - Server-side request guard that blocks local, private, and reserved addresses, unsafe ports, embedded credentials, and DNS rebinding.
  - Ad and tracker shield with 40+ blocked domains.
  - Sandboxed iframes for proxied sites, a strict Content Security Policy for the shell, and HTML escaping for rendered data.
  - Site security panel with TLS certificate details, HSTS, CSP, MIME sniffing, referrer policy, and mixed-script checks.
  - Plain-HTTP warning banner and per-site permission toggles.
  - Rate limiting on proxy and API routes.
- **Reader mode**: strips a page down to a clean, readable article.
- **Built-in tools**: notes, history, bookmarks, RSS reader, downloads, and web panels.
- **Games**: 2048, Snake, Breakout, and Memory. Scores stay in local storage.
- **Game release calendar**: upcoming release dates from Steam, Epic Games, and GOG, merged by title and date. Each release opens in the launcher that has it or in a search for that title.
- **Responsive layout**: works down to narrow phone-width screens.

## Screenshots

| YouTube home | YouTube watch page |
| --- | --- |
| ![YouTube home in Buffy Browser](docs/screenshots/youtube-home.png) | ![A YouTube video playing in Buffy Browser](docs/screenshots/youtube.png) |

| TikTok video | Buffy Browser shell |
| --- | --- |
| ![A TikTok video playing in Buffy Browser](docs/screenshots/tiktok.png) | ![Buffy Browser start page](docs/screenshots/shell.png) |

## Run it

Requirements: **Node.js 18 or newer** and a modern browser. There is nothing to install.

```bash
# 1. Clone the repository
git clone https://github.com/scherzerb278-lab/buffy-browser.git
cd buffy-browser

# 2. Start the server
npm start

# Or run it directly
node server.js
```

Open <http://localhost:3000>.

To use another port:

```bash
PORT=8080 npm start
```

### Hosting note

Buffy Browser is designed as a **single-user local app**. It has no login, and some settings (such as the tracker shield) are shared by every visitor. Do not expose it directly to the public internet. If you host it for other people, put it behind authentication and TLS, and review the proxy limits for your setup.

A GitHub Pages site cannot run this project by itself, because the proxy and API need the Node.js server.

## How it works

```text
.
├── server.js              Node HTTP server, rewrite proxy, search, security checks, releases API
├── lib/
│   ├── youtube.js         Live YouTube data fetching, parsing, and page rendering
│   └── tiktok.js          Live TikTok data fetching, parsing, and page rendering
├── public/
│   ├── index.html         Browser shell markup
│   ├── styles.css         Shell and panel styles
│   ├── app.js             Tabs, workspaces, panels, search, settings, security UI
│   ├── browser-shim.js    Injected into proxied pages for navigation messages
│   └── games.js           Built-in games
├── docs/screenshots/      Images used in this README
├── LICENSE
└── package.json
```

### The proxy

A normal web page cannot load most large sites in an iframe. Many sites send `X-Frame-Options` or a Content Security Policy, and others expect to run at their own domain root.

When you open `https://example.com/page`, the shell loads `/p/https://example.com/page`. The server then:

1. Checks the target address (public host only, safe port, no private IP result).
2. Fetches the page from the server.
3. Removes frame-blocking headers and `<base>` tags, drops subresource integrity attributes that would break after rewriting, and rewrites links, images, styles, and forms so they stay inside the proxy.
4. Sends a strict navigation shim into the page and loads the page in a sandboxed iframe.
5. Blocks known ad and tracker hosts before they are fetched.

YouTube and TikTok use their own modules instead of the generic proxy. Their pages are built from live data from each service, with playback handled by the official embed players.

### API routes

| Route | Purpose |
| --- | --- |
| `/p/<absolute-url>` | Rewrite proxy for web pages and their assets |
| `/api/search?q=...` | Buffy Search meta search |
| `/api/releases` | Upcoming game releases from Steam, Epic Games, and GOG |
| `/api/site-security?url=...` | Security header and TLS report for a site |
| `/api/tls?host=...` | TLS certificate, protocol, and cipher details |
| `/api/feed?url=...` | Fetch and parse an RSS or Atom feed |
| `/api/download?url=...` | Download a file through the server |
| `/api/favicon?url=...` | Fetch and cache a site icon |
| `/api/blocker` | Read or change the tracker shield setting |
| `/api/stats` | Shield and request counters |
| `/reader?url=...` | Clean reader view of an article |

## Known limits

- **This is a proxy-based browser shell, not a new browser engine.** It uses the browser you already have to display pages. Sites that depend on complex client-side routing, service workers, WebSockets, cross-site cookies, or sign-in often do not work fully.
- **Sign-in and posting are not supported.** Cookies from proxied sites are not kept, and the shell does not log in to YouTube, TikTok, or other services.
- **YouTube and TikTok are native views.** They use each service's live public data and official players, not the original site markup. The full apps cannot be embedded.
  - YouTube videos that disable embedding show "Video unavailable".
  - Some YouTube home shelves come from live search queries because YouTube does not fill its home feed for server-side requests.
  - TikTok's For You feed and search need a logged-in session or request signatures, so they are not included.
  - Direct video file URLs from TikTok are not used. Playback goes through TikTok's official player.
- **Upstream services change.** YouTube and TikTok can change their page data, and some sites block data-center IP addresses or show bot checks. Parsers may need updates when that happens.
- **The proxy does not make hostile pages safe to trust.** Proxied pages still run in your browser. Use the browser with the same care you use for any other browser.
- **The server is not hardened for open public hosting.** It is meant to run locally for one person. Add authentication, per-user state, and your own review before exposing it to the internet.
- **Screenshots and product names** belong to their owners. Buffy Browser is not affiliated with YouTube, Google, TikTok, ByteDance, Steam, Epic Games, or GOG.

## Contributing

Issues and pull requests are welcome. Keep the project dependency-free unless there is a strong reason to add a package. Test your change with `node server.js` and check the affected pages in the browser.

## License

Buffy Browser is released under the [MIT License](LICENSE).
