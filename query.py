"""
Reddit Scraper — Query Utility

Usage:
    python query.py                          # show summary stats
    python query.py top                      # top 20 posts by upvotes
    python query.py top --sub ClaudeAI       # top posts from a subreddit
    python query.py top --days 7             # top posts from last 7 days
    python query.py search "vibe coding"     # full-text search in titles + selftext
    python query.py export                   # export all posts to CSV
    python query.py export --days 1          # export today's posts to CSV

For programmatic use:
    from query import RedditDB
    db = RedditDB()
    df = db.to_dataframe()                   # get everything as a pandas DataFrame
    rows = db.search("claude")               # search posts
    rows = db.top(sub="ClaudeAI", days=7)    # top posts filtered
"""

import sqlite3
import os
import sys
import argparse
from datetime import datetime, timedelta

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "reddit.db")


class RedditDB:
    def __init__(self, db_path=DB_PATH):
        self.db_path = db_path
        self.conn = sqlite3.connect(db_path)
        self.conn.row_factory = sqlite3.Row

    def close(self):
        self.conn.close()

    def query(self, sql, params=()):
        """Run raw SQL and return list of dicts."""
        cur = self.conn.execute(sql, params)
        return [dict(row) for row in cur.fetchall()]

    def stats(self):
        """Get summary statistics."""
        return self.query("""
            SELECT
                COUNT(*) as total_posts,
                COUNT(DISTINCT subreddit) as subreddits,
                COUNT(DISTINCT scraped_date) as days_scraped,
                MIN(scraped_date) as first_scrape,
                MAX(scraped_date) as last_scrape,
                ROUND(AVG(upvotes), 1) as avg_upvotes,
                MAX(upvotes) as max_upvotes
            FROM posts
        """)[0]

    def stats_by_subreddit(self):
        """Posts count and avg upvotes per subreddit."""
        return self.query("""
            SELECT subreddit,
                   COUNT(*) as posts,
                   ROUND(AVG(upvotes), 1) as avg_upvotes,
                   SUM(upvotes) as total_upvotes,
                   MAX(upvotes) as top_upvotes
            FROM posts
            GROUP BY subreddit
            ORDER BY total_upvotes DESC
        """)

    def top(self, n=20, sub=None, days=None):
        """Top posts by upvotes, optionally filtered."""
        where, params = [], []
        if sub:
            where.append("subreddit = ?")
            params.append(sub)
        if days:
            cutoff = (datetime.now() - timedelta(days=days)).strftime("%Y-%m-%d")
            where.append("scraped_date >= ?")
            params.append(cutoff)
        clause = f"WHERE {' AND '.join(where)}" if where else ""
        params.append(n)
        return self.query(f"""
            SELECT subreddit, title, author, upvotes, num_comments, permalink, flair, scraped_date
            FROM posts {clause}
            ORDER BY upvotes DESC
            LIMIT ?
        """, params)

    def search(self, term, n=50):
        """Search posts by title or selftext."""
        like = f"%{term}%"
        return self.query("""
            SELECT subreddit, title, author, upvotes, num_comments, permalink, selftext, scraped_date
            FROM posts
            WHERE title LIKE ? OR selftext LIKE ?
            ORDER BY upvotes DESC
            LIMIT ?
        """, (like, like, n))

    def recent(self, n=50):
        """Most recently scraped posts."""
        return self.query("""
            SELECT subreddit, title, author, upvotes, num_comments, permalink, scraped_date
            FROM posts
            ORDER BY scraped_date DESC, upvotes DESC
            LIMIT ?
        """, (n,))

    def to_dataframe(self, sql=None, params=()):
        """Return results as a pandas DataFrame. Requires pandas."""
        import pandas as pd
        if sql is None:
            sql = "SELECT * FROM posts ORDER BY scraped_date DESC, upvotes DESC"
        return pd.read_sql_query(sql, self.conn, params=params)

    def export_csv(self, path="reddit_export.csv", days=None):
        """Export posts to CSV."""
        import csv
        where, params = "", []
        if days:
            cutoff = (datetime.now() - timedelta(days=days)).strftime("%Y-%m-%d")
            where = "WHERE scraped_date >= ?"
            params.append(cutoff)
        rows = self.query(f"SELECT * FROM posts {where} ORDER BY scraped_date DESC, upvotes DESC", params)
        if not rows:
            print("No posts found.")
            return
        with open(path, "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=rows[0].keys())
            writer.writeheader()
            writer.writerows(rows)
        print(f"Exported {len(rows)} posts to {path}")


def print_table(rows, fields):
    """Simple table printer."""
    if not rows:
        print("No results.")
        return
    widths = {f: max(len(f), max(len(str(r.get(f, ""))[:60]) for r in rows)) for f in fields}
    header = " | ".join(f.ljust(widths[f]) for f in fields)
    print(header)
    print("-" * len(header))
    for r in rows:
        print(" | ".join(str(r.get(f, ""))[:60].ljust(widths[f]) for f in fields))


def main():
    parser = argparse.ArgumentParser(description="Query Reddit scraper database")
    sub = parser.add_subparsers(dest="command")

    sub.add_parser("stats", help="Show summary statistics")

    top_p = sub.add_parser("top", help="Top posts by upvotes")
    top_p.add_argument("-n", type=int, default=20)
    top_p.add_argument("--sub", help="Filter by subreddit")
    top_p.add_argument("--days", type=int, help="Last N days")

    search_p = sub.add_parser("search", help="Search titles and selftext")
    search_p.add_argument("term")
    search_p.add_argument("-n", type=int, default=50)

    export_p = sub.add_parser("export", help="Export to CSV")
    export_p.add_argument("--days", type=int, help="Last N days")
    export_p.add_argument("-o", default="reddit_export.csv", help="Output path")

    sub.add_parser("recent", help="Most recently scraped posts")

    args = parser.parse_args()
    db = RedditDB()

    if args.command == "top":
        rows = db.top(n=args.n, sub=args.sub, days=args.days)
        print_table(rows, ["subreddit", "title", "upvotes", "num_comments", "scraped_date"])
    elif args.command == "search":
        rows = db.search(args.term, n=args.n)
        print_table(rows, ["subreddit", "title", "upvotes", "num_comments"])
    elif args.command == "export":
        db.export_csv(path=args.o, days=args.days)
    elif args.command == "recent":
        rows = db.recent()
        print_table(rows, ["subreddit", "title", "upvotes", "num_comments", "scraped_date"])
    else:
        # Default: show stats
        s = db.stats()
        print(f"Reddit Scraper Database — {db.db_path}\n")
        print(f"  Total posts:  {s['total_posts']}")
        print(f"  Subreddits:   {s['subreddits']}")
        print(f"  Days scraped: {s['days_scraped']}")
        print(f"  Date range:   {s['first_scrape']} → {s['last_scrape']}")
        print(f"  Avg upvotes:  {s['avg_upvotes']}")
        print(f"  Max upvotes:  {s['max_upvotes']}")
        print()
        print("By subreddit:")
        print_table(db.stats_by_subreddit(), ["subreddit", "posts", "avg_upvotes", "total_upvotes", "top_upvotes"])

    db.close()


if __name__ == "__main__":
    main()
