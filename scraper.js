const https = require("https");
const fs = require("fs");
const path = require("path");
const config = require("./config");
const { getDb, initDb, insertPosts } = require("./db");

function log(msg) {
  const ts = new Date().toISOString();
  const line = `[${ts}] ${msg}`;
  console.log(line);
}

function getDateString() {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { "User-Agent": config.userAgent }, timeout: 10000 },
      (res) => {
        if (res.statusCode === 429) {
          return reject({ code: 429 });
        }
        if (res.statusCode !== 200) {
          return reject(
            new Error(`HTTP ${res.statusCode} for ${url}`)
          );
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
  const url = `https://www.reddit.com/r/${name}/${config.sort}.json?limit=${config.postsPerSubreddit}&t=${config.timeframe}`;
  try {
    const json = await fetchJSON(url);
    return (json.data.children || []).map(extractPost);
  } catch (err) {
    if (err.code === 429) {
      log(`  Rate limited on r/${name}. Waiting 30s and retrying...`);
      await sleep(30000);
      try {
        const json = await fetchJSON(url);
        return (json.data.children || []).map(extractPost);
      } catch (retryErr) {
        log(`  Retry failed for r/${name}: ${retryErr.message || retryErr}`);
        return null;
      }
    }
    log(`  Error fetching r/${name}: ${err.message || err}`);
    return null;
  }
}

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
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

async function run() {
  const startTime = Date.now();
  const date = getDateString();

  log(`=== Reddit Scraper started — ${date} ===`);

  ensureDir(config.outputDir);
  ensureDir(config.logsDir);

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
      log(
        `  r/${sub}: ${posts.length} posts (${Date.now() - fetchStart}ms)`
      );
    } else {
      log(`  r/${sub}: SKIPPED (error)`);
    }

    // Rate limiting delay between requests
    if (sub !== config.subreddits[config.subreddits.length - 1]) {
      await sleep(config.delayBetweenRequests);
    }
  }

  // Save to SQLite
  const db = getDb();
  initDb(db);
  const allPosts = Object.values(subredditsData).flat();
  const dbInserted = insertPosts(db, allPosts, date);
  db.close();
  log(`SQLite: ${dbInserted} new posts saved (${allPosts.length - dbInserted} duplicates skipped)`);

  // Write JSON output
  const jsonPath = path.join(config.outputDir, `reddit_${date}.json`);
  const jsonOutput = { date, subreddits: subredditsData };
  fs.writeFileSync(jsonPath, JSON.stringify(jsonOutput, null, 2));
  log(`JSON saved: ${jsonPath}`);

  // Write Markdown summary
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
