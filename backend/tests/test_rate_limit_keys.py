"""Who a request is counted against.

The first entry of X-Forwarded-For is whatever the client typed, so changing it
gave unlimited tries at a staff PIN. The other direction matters as much:
everybody on a venue's wifi has one address, and must not share one allowance.

No database: the limiter answers before anything is looked up, so a small app
using the real key functions is enough.
"""
import httpx
import pytest
from fastapi import FastAPI, Request
from httpx import ASGITransport
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.config import settings
from app.utils.limiter import client_ip


def _app() -> FastAPI:
    app = FastAPI()
    limiter = Limiter(key_func=client_ip)  # as app.utils.limiter builds it
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

    @app.post("/pin")
    @limiter.limit("3/minute")
    async def pin(request: Request):
        return {}

    @app.post("/orders/{table}")
    @limiter.limit("3/minute")
    async def order(request: Request, table: str):
        return {}

    return app


async def _post_all(calls):
    async with httpx.AsyncClient(transport=ASGITransport(app=_app()), base_url="http://t") as c:
        return [(await c.post(path, headers=headers)).status_code for path, headers in calls]


@pytest.mark.asyncio
async def test_a_made_up_address_does_not_buy_more_pin_tries_on_render(monkeypatch):
    monkeypatch.setattr(settings, "RENDER", True)
    codes = await _post_all(
        ("/pin", {"x-forwarded-for": f"203.0.113.{n}, 10.0.0.1", "cf-connecting-ip": "198.51.100.7"})
        for n in range(5)
    )
    assert codes == [200, 200, 200, 429, 429]


@pytest.mark.asyncio
async def test_nor_behind_our_own_proxy(monkeypatch):
    """Caddy adds the real address last. CF-Connecting-IP is not its header, so
    there it is only another thing a client can make up."""
    monkeypatch.setattr(settings, "RENDER", False)
    codes = await _post_all(
        ("/pin", {"x-forwarded-for": f"203.0.113.{n}, 198.51.100.7", "cf-connecting-ip": f"203.0.113.{n}"})
        for n in range(5)
    )
    assert codes == [200, 200, 200, 429, 429]


@pytest.mark.asyncio
async def test_different_people_are_counted_apart(monkeypatch):
    monkeypatch.setattr(settings, "RENDER", True)
    codes = await _post_all(
        ("/pin", {"cf-connecting-ip": f"198.51.100.{n}"}) for n in range(5)
    )
    assert codes == [200] * 5


@pytest.mark.asyncio
async def test_one_busy_table_does_not_use_up_the_rooms_orders():
    codes = await _post_all([("/orders/a", {})] * 4 + [("/orders/b", {})] * 3)
    assert codes == [200, 200, 200, 429, 200, 200, 200]
