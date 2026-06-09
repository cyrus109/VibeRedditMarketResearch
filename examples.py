"""
Reddit Scraper — Example Queries & Analysis

Run: python examples.py
Or copy snippets into your own scripts / notebooks.
"""

import sqlite3
import os

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "reddit.db")


# ─────────────────────────────────────────────
# 1. RAW SQLITE — works everywhere, zero deps
# ─────────────────────────────────────────────

def raw_sqlite_examples():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row

    # Top 5 posts ever
    for row in conn.execute("""
        SELECT subreddit, title, upvotes, num_comments
        FROM posts ORDER BY upvotes DESC LIMIT 5
    """):
        print(f"  [{row['subreddit']}] {row['title'][:60]}  ↑{row['upvotes']}")

    # Posts mentioning "claude" with >50 upvotes
    results = conn.execute("""
        SELECT title, upvotes, permalink
        FROM posts
        WHERE (title LIKE '%claude%' OR selftext LIKE '%claude%')
          AND upvotes > 50
        ORDER BY upvotes DESC
    """).fetchall()
    print(f"\n  Posts mentioning 'claude' with >50 upvotes: {len(results)}")

    # Daily post volume
    for row in conn.execute("""
        SELECT scraped_date, COUNT(*) as posts, ROUND(AVG(upvotes),1) as avg_up
        FROM posts GROUP BY scraped_date ORDER BY scraped_date DESC LIMIT 7
    """):
        print(f"  {row['scraped_date']}: {row['posts']} posts, avg ↑{row['avg_up']}")

    conn.close()


# ─────────────────────────────────────────────
# 2. PANDAS DATAFRAME — analysis & exploration
# ─────────────────────────────────────────────

def pandas_examples():
    import pandas as pd

    conn = sqlite3.connect(DB_PATH)
    df = pd.read_sql_query("SELECT * FROM posts", conn)
    conn.close()

    # Convert timestamp to datetime
    df["created_dt"] = pd.to_datetime(df["created_utc"], unit="s")

    print(f"  Total posts: {len(df)}")
    print(f"  Date range: {df['scraped_date'].min()} → {df['scraped_date'].max()}")
    print()

    # --- Top subreddits by engagement ---
    engagement = (
        df.groupby("subreddit")
        .agg(
            posts=("id", "count"),
            avg_upvotes=("upvotes", "mean"),
            avg_comments=("num_comments", "mean"),
            total_upvotes=("upvotes", "sum"),
        )
        .round(1)
        .sort_values("total_upvotes", ascending=False)
    )
    print("  Engagement by subreddit:")
    print(engagement.to_string(index=True))
    print()

    # --- Most discussed posts (high comment-to-upvote ratio) ---
    df["comment_ratio"] = df["num_comments"] / df["upvotes"].clip(lower=1)
    hot_discussions = (
        df[df["num_comments"] >= 10]
        .nlargest(5, "comment_ratio")[["subreddit", "title", "upvotes", "num_comments", "comment_ratio"]]
    )
    print("  Most discussed (high comment/upvote ratio):")
    for _, r in hot_discussions.iterrows():
        print(f"    [{r['subreddit']}] {r['title'][:50]}  ↑{r['upvotes']} 💬{r['num_comments']}")
    print()

    # --- Posting patterns by hour ---
    df["hour"] = df["created_dt"].dt.hour
    hourly = df.groupby("hour")["upvotes"].agg(["count", "mean"]).round(1)
    best_hour = hourly["mean"].idxmax()
    print(f"  Best posting hour (by avg upvotes): {best_hour}:00 UTC ({hourly.loc[best_hour, 'mean']} avg)")
    print()

    # --- Flair analysis ---
    flair_stats = (
        df[df["flair"].notna()]
        .groupby("flair")
        .agg(posts=("id", "count"), avg_upvotes=("upvotes", "mean"))
        .round(1)
        .sort_values("avg_upvotes", ascending=False)
        .head(10)
    )
    if not flair_stats.empty:
        print("  Top flairs by avg upvotes:")
        print(flair_stats.to_string())
    print()

    # --- Keyword frequency in titles ---
    from collections import Counter
    words = Counter()
    for title in df["title"].str.lower():
        for word in title.split():
            if len(word) > 3:
                words[word] += 1
    print("  Most common words in titles:")
    for word, count in words.most_common(15):
        print(f"    {word}: {count}")

    return df  # return for further use


# ─────────────────────────────────────────────
# 3. QUERY WITH AN LLM (Claude API)
# ─────────────────────────────────────────────

def llm_query_example():
    """
    Feed Reddit data to Claude and ask questions about it.
    Requires: pip install anthropic
    Requires: ANTHROPIC_API_KEY env var
    """
    import anthropic

    # Pull data from SQLite
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    rows = conn.execute("""
        SELECT subreddit, title, upvotes, num_comments, selftext, flair, scraped_date
        FROM posts
        ORDER BY upvotes DESC
        LIMIT 50
    """).fetchall()
    conn.close()

    # Format as context for the LLM
    posts_text = "\n".join(
        f"- [{r['subreddit']}] \"{r['title']}\" (↑{r['upvotes']}, {r['num_comments']} comments)"
        + (f"\n  {r['selftext'][:200]}" if r['selftext'] else "")
        for r in rows
    )

    client = anthropic.Anthropic()
    response = client.messages.create(
        model="claude-sonnet-4-20250514",
        max_tokens=1024,
        messages=[{
            "role": "user",
            "content": f"""Here are the top 50 Reddit posts from AI/coding subreddits today:

{posts_text}

Based on these posts:
1. What are the 3 biggest themes or trends?
2. What are people most frustrated about?
3. What tools or products are getting the most attention?
4. Any emerging opportunities you spot for a developer/maker?

Be specific, cite post titles."""
        }]
    )
    print(response.content[0].text)


# ─────────────────────────────────────────────
# 4. LLM AS SQL AGENT (text-to-SQL)
# ─────────────────────────────────────────────

def llm_sql_agent_example():
    """
    Let Claude write and execute SQL against your database.
    Requires: pip install anthropic
    """
    import anthropic

    SCHEMA = """
    Table: posts
    Columns: id, subreddit, title, author, upvotes, upvote_ratio, num_comments,
             permalink, external_url, selftext, flair, created_utc, scraped_date, scraped_at
    """

    question = "Which subreddit has the highest average engagement (upvotes + comments) this week?"

    client = anthropic.Anthropic()
    response = client.messages.create(
        model="claude-sonnet-4-20250514",
        max_tokens=256,
        messages=[{
            "role": "user",
            "content": f"""Given this SQLite schema:
{SCHEMA}

Write a single SQL query to answer: {question}
Return ONLY the SQL, no explanation."""
        }]
    )

    sql = response.content[0].text.strip().strip("`").replace("sql\n", "")
    print(f"  Generated SQL: {sql}\n")

    # Execute it
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        results = conn.execute(sql).fetchall()
        for row in results:
            print(f"  {dict(row)}")
    except Exception as e:
        print(f"  SQL error: {e}")
    conn.close()


# ─────────────────────────────────────────────

if __name__ == "__main__":
    print("=" * 60)
    print("1. Raw SQLite queries")
    print("=" * 60)
    raw_sqlite_examples()

    print()
    print("=" * 60)
    print("2. Pandas DataFrame analysis")
    print("=" * 60)
    try:
        pandas_examples()
    except ImportError:
        print("  [skipped — install pandas: pip install pandas]")

    print()
    print("=" * 60)
    print("3. LLM query (requires ANTHROPIC_API_KEY)")
    print("=" * 60)
    if os.environ.get("ANTHROPIC_API_KEY"):
        llm_query_example()
    else:
        print("  [skipped — set ANTHROPIC_API_KEY to run]")

    print()
    print("=" * 60)
    print("4. LLM SQL agent (requires ANTHROPIC_API_KEY)")
    print("=" * 60)
    if os.environ.get("ANTHROPIC_API_KEY"):
        llm_sql_agent_example()
    else:
        print("  [skipped — set ANTHROPIC_API_KEY to run]")
