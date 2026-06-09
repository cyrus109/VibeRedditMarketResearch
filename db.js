const Database = require("better-sqlite3");
const path = require("path");

const DB_PATH = path.join(__dirname, "reddit.db");

function getDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function initDb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subreddit TEXT NOT NULL,
      title TEXT NOT NULL,
      author TEXT,
      upvotes INTEGER,
      upvote_ratio REAL,
      num_comments INTEGER,
      permalink TEXT UNIQUE,
      external_url TEXT,
      selftext TEXT,
      flair TEXT,
      created_utc INTEGER,
      scraped_date TEXT NOT NULL,
      scraped_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_posts_subreddit ON posts(subreddit);
    CREATE INDEX IF NOT EXISTS idx_posts_scraped_date ON posts(scraped_date);
    CREATE INDEX IF NOT EXISTS idx_posts_created_utc ON posts(created_utc);
    CREATE INDEX IF NOT EXISTS idx_posts_upvotes ON posts(upvotes);
  `);
}

function insertPosts(db, posts, scrapedDate) {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO posts
      (subreddit, title, author, upvotes, upvote_ratio, num_comments,
       permalink, external_url, selftext, flair, created_utc, scraped_date)
    VALUES
      (@subreddit, @title, @author, @upvotes, @upvote_ratio, @num_comments,
       @permalink, @external_url, @selftext, @flair, @created_utc, @scraped_date)
  `);

  const insertMany = db.transaction((rows) => {
    let inserted = 0;
    for (const row of rows) {
      const result = stmt.run({ ...row, scraped_date: scrapedDate });
      if (result.changes > 0) inserted++;
    }
    return inserted;
  });

  return insertMany(posts);
}

module.exports = { getDb, initDb, insertPosts, DB_PATH };
