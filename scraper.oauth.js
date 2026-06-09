// scraper.oauth.js
// Authenticated version of the scraper. Drop-in replacement for scraper.js once
// Reddit approves Data API access. Does NOT overwrite the original scraper.js.
//
// Required environment variables (set these after approval):
//   REDDIT_CLIENT_ID      - the string shown under the app name on reddit.com/prefs/apps
//   REDDIT_CLIENT_SECRET  - the "secret" field for that app
//   REDDIT_USER_AGENT     - must be: "platform:appname:version (by /u/yourusername)"
//                           e.g. "node:vibe-market-research:1.0 (by /u/your_username)"
//
// Run: REDDIT_CLIENT_ID=... REDDIT_CLIENT_SECRET=... REDDIT_USER_AGENT="..." node scraper.oauth.js

const https = require("https");
const fs = require("fs");
const path = require("path");
const config = require("./config");
const { getDb, initDb, insertPosts } = require("./db");

const CLIENT_ID = process.env.REDDIT_CLIENT_ID;
const CLIENT_SECRET = process.env.REDDIT_CLIENT_SECRET;
const USER_AGENT =
  process.env.REDDIT_USER_AGENT ||
  "node:vibe-market-research:1.0 (by /u/UNKNOWN)";

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function getDateString() {
  return new Date().toISOString().slice(0, 10);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// --- OAuth token handling -------------------------------------------------

let cachedToken = null;
let tokenExpiresAt = 0; // epoch ms

function requestToken() {
  return new Promise((resolve, reject) => {
    if (!CLIENT_ID || !CLIENT_SECRET) {
      return reject(
        new Error(
          "Missing REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET environment variables."
        )
      );
    }
    const body = "grant_type=client_credentials";
    const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString(
      "base64"
    );
    const req = https.request(
      "https://www.reddit.com/api/v1/access_token",
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Content-Length": Buffer.byteLength(body),
          "User-Agent": USER_AGENT,
        },
        timeout: 10000,
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          if (res.statusCode !== 200) {
            return reject(
              new Error(`Token request HTTP ${res.statusCode}: ${data}`)
            );
          }
          try {
            const json = JSON.parse(data);
            if (!json.access_token) {
              return reject(
                new Error(`No access_token in response: ${data}`)
              );
            }
            resolve(json);
          } catch (e) {
            reject(new Error(`Token JSON parse error: ${e.message}`));
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("Timeout requesting access token"));
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

async function getToken(forceRefresh = false) {
  const now = Date.now();
  // Refresh 60s before the stated expiry to be safe.
  if (!forceRefresh && cachedToken && now < tokenExpiresAt - 60000) {
    return cachedToken;
  }
  const json = await requestToken();
  cachedToken = json.access_token;
  tokenExpiresAt = now + (json.expires_in || 3600) * 1000;
  log(`Obtained access token (expires in ${json.expires_in || 3600}s)`);
  return cachedToken;
}

// --- Data fetching --------------------------------------------------------

function fetchJSON(url, token) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "User-Agent": USER_AGENT,
        },
        timeout: 10000,
      },
      (res) => {
        if (res.statusCode === 429) return reject({ code: 429 });
        if (res.statusCode === 401) return reject({ code: 401 });
        if (res.statusCode !== 200) {
          // Drain so the socket frees up.
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        }
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(new Error(`JSON parse error for ${url}: ${e.message}`));
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error(`Timeout fetching ${url}`));
    });
    req.on("error", reject);
  });
}

function extractPost(child) {
  const d = child.data;
  return {
    title: d.title,
    author: d.author,
    upvotes: d.ups,
    upvote_ratio: d.upvote_ratio,
    num_comments: d.num_comments,
    permalink: `https://www.reddit.com${d.permalink}`,
    external_url: d.is_self ? null : d.url,
    selftext: (d.selftext || "").slice(0, 500),
    flair: d.link_flair_text || null,
    created_utc: d.created_utc,
    subreddit: d.subreddit,
  };
}

async function fetchSubreddit(name) {
  // Authenticated data calls go to oauth.reddit.com (not www.reddit.com).
  const url = `https://oauth.reddit.com/r/${name}/${config.sort}?limit=${config.postsPerSubreddit}&t=${config.timeframe}`;

  const attempt = async () => {
    const token = await getToken();
    const json = await fetchJSON(url, token);
    return (json.data.children || []).map(extractPost);
  };

  try {
    return await attempt();
  } catch (err) {
    if (err.code === 401) {
      // Token expired/invalid — refresh once and retry.
      log(`  401 on r/${name}. Refreshing token and retrying...`);
      try {
        await getToken(true);
        return await attempt();
      } catch (e) {
        log(`  Retry after refresh failed for r/${name}: ${e.message || e}`);
        return null;
      }
    }
    if (err.code === 429) {
      log(`  Rate limited on r/${name}. Waiting 30s and retrying...`);
      await sleep(30000);
      try {
        return await attempt();
      } catch (retryErr) {
        log(`  Retry failed for r/${name}: ${retryErr.message || retryErr}`);
        return null;
      }
    }
    log(`  Error fetching r/${name}: ${err.message || err}`);
    return null;
  }
}

// --- Output (unchanged from scraper.js) -----------------------------------

function buildMarkdown(date, subredditsData) {
  let md = `# Reddit Daily Summary — ${date}\n\n`;
  for (const [sub, posts] of Object.entries(subredditsData)) {
    md += `## r/${sub} (top ${posts.length} — ${date})\n\n`;
    posts.forEach((p, i) => {
      md += `${i + 1}. **${p.title}** (↑ ${p.upvotes} | ${p.num_comments} comments)\n`;
      md += `   ${p.permalink}\n`;
      if (p.selftext) {
        const preview = p.selftext.slice(0, 200).replace(/\n/g, " ");
        md += `   > ${preview}...\n`;
      }
      md += "\n";
    });
  }
  return md;
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

async function run() {
  const startTime = Date.now();
  const date = getDateString();

  log(`=== Reddit Scraper (OAuth) started — ${date} ===`);

  if (!CLIENT_ID || !CLIENT_SECRET) {
    log(
      "FATAL: REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET must be set. " +
        "Obtain them after your Data API access request is approved."
    );
    process.exit(1);
  }
  if (!process.env.REDDIT_USER_AGENT) {
    log(
      'WARNING: REDDIT_USER_AGENT not set. Using a placeholder — set it to ' +
        '"node:vibe-market-research:1.0 (by /u/yourusername)" to avoid throttling.'
    );
  }

  ensureDir(config.outputDir);
  ensureDir(config.logsDir);

  // Fail fast if auth is broken, before looping subreddits.
  await getToken();

  const subredditsData = {};
  let totalPosts = 0;
  let scrapedCount = 0;

  for (const sub of config.subreddits) {
    log(`Fetching r/${sub}...`);
    const fetchStart = Date.now();
    const posts = await fetchSubreddit(sub);

    if (posts) {
      subredditsData[sub] = posts;
      totalPosts += posts.length;
      scrapedCount++;
      log(`  r/${sub}: ${posts.length} posts (${Date.now() - fetchStart}ms)`);
    } else {
      log(`  r/${sub}: SKIPPED (error)`);
    }

    if (sub !== config.subreddits[config.subreddits.length - 1]) {
      await sleep(config.delayBetweenRequests);
    }
  }

  const db = getDb();
  initDb(db);
  const allPosts = Object.values(subredditsData).flat();
  const dbInserted = insertPosts(db, allPosts, date);
  db.close();
  log(
    `SQLite: ${dbInserted} new posts saved (${allPosts.length - dbInserted} duplicates skipped)`
  );

  const jsonPath = path.join(config.outputDir, `reddit_${date}.json`);
  fs.writeFileSync(
    jsonPath,
    JSON.stringify({ date, subreddits: subredditsData }, null, 2)
  );
  log(`JSON saved: ${jsonPath}`);

  const mdPath = path.join(config.outputDir, `reddit_${date}.md`);
  fs.writeFileSync(mdPath, buildMarkdown(date, subredditsData));
  log(`Markdown saved: ${mdPath}`);

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  log(
    `=== Done: ${scrapedCount}/${config.subreddits.length} subreddits, ${totalPosts} posts, ${elapsed}s ===`
  );
}

run().catch((err) => {
  log(`Fatal error: ${err.message}`);
  process.exit(1);
});
