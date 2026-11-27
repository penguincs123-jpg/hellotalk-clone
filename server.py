"""
server.py — aiohttp REST API + WebSocket server for HelloTalk-like app
"""

import asyncio
import json
import os
import uuid
from functools import wraps
from pathlib import Path

from aiohttp import web
import aiohttp

import auth
import database
import voice_rooms

# ------------------------------------------------------------------ #
#  Globals                                                             #
# ------------------------------------------------------------------ #

BASE_DIR = Path(__file__).parent
UPLOAD_DIR = BASE_DIR / "static" / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

ALLOWED_IMAGE_EXT = {".jpg", ".jpeg", ".png", ".gif", ".webp"}
ALLOWED_VIDEO_EXT = {".mp4"}
ALLOWED_EXT = ALLOWED_IMAGE_EXT | ALLOWED_VIDEO_EXT

# user_id → WebSocketResponse
online_users: dict[str, web.WebSocketResponse] = {}


# ------------------------------------------------------------------ #
#  Helpers                                                             #
# ------------------------------------------------------------------ #

def json_response(data, status: int = 200) -> web.Response:
    return web.Response(
        text=json.dumps(data, default=str),
        status=status,
        content_type="application/json",
        headers=cors_headers(),
    )


def error_response(message: str, status: int = 400) -> web.Response:
    return json_response({"error": message}, status)


def cors_headers() -> dict:
    return {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
    }


def sanitize_user(user: dict) -> dict:
    """Remove password_hash from user dict before sending."""
    if user:
        user = dict(user)
        user.pop("password_hash", None)
    return user


# ------------------------------------------------------------------ #
#  Auth middleware / decorator                                         #
# ------------------------------------------------------------------ #

def require_auth(handler):
    @wraps(handler)
    async def wrapper(request: web.Request):
        auth_header = request.headers.get("Authorization", "")
        token = None
        if auth_header.startswith("Bearer "):
            token = auth_header[7:]
        if not token:
            return error_response("Missing or invalid token", 401)
        user_id = auth.verify_token(token)
        if not user_id:
            return error_response("Invalid or expired token", 401)
        request["user_id"] = user_id
        return await handler(request)
    return wrapper


# ------------------------------------------------------------------ #
#  CORS preflight                                                      #
# ------------------------------------------------------------------ #

async def options_handler(request: web.Request) -> web.Response:
    return web.Response(headers=cors_headers())


# ------------------------------------------------------------------ #
#  Auth routes                                                         #
# ------------------------------------------------------------------ #

async def register(request: web.Request) -> web.Response:
    try:
        data = await request.json()
    except Exception:
        return error_response("Invalid JSON")

    required = ["username", "email", "password"]
    for field in required:
        if not data.get(field):
            return error_response(f"Missing field: {field}")

    db = database.get_db()

    if db.get_user_by_username(data["username"]):
        return error_response("Username already taken", 409)
    if db.get_user_by_email(data["email"]):
        return error_response("Email already registered", 409)

    password_hash = auth.hash_password(data["password"])
    try:
        user = db.create_user(
            username=data["username"],
            email=data["email"],
            password_hash=password_hash,
            display_name=data.get("display_name", ""),
            native_lang=data.get("native_lang", ""),
            learning_lang=data.get("learning_lang", ""),
        )
    except Exception as e:
        return error_response(str(e), 500)

    token = auth.create_token(user["id"])
    return json_response({"token": token, "user": sanitize_user(user)}, 201)


async def login(request: web.Request) -> web.Response:
    try:
        data = await request.json()
    except Exception:
        return error_response("Invalid JSON")

    email = data.get("email", "")
    password = data.get("password", "")
    if not email or not password:
        return error_response("Missing email or password")

    db = database.get_db()
    user = db.get_user_by_email(email)
    if not user or not auth.verify_password(password, user["password_hash"]):
        return error_response("Invalid credentials", 401)

    token = auth.create_token(user["id"])
    return json_response({"token": token, "user": sanitize_user(user)})


@require_auth
async def me(request: web.Request) -> web.Response:
    db = database.get_db()
    user = db.get_user_by_id(request["user_id"])
    if not user:
        return error_response("User not found", 404)
    return json_response({"user": sanitize_user(user)})


# ------------------------------------------------------------------ #
#  User routes                                                         #
# ------------------------------------------------------------------ #

async def get_user(request: web.Request) -> web.Response:
    user_id = request.match_info["user_id"]
    db = database.get_db()
    user = db.get_user_by_id(user_id)
    if not user:
        return error_response("User not found", 404)
    posts = db.get_user_posts(user_id)
    return json_response({"user": sanitize_user(user), "posts": posts})


@require_auth
async def update_me(request: web.Request) -> web.Response:
    try:
        data = await request.json()
    except Exception:
        return error_response("Invalid JSON")

    db = database.get_db()
    user = db.update_user_profile(
        request["user_id"],
        display_name=data.get("display_name"),
        bio=data.get("bio"),
        avatar_url=data.get("avatar_url"),
        native_lang=data.get("native_lang"),
        learning_lang=data.get("learning_lang"),
    )
    return json_response({"user": sanitize_user(user)})


@require_auth
async def toggle_follow(request: web.Request) -> web.Response:
    target_id = request.match_info["user_id"]
    follower_id = request["user_id"]
    if target_id == follower_id:
        return error_response("Cannot follow yourself")
    db = database.get_db()
    following = db.toggle_follow(follower_id, target_id)
    return json_response({"following": following})


async def search_users(request: web.Request) -> web.Response:
    query = request.rel_url.query.get("q", "").strip()
    if not query:
        return json_response({"users": []})
    db = database.get_db()
    users = db.search_users(query)
    return json_response({"users": users})


async def get_followers(request: web.Request) -> web.Response:
    user_id = request.match_info["user_id"]
    db = database.get_db()
    followers = db.get_followers(user_id)
    return json_response({"followers": followers})


async def get_following(request: web.Request) -> web.Response:
    user_id = request.match_info["user_id"]
    db = database.get_db()
    following = db.get_following(user_id)
    return json_response({"following": following})


# ------------------------------------------------------------------ #
#  Feed / Explore                                                      #
# ------------------------------------------------------------------ #

@require_auth
async def feed(request: web.Request) -> web.Response:
    page = int(request.rel_url.query.get("page", 1))
    db = database.get_db()
    posts = db.get_feed_posts(request["user_id"], page=page)
    return json_response({"posts": posts, "page": page})


async def explore(request: web.Request) -> web.Response:
    page = int(request.rel_url.query.get("page", 1))
    db = database.get_db()
    posts = db.get_explore_posts(page=page)
    return json_response({"posts": posts, "page": page})


# ------------------------------------------------------------------ #
#  Post routes                                                         #
# ------------------------------------------------------------------ #

@require_auth
async def create_post(request: web.Request) -> web.Response:
    try:
        data = await request.json()
    except Exception:
        return error_response("Invalid JSON")

    content = data.get("content", "").strip()
    if not content:
        return error_response("Post content is required")

    db = database.get_db()
    post = db.create_post(
        user_id=request["user_id"],
        content=content,
        media_url=data.get("media_url", ""),
        media_type=data.get("media_type", ""),
    )
    return json_response({"post": post}, 201)


@require_auth
async def delete_post(request: web.Request) -> web.Response:
    post_id = request.match_info["post_id"]
    db = database.get_db()
    deleted = db.delete_post(post_id, request["user_id"])
    if not deleted:
        return error_response("Post not found or not yours", 404)
    return json_response({"deleted": True})


@require_auth
async def toggle_like(request: web.Request) -> web.Response:
    post_id = request.match_info["post_id"]
    db = database.get_db()
    liked = db.toggle_like(post_id, request["user_id"])
    return json_response({"liked": liked})


async def get_comments(request: web.Request) -> web.Response:
    post_id = request.match_info["post_id"]
    db = database.get_db()
    comments = db.get_comments(post_id)
    return json_response({"comments": comments})


@require_auth
async def add_comment(request: web.Request) -> web.Response:
    post_id = request.match_info["post_id"]
    try:
        data = await request.json()
    except Exception:
        return error_response("Invalid JSON")

    content = data.get("content", "").strip()
    if not content:
        return error_response("Comment content is required")

    db = database.get_db()
    comment = db.create_comment(post_id, request["user_id"], content)
    return json_response({"comment": comment}, 201)


# ------------------------------------------------------------------ #
#  Conversation / Message routes                                       #
# ------------------------------------------------------------------ #

@require_auth
async def get_conversations(request: web.Request) -> web.Response:
    db = database.get_db()
    convs = db.get_conversations(request["user_id"])
    return json_response({"conversations": convs})


@require_auth
async def get_messages(request: web.Request) -> web.Response:
    conv_id = request.match_info["conv_id"]
    page = int(request.rel_url.query.get("page", 1))
    db = database.get_db()
    messages = db.get_messages(conv_id, page=page)
    return json_response({"messages": messages, "page": page})


# ------------------------------------------------------------------ #
#  File upload                                                         #
# ------------------------------------------------------------------ #

@require_auth
async def upload_file(request: web.Request) -> web.Response:
    try:
        reader = await request.multipart()
        field = await reader.next()
        if not field:
            return error_response("No file provided")

        filename = field.filename or "upload"
        ext = os.path.splitext(filename)[1].lower()
        if ext not in ALLOWED_EXT:
            return error_response(
                f"File type not allowed. Allowed: {', '.join(ALLOWED_EXT)}"
            )

        new_filename = f"{uuid.uuid4()}{ext}"
        dest = UPLOAD_DIR / new_filename

        with open(dest, "wb") as f:
            while True:
                chunk = await field.read_chunk(65536)
                if not chunk:
                    break
                f.write(chunk)

        url = f"/static/uploads/{new_filename}"
        return json_response({"url": url}, 201)

    except Exception as e:
        return error_response(f"Upload failed: {e}", 500)


# ------------------------------------------------------------------ #
#  WebSocket                                                           #
# ------------------------------------------------------------------ #

async def _send_ws(ws: web.WebSocketResponse, data: dict):
    try:
        await ws.send_str(json.dumps(data, default=str))
    except Exception:
        pass


async def _broadcast_to_conversation_partner(
    conversation_id: str, sender_id: str, event: dict
):
    """Find the other user in conversation and send if online."""
    db = database.get_db()
    # Pull conversation from DB
    row = db.conn.execute(
        "SELECT user1_id, user2_id FROM conversations WHERE id=?",
        (conversation_id,)
    ).fetchone()
    if not row:
        return
    other_id = row["user2_id"] if row["user1_id"] == sender_id else row["user1_id"]
    if other_id in online_users:
        await _send_ws(online_users[other_id], event)


async def websocket_handler(request: web.Request) -> web.WebSocketResponse:
    token = request.rel_url.query.get("token", "")
    user_id = auth.verify_token(token)
    if not user_id:
        raise web.HTTPUnauthorized(reason="Invalid token")

    ws = web.WebSocketResponse(heartbeat=30)
    await ws.prepare(request)

    # Mark online
    online_users[user_id] = ws
    db = database.get_db()
    db.update_online_status(user_id, True)

    # Notify conversation partners that user is online
    convs = db.get_conversations(user_id)
    for conv in convs:
        other_id = conv["user2_id"] if conv["user1_id"] == user_id else conv["user1_id"]
        if other_id in online_users:
            await _send_ws(online_users[other_id], {
                "event": "user_online",
                "user_id": user_id,
            })

    try:
        async for msg in ws:
            if msg.type == aiohttp.WSMsgType.TEXT:
                try:
                    data = json.loads(msg.data)
                except json.JSONDecodeError:
                    await _send_ws(ws, {"event": "error", "message": "Invalid JSON"})
                    continue

                action = data.get("action", "")

                if action == "ping":
                    await _send_ws(ws, {"event": "pong"})

                elif action == "send_message":
                    conv_id = data.get("conversation_id") or ""
                    receiver_id = data.get("receiver_id") or ""
                    content = (data.get("content") or "").strip()
                    media_url = data.get("media_url") or ""
                    if not conv_id and receiver_id:
                        conv = db.get_or_create_conversation(user_id, receiver_id)
                        conv_id = conv["id"]
                    if not conv_id or not content:
                        await _send_ws(ws, {"event": "error", "message": "conversation_id and content required"})
                        continue

                    message = db.create_message(conv_id, user_id, content, media_url)
                    event = {"event": "new_message", "message": message}

                    # Send to sender
                    await _send_ws(ws, event)
                    # Send to partner if online
                    await _broadcast_to_conversation_partner(conv_id, user_id, event)

                elif action == "typing":
                    conv_id = data.get("conversation_id", "")
                    if conv_id:
                        await _broadcast_to_conversation_partner(conv_id, user_id, {
                            "event": "typing",
                            "conversation_id": conv_id,
                            "user_id": user_id,
                        })

                elif action == "mark_read":
                    conv_id = data.get("conversation_id", "")
                    if conv_id:
                        db.mark_messages_read(conv_id, user_id)
                        await _send_ws(ws, {
                            "event": "messages_read",
                            "conversation_id": conv_id,
                        })

                else:
                    await _send_ws(ws, {"event": "error", "message": f"Unknown action: {action}"})

            elif msg.type in (aiohttp.WSMsgType.ERROR, aiohttp.WSMsgType.CLOSE):
                break

    finally:
        # Clean up
        online_users.pop(user_id, None)
        db.update_online_status(user_id, False)

        # Notify partners that user is offline
        convs = db.get_conversations(user_id)
        for conv in convs:
            other_id = conv["user2_id"] if conv["user1_id"] == user_id else conv["user1_id"]
            if other_id in online_users:
                await _send_ws(online_users[other_id], {
                    "event": "user_offline",
                    "user_id": user_id,
                })

    return ws


# ------------------------------------------------------------------ #
#  CORS middleware                                                      #
# ------------------------------------------------------------------ #

@web.middleware
async def cors_middleware(request: web.Request, handler):
    if request.method == "OPTIONS":
        return web.Response(headers=cors_headers())
    try:
        response = await handler(request)
    except web.HTTPException as ex:
        response = web.Response(
            text=json.dumps({"error": ex.reason}),
            status=ex.status,
            content_type="application/json",
        )
    for key, val in cors_headers().items():
        response.headers[key] = val
    return response


# ------------------------------------------------------------------ #
#  App setup                                                           #
# ------------------------------------------------------------------ #

async def on_startup(app: web.Application):
    database.init_db()
    print("Database initialized.")
    print(f"Uploads directory: {UPLOAD_DIR}")


async def index_handler(request: web.Request) -> web.Response:
    return web.FileResponse(BASE_DIR / "static" / "index.html")


async def voice_index_handler(request: web.Request) -> web.Response:
    return web.FileResponse(BASE_DIR / "static" / "voice" / "index.html")


async def health_handler(request: web.Request) -> web.Response:
    return json_response({"status": "ok", "online_users": len(online_users)})


@require_auth
async def create_or_send_conversation(request: web.Request) -> web.Response:
    user_id = request["user_id"]
    try:
        body = await request.json()
    except Exception:
        return error_response("Invalid JSON body")
    receiver_id = body.get("receiver_id", "")
    content = (body.get("content") or "").strip()
    media_url = body.get("media_url", "")
    if not receiver_id:
        return error_response("receiver_id required")
    db = database.get_db()
    conv = db.get_or_create_conversation(user_id, receiver_id)
    if content:
        msg = db.create_message(conv["id"], user_id, content, media_url)
        return json_response(msg, 201)
    return json_response(conv, 200)


@require_auth
async def post_message_http(request: web.Request) -> web.Response:
    user_id = request["user_id"]
    conv_id = request.match_info["conv_id"]
    try:
        body = await request.json()
    except Exception:
        return error_response("Invalid JSON body")
    content = (body.get("content") or "").strip()
    media_url = body.get("media_url", "")
    if not content:
        return error_response("content required")
    db = database.get_db()
    msg = db.create_message(conv_id, user_id, content, media_url)
    return json_response(msg, 201)


def create_app() -> web.Application:
    app = web.Application(middlewares=[cors_middleware], client_max_size=20 * 1024 * 1024)
    app.on_startup.append(on_startup)

    # Serve index, voice room, health, and static files
    app.router.add_get("/", index_handler)
    app.router.add_get("/voice", voice_index_handler)
    app.router.add_get("/health", health_handler)
    app.router.add_static("/static", BASE_DIR / "static", show_index=False)

    # Auth
    app.router.add_post("/api/auth/register", register)
    app.router.add_post("/api/auth/login", login)
    app.router.add_get("/api/auth/me", me)

    # Users
    app.router.add_get("/api/users/search", search_users)
    app.router.add_get("/api/users/me", update_me)   # PUT below
    app.router.add_put("/api/users/me", update_me)
    app.router.add_get("/api/users/{user_id}", get_user)
    app.router.add_post("/api/users/{user_id}/follow", toggle_follow)
    app.router.add_get("/api/users/{user_id}/followers", get_followers)
    app.router.add_get("/api/users/{user_id}/following", get_following)

    # Feed / explore
    app.router.add_get("/api/feed", feed)
    app.router.add_get("/api/explore", explore)

    # Posts
    app.router.add_post("/api/posts", create_post)
    app.router.add_delete("/api/posts/{post_id}", delete_post)
    app.router.add_post("/api/posts/{post_id}/like", toggle_like)
    app.router.add_get("/api/posts/{post_id}/comments", get_comments)
    app.router.add_post("/api/posts/{post_id}/comments", add_comment)

    # Conversations / messages
    app.router.add_get("/api/conversations", get_conversations)
    app.router.add_post("/api/conversations", create_or_send_conversation)
    app.router.add_get("/api/conversations/{conv_id}/messages", get_messages)
    app.router.add_post("/api/conversations/{conv_id}/messages", post_message_http)

    # Upload
    app.router.add_post("/api/upload", upload_file)

    # WebSocket
    app.router.add_get("/ws", websocket_handler)
    app.router.add_get("/voice_ws", voice_rooms.voice_websocket_handler)

    # OPTIONS preflight for all routes
    app.router.add_route("OPTIONS", "/{path_info:.*}", options_handler)

    return app


if __name__ == "__main__":
    app = create_app()
    port = int(os.environ.get("PORT", 8080))
    print(f"Starting HelloTalk backend on http://0.0.0.0:{port}")
    web.run_app(app, host="0.0.0.0", port=port)
