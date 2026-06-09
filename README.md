# reddit-scraper

A small, read-only personal research script. Once per day it reads the current
top posts from a fixed list of public subreddits and stores post metadata
(title, score, comment count, permalink, flair, timestamp) in a local SQLite
database for private, non-commercial trend analysis.

It does **not** post, comment, vote, message, or moderate. It only reads public
listing endpoints.

## Access

This tool authenticates with the Reddit Data API using OAuth2 application-only
(`client_credentials`) and accesses only `/r/{subreddit}/top`. Scope: `read`.
Typical volume is ~10 requests per day — well within the free tier's limits.

## Setup

1. Register an app at https://www.reddit.com/prefs/apps (type: **script**).
2. Copy `.env.example` to `.env` and fill in your credentials:
   ```
   REDDIT_CLIENT_ID=...
   REDDIT_CLIENT_SECRET=...
   REDDIT_USER_AGENT=node:vibe-market-research:1.0 (by /u/your_username)
   ```
3. Install dependencies:
   ```
   npm install
   ```
4. Run:
   ```
   node scraper.oauth.js
   ```

## Files

| File               | Purpose                                                        |
| ------------------ | ------------------------------------------------------------- |
| `scraper.oauth.js` | Authenticated scraper (OAuth2). Current entry point.          |
| `scraper.js`       | Legacy unauthenticated version (kept for reference).          |
| `config.js`        | Subreddit list, sort, timeframe, request settings.            |
| `db.js`            | SQLite schema and insert logic.                               |
| `query.py`         | Helper queries against the local database.                    |
| `examples.py`      | Example analyses.                                             |

## Data handling

Scraped data is stored locally only. It is not sold, licensed, shared, used for
ad targeting, or used to train any ML/AI model, and content deletions are
honored. The local database and output files are excluded from version control.

## License

UNLICENSED — personal use.
