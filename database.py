"""
database.py — SQLite Database Layer for HelloTalk-like app
"""

import os
import sqlite3
import uuid
from datetime import datetime, timezone


DB_PATH = os.environ.get("DB_PATH", "hellotalk.db")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _uuid() -> str:
    return str(uuid.uuid4())


class DatabaseManager:
    def __init__(self, db_path: str = DB_PATH):
        self.db_path = db_path
        self.conn = sqlite3.connect(db_path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA foreign_keys=ON")

    # ------------------------------------------------------------------ #
    #  Schema                                                              #
    # ------------------------------------------------------------------ #
    def init_db(self):
        c = self.conn
        c.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id              TEXT PRIMARY KEY,
                username        TEXT NOT NULL UNIQUE,
                email           TEXT NOT NULL UNIQUE,
                password_hash   TEXT NOT NULL,
                display_name    TEXT,
                bio             TEXT DEFAULT '',
                avatar_url      TEXT DEFAULT '',
                native_lang     TEXT DEFAULT '',
                learning_lang   TEXT DEFAULT '',
                followers_count INTEGER DEFAULT 0,
                following_count INTEGER DEFAULT 0,
                posts_count     INTEGER DEFAULT 0,
                created_at      TEXT NOT NULL,
                is_online       INTEGER DEFAULT 0,
                last_seen       TEXT
            );

            CREATE TABLE IF NOT EXISTS posts (
                id             TEXT PRIMARY KEY,
                user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                content        TEXT NOT NULL,
                media_url      TEXT DEFAULT '',
                media_type     TEXT DEFAULT '',
                likes_count    INTEGER DEFAULT 0,
                comments_count INTEGER DEFAULT 0,
                created_at     TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_posts_user_id    ON posts(user_id);
            CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts(created_at DESC);

            CREATE TABLE IF NOT EXISTS likes (
                id         TEXT PRIMARY KEY,
                post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
                user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                UNIQUE(post_id, user_id)
            );
            CREATE INDEX IF NOT EXISTS idx_likes_post_id ON likes(post_id);
            CREATE INDEX IF NOT EXISTS idx_likes_user_id ON likes(user_id);

            CREATE TABLE IF NOT EXISTS comments (
                id         TEXT PRIMARY KEY,
                post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
                user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                content    TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_comments_post_id ON comments(post_id);

            CREATE TABLE IF NOT EXISTS follows (
                id           TEXT PRIMARY KEY,
                follower_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                following_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at   TEXT NOT NULL,
                UNIQUE(follower_id, following_id)
            );
            CREATE INDEX IF NOT EXISTS idx_follows_follower  ON follows(follower_id);
            CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id);

            CREATE TABLE IF NOT EXISTS conversations (
                id                   TEXT PRIMARY KEY,
                user1_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                user2_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                last_message_at      TEXT,
                last_message_preview TEXT DEFAULT '',
                unread_count_user1   INTEGER DEFAULT 0,
                unread_count_user2   INTEGER DEFAULT 0,
                UNIQUE(user1_id, user2_id)
            );
            CREATE INDEX IF NOT EXISTS idx_conv_user1 ON conversations(user1_id);
            CREATE INDEX IF NOT EXISTS idx_conv_user2 ON conversations(user2_id);

            CREATE TABLE IF NOT EXISTS messages (
                id              TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                sender_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                content         TEXT NOT NULL,
                media_url       TEXT DEFAULT '',
                is_read         INTEGER DEFAULT 0,
                created_at      TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_messages_conv_id ON messages(conversation_id);
            CREATE INDEX IF NOT EXISTS idx_messages_sender  ON messages(sender_id);
        """)
        c.commit()

    # ------------------------------------------------------------------ #
    #  Users                                                               #
    # ------------------------------------------------------------------ #
    def create_user(self, username: str, email: str, password_hash: str,
                    display_name: str = "", native_lang: str = "",
                    learning_lang: str = "") -> dict:
        uid = _uuid()
        now = _now()
        display_name = display_name or username
        self.conn.execute(
            """INSERT INTO users
               (id, username, email, password_hash, display_name,
                native_lang, learning_lang, created_at)
               VALUES (?,?,?,?,?,?,?,?)""",
            (uid, username, email, password_hash, display_name,
             native_lang, learning_lang, now)
        )
        self.conn.commit()
        return self.get_user_by_id(uid)

    def get_user_by_id(self, user_id: str) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM users WHERE id=?", (user_id,)
        ).fetchone()
        return dict(row) if row else None

    def get_user_by_username(self, username: str) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM users WHERE username=?", (username,)
        ).fetchone()
        return dict(row) if row else None

    def get_user_by_email(self, email: str) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM users WHERE email=?", (email,)
        ).fetchone()
        return dict(row) if row else None

    def update_user_profile(self, user_id: str, **fields) -> dict | None:
        allowed = {"display_name", "bio", "avatar_url",
                   "native_lang", "learning_lang"}
        updates = {k: v for k, v in fields.items() if k in allowed}
        if not updates:
            return self.get_user_by_id(user_id)
        set_clause = ", ".join(f"{k}=?" for k in updates)
        values = list(updates.values()) + [user_id]
        self.conn.execute(
            f"UPDATE users SET {set_clause} WHERE id=?", values
        )
        self.conn.commit()
        return self.get_user_by_id(user_id)

    def update_online_status(self, user_id: str, is_online: bool):
        now = _now()
        self.conn.execute(
            "UPDATE users SET is_online=?, last_seen=? WHERE id=?",
            (1 if is_online else 0, now, user_id)
        )
        self.conn.commit()

    # ------------------------------------------------------------------ #
    #  Posts                                                               #
    # ------------------------------------------------------------------ #
    def create_post(self, user_id: str, content: str,
                    media_url: str = "", media_type: str = "") -> dict:
        pid = _uuid()
        now = _now()
        self.conn.execute(
            """INSERT INTO posts (id, user_id, content, media_url, media_type, created_at)
               VALUES (?,?,?,?,?,?)""",
            (pid, user_id, content, media_url, media_type, now)
        )
        self.conn.execute(
            "UPDATE users SET posts_count = posts_count + 1 WHERE id=?",
            (user_id,)
        )
        self.conn.commit()
        return self._get_post_with_user(pid)

    def _get_post_with_user(self, post_id: str) -> dict | None:
        row = self.conn.execute(
            """SELECT p.*, u.username, u.display_name, u.avatar_url
               FROM posts p JOIN users u ON p.user_id=u.id
               WHERE p.id=?""",
            (post_id,)
        ).fetchone()
        return dict(row) if row else None

    def get_feed_posts(self, user_id: str, page: int = 1, limit: int = 20) -> list[dict]:
        offset = (page - 1) * limit
        rows = self.conn.execute(
            """SELECT p.*, u.username, u.display_name, u.avatar_url
               FROM posts p
               JOIN users u ON p.user_id = u.id
               WHERE p.user_id IN (
                   SELECT following_id FROM follows WHERE follower_id=?
               ) OR p.user_id = ?
               ORDER BY p.created_at DESC
               LIMIT ? OFFSET ?""",
            (user_id, user_id, limit, offset)
        ).fetchall()
        return [dict(r) for r in rows]

    def get_user_posts(self, user_id: str) -> list[dict]:
        rows = self.conn.execute(
            """SELECT p.*, u.username, u.display_name, u.avatar_url
               FROM posts p JOIN users u ON p.user_id=u.id
               WHERE p.user_id=?
               ORDER BY p.created_at DESC""",
            (user_id,)
        ).fetchall()
        return [dict(r) for r in rows]

    def get_explore_posts(self, page: int = 1, limit: int = 20) -> list[dict]:
        offset = (page - 1) * limit
        rows = self.conn.execute(
            """SELECT p.*, u.username, u.display_name, u.avatar_url
               FROM posts p JOIN users u ON p.user_id=u.id
               ORDER BY p.created_at DESC
               LIMIT ? OFFSET ?""",
            (limit, offset)
        ).fetchall()
        return [dict(r) for r in rows]

    def delete_post(self, post_id: str, user_id: str) -> bool:
        cur = self.conn.execute(
            "DELETE FROM posts WHERE id=? AND user_id=?", (post_id, user_id)
        )
        if cur.rowcount:
            self.conn.execute(
                "UPDATE users SET posts_count = MAX(0, posts_count - 1) WHERE id=?",
                (user_id,)
            )
            self.conn.commit()
            return True
        return False

    # ------------------------------------------------------------------ #
    #  Likes                                                               #
    # ------------------------------------------------------------------ #
    def toggle_like(self, post_id: str, user_id: str) -> bool:
        """Returns True if now liked, False if unliked."""
        existing = self.conn.execute(
            "SELECT id FROM likes WHERE post_id=? AND user_id=?",
            (post_id, user_id)
        ).fetchone()
        if existing:
            self.conn.execute(
                "DELETE FROM likes WHERE post_id=? AND user_id=?",
                (post_id, user_id)
            )
            self.conn.execute(
                "UPDATE posts SET likes_count = MAX(0, likes_count - 1) WHERE id=?",
                (post_id,)
            )
            self.conn.commit()
            return False
        else:
            self.conn.execute(
                "INSERT INTO likes (id, post_id, user_id, created_at) VALUES (?,?,?,?)",
                (_uuid(), post_id, user_id, _now())
            )
            self.conn.execute(
                "UPDATE posts SET likes_count = likes_count + 1 WHERE id=?",
                (post_id,)
            )
            self.conn.commit()
            return True

    # ------------------------------------------------------------------ #
    #  Comments                                                            #
    # ------------------------------------------------------------------ #
    def get_comments(self, post_id: str) -> list[dict]:
        rows = self.conn.execute(
            """SELECT c.*, u.username, u.display_name, u.avatar_url
               FROM comments c JOIN users u ON c.user_id=u.id
               WHERE c.post_id=?
               ORDER BY c.created_at ASC""",
            (post_id,)
        ).fetchall()
        return [dict(r) for r in rows]

    def create_comment(self, post_id: str, user_id: str, content: str) -> dict:
        cid = _uuid()
        now = _now()
        self.conn.execute(
            "INSERT INTO comments (id, post_id, user_id, content, created_at) VALUES (?,?,?,?,?)",
            (cid, post_id, user_id, content, now)
        )
        self.conn.execute(
            "UPDATE posts SET comments_count = comments_count + 1 WHERE id=?",
            (post_id,)
        )
        self.conn.commit()
        row = self.conn.execute(
            """SELECT c.*, u.username, u.display_name, u.avatar_url
               FROM comments c JOIN users u ON c.user_id=u.id
               WHERE c.id=?""",
            (cid,)
        ).fetchone()
        return dict(row)

    # ------------------------------------------------------------------ #
    #  Follows                                                             #
    # ------------------------------------------------------------------ #
    def toggle_follow(self, follower_id: str, following_id: str) -> bool:
        """Returns True if now following, False if unfollowed."""
        if follower_id == following_id:
            return False
        existing = self.conn.execute(
            "SELECT id FROM follows WHERE follower_id=? AND following_id=?",
            (follower_id, following_id)
        ).fetchone()
        if existing:
            self.conn.execute(
                "DELETE FROM follows WHERE follower_id=? AND following_id=?",
                (follower_id, following_id)
            )
            self.conn.execute(
                "UPDATE users SET following_count = MAX(0, following_count - 1) WHERE id=?",
                (follower_id,)
            )
            self.conn.execute(
                "UPDATE users SET followers_count = MAX(0, followers_count - 1) WHERE id=?",
                (following_id,)
            )
            self.conn.commit()
            return False
        else:
            self.conn.execute(
                "INSERT INTO follows (id, follower_id, following_id, created_at) VALUES (?,?,?,?)",
                (_uuid(), follower_id, following_id, _now())
            )
            self.conn.execute(
                "UPDATE users SET following_count = following_count + 1 WHERE id=?",
                (follower_id,)
            )
            self.conn.execute(
                "UPDATE users SET followers_count = followers_count + 1 WHERE id=?",
                (following_id,)
            )
            self.conn.commit()
            return True

    def get_followers(self, user_id: str) -> list[dict]:
        rows = self.conn.execute(
            """SELECT u.id, u.username, u.display_name, u.avatar_url,
                      u.native_lang, u.learning_lang
               FROM follows f JOIN users u ON f.follower_id=u.id
               WHERE f.following_id=?
               ORDER BY f.created_at DESC""",
            (user_id,)
        ).fetchall()
        return [dict(r) for r in rows]

    def get_following(self, user_id: str) -> list[dict]:
        rows = self.conn.execute(
            """SELECT u.id, u.username, u.display_name, u.avatar_url,
                      u.native_lang, u.learning_lang
               FROM follows f JOIN users u ON f.following_id=u.id
               WHERE f.follower_id=?
               ORDER BY f.created_at DESC""",
            (user_id,)
        ).fetchall()
        return [dict(r) for r in rows]

    # ------------------------------------------------------------------ #
    #  Conversations & Messages                                            #
    # ------------------------------------------------------------------ #
    def get_or_create_conversation(self, user1_id: str, user2_id: str) -> dict:
        # Canonical order: smaller id first
        a, b = sorted([user1_id, user2_id])
        row = self.conn.execute(
            "SELECT * FROM conversations WHERE user1_id=? AND user2_id=?",
            (a, b)
        ).fetchone()
        if row:
            return dict(row)
        cid = _uuid()
        now = _now()
        self.conn.execute(
            """INSERT INTO conversations
               (id, user1_id, user2_id, last_message_at)
               VALUES (?,?,?,?)""",
            (cid, a, b, now)
        )
        self.conn.commit()
        return dict(self.conn.execute(
            "SELECT * FROM conversations WHERE id=?", (cid,)
        ).fetchone())

    def get_conversations(self, user_id: str) -> list[dict]:
        rows = self.conn.execute(
            """SELECT c.*,
                      u1.username AS user1_username, u1.display_name AS user1_display_name,
                      u1.avatar_url AS user1_avatar,
                      u2.username AS user2_username, u2.display_name AS user2_display_name,
                      u2.avatar_url AS user2_avatar
               FROM conversations c
               JOIN users u1 ON c.user1_id=u1.id
               JOIN users u2 ON c.user2_id=u2.id
               WHERE c.user1_id=? OR c.user2_id=?
               ORDER BY c.last_message_at DESC""",
            (user_id, user_id)
        ).fetchall()
        return [dict(r) for r in rows]

    def get_messages(self, conversation_id: str,
                     page: int = 1, limit: int = 50) -> list[dict]:
        offset = (page - 1) * limit
        rows = self.conn.execute(
            """SELECT m.*, u.username, u.display_name, u.avatar_url
               FROM messages m JOIN users u ON m.sender_id=u.id
               WHERE m.conversation_id=?
               ORDER BY m.created_at DESC
               LIMIT ? OFFSET ?""",
            (conversation_id, limit, offset)
        ).fetchall()
        return [dict(r) for r in reversed(rows)]

    def create_message(self, conversation_id: str, sender_id: str,
                       content: str, media_url: str = "") -> dict:
        mid = _uuid()
        now = _now()
        self.conn.execute(
            """INSERT INTO messages
               (id, conversation_id, sender_id, content, media_url, created_at)
               VALUES (?,?,?,?,?,?)""",
            (mid, conversation_id, sender_id, content, media_url, now)
        )
        # Update conversation preview
        preview = content[:100] if content else "[media]"
        # Determine which user is user1 / user2 to bump unread
        conv = self.conn.execute(
            "SELECT user1_id, user2_id FROM conversations WHERE id=?",
            (conversation_id,)
        ).fetchone()
        if conv:
            if sender_id == conv["user1_id"]:
                self.conn.execute(
                    """UPDATE conversations
                       SET last_message_at=?, last_message_preview=?,
                           unread_count_user2 = unread_count_user2 + 1
                       WHERE id=?""",
                    (now, preview, conversation_id)
                )
            else:
                self.conn.execute(
                    """UPDATE conversations
                       SET last_message_at=?, last_message_preview=?,
                           unread_count_user1 = unread_count_user1 + 1
                       WHERE id=?""",
                    (now, preview, conversation_id)
                )
        self.conn.commit()
        row = self.conn.execute(
            """SELECT m.*, u.username, u.display_name, u.avatar_url
               FROM messages m JOIN users u ON m.sender_id=u.id
               WHERE m.id=?""",
            (mid,)
        ).fetchone()
        return dict(row)

    def mark_messages_read(self, conversation_id: str, user_id: str):
        self.conn.execute(
            """UPDATE messages SET is_read=1
               WHERE conversation_id=? AND sender_id!=? AND is_read=0""",
            (conversation_id, user_id)
        )
        # Reset unread counter for the reading user
        conv = self.conn.execute(
            "SELECT user1_id FROM conversations WHERE id=?",
            (conversation_id,)
        ).fetchone()
        if conv:
            if user_id == conv["user1_id"]:
                self.conn.execute(
                    "UPDATE conversations SET unread_count_user1=0 WHERE id=?",
                    (conversation_id,)
                )
            else:
                self.conn.execute(
                    "UPDATE conversations SET unread_count_user2=0 WHERE id=?",
                    (conversation_id,)
                )
        self.conn.commit()

    # ------------------------------------------------------------------ #
    #  Search                                                              #
    # ------------------------------------------------------------------ #
    def search_users(self, query: str) -> list[dict]:
        q = f"%{query}%"
        rows = self.conn.execute(
            """SELECT id, username, display_name, avatar_url,
                      native_lang, learning_lang, followers_count
               FROM users
               WHERE username LIKE ? OR display_name LIKE ?
               ORDER BY followers_count DESC
               LIMIT 50""",
            (q, q)
        ).fetchall()
        return [dict(r) for r in rows]


# Module-level singleton
_manager: DatabaseManager | None = None


def get_db() -> DatabaseManager:
    global _manager
    if _manager is None:
        _manager = DatabaseManager()
    return _manager


def init_db():
    get_db().init_db()
