"""
auth.py — Manual JWT Authentication (HS256) using only stdlib
"""

import base64
import hashlib
import hmac
import json
import time

SECRET_KEY = "hellotalk_secret_2024_xK9mP2"
TOKEN_EXPIRY_SECONDS = 30 * 24 * 3600  # 30 days


# ------------------------------------------------------------------ #
#  Password hashing                                                    #
# ------------------------------------------------------------------ #

def hash_password(password: str) -> str:
    """Return SHA-256 hex digest of the password."""
    return hashlib.sha256(password.encode("utf-8")).hexdigest()


def verify_password(password: str, password_hash: str) -> bool:
    return hmac.compare_digest(hash_password(password), password_hash)


# ------------------------------------------------------------------ #
#  JWT helpers                                                         #
# ------------------------------------------------------------------ #

def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(s: str) -> bytes:
    # Re-add padding
    padding = 4 - len(s) % 4
    if padding != 4:
        s += "=" * padding
    return base64.urlsafe_b64decode(s)


def _sign(header_b64: str, payload_b64: str) -> str:
    msg = f"{header_b64}.{payload_b64}".encode("utf-8")
    sig = hmac.new(SECRET_KEY.encode("utf-8"), msg, hashlib.sha256).digest()
    return _b64url_encode(sig)


# ------------------------------------------------------------------ #
#  Public API                                                          #
# ------------------------------------------------------------------ #

def create_token(user_id: str) -> str:
    """Create a signed JWT for user_id with 30-day expiry."""
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {
        "sub": user_id,
        "iat": int(time.time()),
        "exp": int(time.time()) + TOKEN_EXPIRY_SECONDS,
    }
    header_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode())
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode())
    sig = _sign(header_b64, payload_b64)
    return f"{header_b64}.{payload_b64}.{sig}"


def verify_token(token: str) -> str | None:
    """Return user_id if token is valid and not expired, else None."""
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return None
        header_b64, payload_b64, sig = parts
        expected_sig = _sign(header_b64, payload_b64)
        if not hmac.compare_digest(sig, expected_sig):
            return None
        payload = json.loads(_b64url_decode(payload_b64))
        if payload.get("exp", 0) < int(time.time()):
            return None
        return payload.get("sub")
    except Exception:
        return None
