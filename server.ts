import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Simple in-memory cache for Kick avatars
  const avatarCache = new Map<string, { data: any, timestamp: number }>();
  const CACHE_TTL = 1000 * 60 * 30; // 30 minutes

  // API Proxy for Kick Channel Info (Robust version with fallbacks)
  app.get("/api/kick-channel/:username", async (req, res) => {
    const { username } = req.params;
    const cleanUsername = username.toLowerCase().trim();
    
    // Check cache first for speed
    if (avatarCache.has(cleanUsername)) {
      const cached = avatarCache.get(cleanUsername)!;
      if (Date.now() - cached.timestamp < CACHE_TTL) {
        console.log(`Serving cached avatar for ${cleanUsername}`);
        return res.json(cached.data);
      }
    }

    // Avoid fetching for very short usernames to reduce 403s during typing
    if (cleanUsername.length < 3 && cleanUsername !== 'n0') {
      return res.status(400).json({ error: 'Username too short' });
    }

    const commonHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
      'Sec-Ch-Ua': '"Chromium";v="122", "Not(A:Brand";v="24", "Google Chrome";v="122"',
      'Sec-Ch-Ua-Mobile': '?0',
      'Sec-Ch-Ua-Platform': '"Windows"',
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-site',
      'Referer': 'https://kick.com/',
      'Origin': 'https://kick.com'
    };

    // Parallelize API and HTML fetching for ultra-fast response
    const fetchTasks = [
      // API v2
      (async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        try {
          const response = await fetch(`https://kick.com/api/v2/channels/${cleanUsername}`, { 
            headers: commonHeaders,
            signal: controller.signal
          });
          if (response.ok) {
            const data = await response.json();
            if (data?.user?.profile_pic) return data;
          }
        } catch (e: any) {
          console.warn(`[KickProxy] API v2 failed for ${cleanUsername}:`, e.message);
        } finally {
          clearTimeout(timeout);
        }
        throw new Error('API v2 failed');
      })(),
      // API v1
      (async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        try {
          const response = await fetch(`https://kick.com/api/v1/channels/${cleanUsername}`, { 
            headers: commonHeaders,
            signal: controller.signal
          });
          if (response.ok) {
            const data = await response.json();
            if (data?.user?.profile_pic) return data;
          }
        } catch (e: any) {
          console.warn(`[KickProxy] API v1 failed for ${cleanUsername}:`, e.message);
        } finally {
          clearTimeout(timeout);
        }
        throw new Error('API v1 failed');
      })(),
      // HTML Scraping (Direct)
      (async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 6000);
        try {
          const response = await fetch(`https://kick.com/${cleanUsername}`, { 
            headers: { ...commonHeaders, 'Accept': 'text/html' },
            signal: controller.signal
          });
          if (response.ok) {
            const html = await response.text();
            const match = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
            if (match?.[1]) return { user: { profile_pic: match[1] } };
            
            // Try script tag fallback
            const scriptMatch = html.match(/"profile_pic":"([^"]+)"/);
            if (scriptMatch?.[1]) {
              const pic = scriptMatch[1].replace(/\\u002F/g, '/');
              return { user: { profile_pic: pic } };
            }
          }
        } catch (e: any) {
          console.warn(`[KickProxy] HTML scraping failed for ${cleanUsername}:`, e.message);
        } finally {
          clearTimeout(timeout);
        }
        throw new Error('HTML scraping failed');
      })()
    ];

    try {
      const result = await Promise.any(fetchTasks);
      avatarCache.set(cleanUsername, { data: result, timestamp: Date.now() });
      return res.json(result);
    } catch (e) {
      // Silent fail for direct fetch to avoid confusing logs
    }

    // Last resort: Try public proxies (Sequential)
    const proxies = [
      { name: 'CorsProxyIO', url: `https://corsproxy.io/?${encodeURIComponent(`https://kick.com/api/v2/channels/${cleanUsername}`)}` },
      { name: 'Codetabs', url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(`https://kick.com/api/v2/channels/${cleanUsername}`)}` },
      { name: 'AllOrigins', url: `https://api.allorigins.win/raw?url=${encodeURIComponent(`https://kick.com/api/v2/channels/${cleanUsername}`)}` },
      { name: 'Proxy.io', url: `https://proxy.cors.sh/https://kick.com/api/v2/channels/${cleanUsername}` }
    ];

    for (const proxy of proxies) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        const fetchOptions: any = { 
          headers: { 'User-Agent': commonHeaders['User-Agent'] },
          signal: controller.signal 
        };
        
        // cors.sh needs a key or it's limited, but sometimes works
        if (proxy.name === 'Proxy.io') {
          fetchOptions.headers['x-cors-grants'] = 'allow';
        }

        const response = await fetch(proxy.url, fetchOptions);
        clearTimeout(timeoutId);

        if (response.ok) {
          const text = await response.text();
          
          // Try to parse as JSON first
          try {
            const data = JSON.parse(text);
            if (data?.user?.profile_pic || data?.chatroom?.id) {
              avatarCache.set(cleanUsername, { data, timestamp: Date.now() });
              return res.json(data);
            }
          } catch (e) {
            // Not JSON, continue to HTML scraping
          }

          // HTML Scraping from proxy response
          const ogImageMatch = text.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
          if (ogImageMatch?.[1]) {
            const result = { user: { profile_pic: ogImageMatch[1] } };
            avatarCache.set(cleanUsername, { data: result, timestamp: Date.now() });
            return res.json(result);
          }
        }
      } catch (e) {
        // Silent fail for proxies to avoid log spam
      }
    }

    res.status(404).json({ error: 'Channel not found' });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
