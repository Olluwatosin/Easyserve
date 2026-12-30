from fastapi import Request
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.config import settings


def client_ip(request: Request) -> str:
    """The address to count requests against, as reported by our own proxy.

    Behind a proxy every request's socket address is the proxy, so keying on
    that would throttle everybody as one client. But X-Forwarded-For starts with
    whatever the client chose to send: taking its first entry let anyone reset
    the PIN limit by changing a header, so only what our proxy wrote is used.

    On Render that proxy is Cloudflare, which overwrites CF-Connecting-IP. The
    header means nothing anywhere else, where a client could send it themselves.
    Elsewhere it is Caddy, and the last entry is the one it added.
    """
    forwarded = [
        hop.strip()
        for hop in request.headers.get("x-forwarded-for", "").split(",")
        if hop.strip()
    ]
    if settings.RENDER:
        real = request.headers.get("cf-connecting-ip")
        if real:
            return real.strip()
        # Render adds its own hops at the end, and counting one of those would
        # lock everybody out together.
        if forwarded:
            return forwarded[0]
    elif forwarded:
        return forwarded[-1]
    return get_remote_address(request)


# Each URL is counted separately, which is slowapi's default. Guest URLs name the
# table, so a full room on one wifi address does not share a single allowance.
limiter = Limiter(key_func=client_ip)
