"""
voice_rooms.py — Real-time Voice Room Manager (WebSocket + WebRTC signaling + RBAC)
"""

import asyncio
import json
import time
import uuid
from aiohttp import web


class VoiceRoomManager:
    def __init__(self):
        self.rooms = {}
        self.clients = {}

    def get_or_create_room(self, room_id: str):
        if room_id not in self.rooms:
            self.rooms[room_id] = {
                "id": room_id,
                "title": room_id,
                "topic": "Live Voice Practice Room",
                "host_id": None,
                "participants": {},
                "hand_raises": {},
                "chat": [],
            }
        return self.rooms[room_id]


voice_mgr = VoiceRoomManager()


def _sanitize_room(room: dict) -> dict:
    participants = {}
    for uid, udata in room["participants"].items():
        participants[uid] = {
            "id": uid,
            "name": udata["name"],
            "role": udata["role"],
            "avatar": udata["avatar"],
            "muted": udata["muted"],
            "speaking": udata["speaking"],
        }
    return {
        "id": room["id"],
        "title": room["title"],
        "topic": room["topic"],
        "host_id": room["host_id"],
        "participants": participants,
        "hand_raises": room["hand_raises"],
    }


async def _broadcast_room(room_id: str, message_dict: dict, exclude_ws=None):
    room = voice_mgr.rooms.get(room_id)
    if not room:
        return
    payload = json.dumps(message_dict)
    tasks = []
    for _, udata in list(room["participants"].items()):
        ws = udata.get("ws")
        if ws and ws != exclude_ws and not ws.closed:
            tasks.append(ws.send_str(payload))
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


async def voice_websocket_handler(request: web.Request) -> web.WebSocketResponse:
    ws = web.WebSocketResponse()
    await ws.prepare(request)

    user_id = str(uuid.uuid4())
    current_room_id = None
    client_info = {
        "id": user_id,
        "ws": ws,
        "name": f"User_{user_id[:4]}",
        "avatar": "/static/avatars/madara_avatar.webp",
        "role": "listener",
        "muted": True,
        "speaking": False,
    }
    voice_mgr.clients[ws] = client_info

    try:
        async for msg in ws:
            if msg.type != web.WSMsgType.TEXT:
                continue
            try:
                data = json.loads(msg.data)
            except json.JSONDecodeError:
                continue

            action = data.get("action")

            if action == "join":
                room_id = data.get("room_id") or "general-voice"
                current_room_id = room_id
                room = voice_mgr.get_or_create_room(room_id)

                client_info["name"] = (data.get("name") or client_info["name"])[:40]
                client_info["avatar"] = data.get("avatar") or client_info["avatar"]

                if room["host_id"] is None:
                    room["host_id"] = user_id
                    client_info["role"] = "host"
                    client_info["muted"] = False
                else:
                    client_info["role"] = "listener"
                    client_info["muted"] = True

                room["participants"][user_id] = client_info

                await ws.send_str(json.dumps({
                    "event": "joined",
                    "user": {
                        "id": user_id,
                        "name": client_info["name"],
                        "role": client_info["role"],
                        "avatar": client_info["avatar"],
                    },
                    "room": _sanitize_room(room),
                }))

                await _broadcast_room(room_id, {
                    "event": "user_joined",
                    "user": {
                        "id": user_id,
                        "name": client_info["name"],
                        "role": client_info["role"],
                        "avatar": client_info["avatar"],
                        "muted": client_info["muted"],
                        "speaking": False,
                    },
                }, exclude_ws=ws)

            elif action == "raise_hand" and current_room_id:
                room = voice_mgr.rooms.get(current_room_id)
                if room and client_info["role"] == "listener":
                    room["hand_raises"][user_id] = {
                        "id": user_id,
                        "name": client_info["name"],
                        "avatar": client_info["avatar"],
                        "time": time.time(),
                    }
                    await _broadcast_room(current_room_id, {
                        "event": "hand_raised",
                        "user_id": user_id,
                        "hand_raise": room["hand_raises"][user_id],
                    })

            elif action == "lower_hand" and current_room_id:
                room = voice_mgr.rooms.get(current_room_id)
                if room and user_id in room["hand_raises"]:
                    del room["hand_raises"][user_id]
                    await _broadcast_room(current_room_id, {
                        "event": "hand_lowered",
                        "user_id": user_id,
                    })

            elif action == "approve_speaker" and current_room_id:
                room = voice_mgr.rooms.get(current_room_id)
                if not room or room["host_id"] != user_id:
                    await ws.send_str(json.dumps({
                        "event": "error",
                        "message": "Only the Host can approve speakers.",
                    }))
                    continue
                target_id = data.get("target_user_id")
                if target_id and target_id in room["participants"]:
                    target_user = room["participants"][target_id]
                    target_user["role"] = "speaker"
                    target_user["muted"] = False
                    room["hand_raises"].pop(target_id, None)
                    await _broadcast_room(current_room_id, {
                        "event": "role_changed",
                        "user_id": target_id,
                        "new_role": "speaker",
                        "muted": False,
                    })

            elif action == "reject_speaker" and current_room_id:
                room = voice_mgr.rooms.get(current_room_id)
                if room and room["host_id"] == user_id:
                    target_id = data.get("target_user_id")
                    if target_id and target_id in room["hand_raises"]:
                        del room["hand_raises"][target_id]
                        await _broadcast_room(current_room_id, {
                            "event": "hand_lowered",
                            "user_id": target_id,
                        })

            elif action == "demote_to_listener" and current_room_id:
                room = voice_mgr.rooms.get(current_room_id)
                target_id = data.get("target_user_id")
                if room and (room["host_id"] == user_id or target_id == user_id):
                    if target_id in room["participants"] and target_id != room["host_id"]:
                        target_user = room["participants"][target_id]
                        target_user["role"] = "listener"
                        target_user["muted"] = True
                        target_user["speaking"] = False
                        await _broadcast_room(current_room_id, {
                            "event": "role_changed",
                            "user_id": target_id,
                            "new_role": "listener",
                            "muted": True,
                        })

            elif action == "toggle_mute" and current_room_id:
                target_id = data.get("target_user_id") or user_id
                room = voice_mgr.rooms.get(current_room_id)
                if room and target_id in room["participants"]:
                    is_host = (room["host_id"] == user_id)
                    target_user = room["participants"][target_id]
                    if (is_host or target_id == user_id) and target_user["role"] in ("host", "speaker"):
                        new_mute = bool(data.get("muted", not target_user["muted"]))
                        target_user["muted"] = new_mute
                        if new_mute:
                            target_user["speaking"] = False
                        await _broadcast_room(current_room_id, {
                            "event": "mute_changed",
                            "user_id": target_id,
                            "muted": new_mute,
                        })

            elif action == "speaking_state" and current_room_id:
                speaking = bool(data.get("speaking", False))
                client_info["speaking"] = speaking
                await _broadcast_room(current_room_id, {
                    "event": "speaking_state",
                    "user_id": user_id,
                    "speaking": speaking,
                }, exclude_ws=ws)

            elif action == "chat_message" and current_room_id:
                text = (data.get("text") or "").strip()[:1000]
                if text:
                    msg_obj = {
                        "id": str(uuid.uuid4())[:8],
                        "user_id": user_id,
                        "name": client_info["name"],
                        "avatar": client_info["avatar"],
                        "role": client_info["role"],
                        "text": text,
                        "time": time.strftime("%H:%M"),
                    }
                    await _broadcast_room(current_room_id, {
                        "event": "chat_message",
                        "message": msg_obj,
                    })

            elif action == "reaction" and current_room_id:
                emoji = (data.get("emoji") or "❤️")[:8]
                await _broadcast_room(current_room_id, {
                    "event": "reaction",
                    "user_id": user_id,
                    "name": client_info["name"],
                    "emoji": emoji,
                })

            elif action == "webrtc_signal" and current_room_id:
                target_id = data.get("target_id")
                signal_data = data.get("signal")
                room = voice_mgr.rooms.get(current_room_id)
                if room and target_id in room["participants"]:
                    target_ws = room["participants"][target_id].get("ws")
                    if target_ws and not target_ws.closed:
                        await target_ws.send_str(json.dumps({
                            "event": "webrtc_signal",
                            "sender_id": user_id,
                            "signal": signal_data,
                        }))
    finally:
        voice_mgr.clients.pop(ws, None)
        if current_room_id and current_room_id in voice_mgr.rooms:
            room = voice_mgr.rooms[current_room_id]
            room["participants"].pop(user_id, None)
            room["hand_raises"].pop(user_id, None)
            if room["host_id"] == user_id:
                remaining = list(room["participants"].keys())
                if remaining:
                    new_host = remaining[0]
                    room["host_id"] = new_host
                    room["participants"][new_host]["role"] = "host"
                    room["participants"][new_host]["muted"] = False
                    await _broadcast_room(current_room_id, {
                        "event": "host_transferred",
                        "new_host_id": new_host,
                    })
                else:
                    room["host_id"] = None
            await _broadcast_room(current_room_id, {
                "event": "user_left",
                "user_id": user_id,
            })

    return ws
