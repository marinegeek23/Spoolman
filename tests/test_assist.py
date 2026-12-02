"""Tests for the barcode and photo assist endpoints, with Anthropic and the product databases mocked."""

import io
import json
from functools import partial
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from spoolman import assist
from spoolman.api.v1 import assist as assist_api
from spoolman.database.database import get_db_session

UPC = "012345678905"  # Valid UPC-A check digit
EAN = "4006381333931"  # Valid EAN-13 check digit

FIELDS = dict.fromkeys(assist.TASKS["filament"].fields)


class FakeClaude:
    """Stands in for assist._call_claude and records what was sent."""

    def __init__(self) -> None:
        """Start with a plain Sunlu PLA result; tests edit self.result to change it."""
        self.calls: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []
        self.result = {
            "fields": {**FIELDS, "vendor": "Sunlu", "material": "PLA"},
            "notes": "Found it.",
            "sources": [{"title": "Sunlu", "url": "https://example.com/sunlu"}],
        }

    async def __call__(self, _api_key: str, params: dict[str, Any], messages: list[dict[str, Any]]) -> Any:  # noqa: ANN401
        """Record the request and return (response, input_tokens, output_tokens, web_searches)."""
        self.calls.append((params, messages))
        response = SimpleNamespace(
            stop_reason="end_turn",
            model="claude-opus-5-5",
            content=[SimpleNamespace(type="text", text=json.dumps(self.result))],
        )
        return response, 1000, 200, 1

    @property
    def system(self) -> str:
        """System prompt of the last call."""
        return self.calls[-1][0]["system"]

    @property
    def content(self) -> list[dict[str, Any]]:
        """User message content blocks of the last call."""
        return self.calls[-1][1][0]["content"]

    @property
    def text(self) -> str:
        """Text block of the last call's user message."""
        return self.content[-1]["text"]


@pytest.fixture
def claude(monkeypatch: pytest.MonkeyPatch) -> FakeClaude:
    fake = FakeClaude()
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setattr(assist, "_call_claude", fake)
    monkeypatch.setattr(assist.TASKS["filament"], "candidates", lambda _query: [])
    return fake


@pytest.fixture(autouse=True)
def product_dbs(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Mock the free product databases. Set "opf"/"upc" to a JSON body, None for 404, or an exception."""
    state: dict[str, Any] = {"opf": None, "upc": None, "requests": []}

    def handler(request: httpx.Request) -> httpx.Response:
        state["requests"].append(request)
        key = "opf" if "openproductsfacts" in request.url.host else "upc"
        value = state[key]
        if isinstance(value, Exception):
            raise value
        if value is None:
            return httpx.Response(404, json={})
        return httpx.Response(200, json=value)

    monkeypatch.setattr(httpx, "AsyncClient", partial(httpx.AsyncClient, transport=httpx.MockTransport(handler)))
    return state


@pytest.fixture(autouse=True)
def existing(monkeypatch: pytest.MonkeyPatch) -> list[SimpleNamespace]:
    """Filaments 'in the database'; the fake find() matches the quoted article numbers exactly."""
    filaments: list[SimpleNamespace] = []

    async def find(*, db: Any, article_number: str) -> tuple[list[SimpleNamespace], int]:  # noqa: ARG001, ANN401
        wanted = {part.strip('"') for part in article_number.split(",")}
        found = [f for f in filaments if f.article_number in wanted]
        return found, len(found)

    monkeypatch.setattr(assist_api.filament, "find", find)
    return filaments


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    app.include_router(assist_api.router, prefix="/api/v1")
    app.dependency_overrides[get_db_session] = lambda: None
    return TestClient(app)


def jpeg(width: int = 3000, height: int = 2000, orientation: int | None = None) -> bytes:
    img = Image.new("RGB", (width, height), "orange")
    out = io.BytesIO()
    exif = Image.Exif()
    if orientation:
        exif[0x0112] = orientation
    img.save(out, format="JPEG", exif=exif)
    return out.getvalue()


# --- Barcode ---


def test_barcode_already_known(client: TestClient, claude: FakeClaude, product_dbs: dict, existing: list) -> None:
    # Stored as EAN-13 with a leading zero; scanned as UPC-A.
    existing.append(
        SimpleNamespace(id=7, name="Sunlu PLA White", vendor=SimpleNamespace(name="Sunlu"), article_number="0" + UPC)
    )

    res = client.post("/api/v1/assist/filament/barcode", json={"code": UPC})

    assert res.status_code == 200
    body = res.json()
    assert body == {"code": UPC, "matches": [{"id": 7, "name": "Sunlu PLA White", "vendor": "Sunlu"}], "result": None}
    assert claude.calls == []
    assert product_dbs["requests"] == []


def test_barcode_already_known_force(client: TestClient, claude: FakeClaude, existing: list) -> None:
    existing.append(SimpleNamespace(id=7, name="Sunlu PLA White", vendor=None, article_number=UPC))

    res = client.post("/api/v1/assist/filament/barcode", json={"code": UPC, "force": True})

    assert res.status_code == 200
    body = res.json()
    assert body["matches"][0]["id"] == 7
    assert body["result"]["fields"]["article_number"] == UPC
    assert len(claude.calls) == 1


def test_barcode_database_hit(client: TestClient, claude: FakeClaude, product_dbs: dict) -> None:
    product_dbs["opf"] = {"status": 1, "product": {"brands": "Sunlu", "product_name": "PLA+ White 1kg"}}
    product_dbs["upc"] = {"items": [{"brand": "SUNLU", "title": "SUNLU PLA Plus Filament 1.75mm White"}]}

    res = client.post(
        "/api/v1/assist/filament/barcode",
        json={"code": f" {EAN[:7]}-{EAN[7:]} ", "current": {"name": "x"}, "context": {"currency": "USD"}},
    )

    assert res.status_code == 200
    body = res.json()
    assert body["code"] == EAN
    assert body["matches"] == []
    result = body["result"]
    assert result["fields"]["article_number"] == EAN
    assert result["fields"]["vendor"] == "Sunlu"
    assert result["notes"] == "Found it."
    assert result["input_tokens"] == 1000
    assert "Open Products Facts: Sunlu, PLA+ White 1kg" in claude.text
    assert "UPCitemdb: SUNLU, SUNLU PLA Plus Filament 1.75mm White" in claude.text
    assert "Currency: USD" in claude.text
    assert "retail product barcode" in claude.system
    assert all(r.headers["User-Agent"] == assist.PRODUCT_DB_USER_AGENT for r in product_dbs["requests"])


@pytest.mark.parametrize("failure", [None, httpx.ConnectTimeout("timed out"), httpx.ConnectError("refused")])
def test_barcode_database_miss_or_failure(
    client: TestClient, claude: FakeClaude, product_dbs: dict, failure: Exception | None
) -> None:
    product_dbs["opf"] = failure
    product_dbs["upc"] = failure if failure else {"code": "OK", "items": []}

    res = client.post("/api/v1/assist/filament/barcode", json={"code": UPC})

    assert res.status_code == 200
    assert res.json()["result"]["fields"]["article_number"] == UPC
    assert "no entry for this barcode" in claude.text
    assert UPC in claude.text


def test_barcode_article_number_overrides_model(
    client: TestClient,
    claude: FakeClaude,
) -> None:
    claude.result["fields"]["article_number"] = "999"

    res = client.post("/api/v1/assist/filament/barcode", json={"code": UPC})

    assert res.json()["result"]["fields"]["article_number"] == UPC


@pytest.mark.parametrize("code", ["abc", "1234", "012345678901"])
def test_barcode_invalid(client: TestClient, claude: FakeClaude, code: str) -> None:
    res = client.post("/api/v1/assist/filament/barcode", json={"code": code})

    assert res.status_code == 400
    assert res.json()["message"]
    assert claude.calls == []


def test_barcode_disabled(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)

    res = client.post("/api/v1/assist/filament/barcode", json={"code": UPC})

    assert res.status_code == 400
    assert "ANTHROPIC_API_KEY" in res.json()["message"]


# --- Photo ---


def test_photo_multiple(client: TestClient, claude: FakeClaude) -> None:
    claude.result["fields"]["article_number"] = "4006 381 333 931"
    photos = [
        ("photos", ("label.jpg", jpeg(4000, 3000), "image/jpeg")),
        ("photos", ("side.jpg", jpeg(3000, 4000, orientation=6), "image/jpeg")),
        ("photos", ("box.png", _png(), "image/png")),
    ]

    res = client.post(
        "/api/v1/assist/filament/photo",
        files=photos,
        data={"hint": "Sunlu", "current": json.dumps({"diameter": 1.75}), "context": json.dumps({"currency": "EUR"})},
    )

    assert res.status_code == 200, res.text
    body = res.json()
    assert set(body) == {"fields", "notes", "sources", "model", "input_tokens", "output_tokens", "web_searches"}
    assert body["fields"]["article_number"] == EAN
    assert len(claude.calls) == 1

    images = [c for c in claude.content if c["type"] == "image"]
    assert len(images) == 3
    assert claude.content[-1]["type"] == "text"
    sizes = []
    for block in images:
        assert block["source"]["media_type"] == "image/jpeg"
        img = Image.open(io.BytesIO(assist.base64.b64decode(block["source"]["data"])))
        assert img.format == "JPEG"
        assert max(img.size) <= assist.MAX_PHOTO_SIDE
        sizes.append(img.size)
    assert sizes[0][0] > sizes[0][1]  # Landscape stays landscape
    assert sizes[1][0] > sizes[1][1]  # Portrait with EXIF rotate-90 becomes upright landscape
    assert "3 attached photos" in claude.text
    assert "The user adds: Sunlu" in claude.text
    assert '"diameter": 1.75' in claude.text
    assert "different sides of the same" in claude.system


def test_photo_bad_image(client: TestClient, claude: FakeClaude) -> None:
    photos = [
        ("photos", ("label.jpg", jpeg(), "image/jpeg")),
        ("photos", ("notes.jpg", b"definitely not an image", "image/jpeg")),
    ]

    res = client.post("/api/v1/assist/filament/photo", files=photos)

    assert res.status_code == 400
    assert res.json()["message"] == "One of the photos could not be read as an image."
    assert claude.calls == []


def test_photo_too_many(client: TestClient, claude: FakeClaude) -> None:
    photos = [("photos", (f"{i}.jpg", jpeg(100, 100), "image/jpeg")) for i in range(5)]

    res = client.post("/api/v1/assist/filament/photo", files=photos)

    assert res.status_code == 400
    assert claude.calls == []


def test_photo_bad_context(client: TestClient, claude: FakeClaude) -> None:
    res = client.post(
        "/api/v1/assist/filament/photo",
        files=[("photos", ("a.jpg", jpeg(100, 100), "image/jpeg"))],
        data={"current": "not json"},
    )

    assert res.status_code == 400
    assert claude.calls == []


def test_photo_unreadable_barcode_dropped(client: TestClient, claude: FakeClaude) -> None:
    claude.result["fields"]["article_number"] = "012345678901"  # Bad check digit

    res = client.post("/api/v1/assist/filament/photo", files=[("photos", ("a.jpg", jpeg(100, 100), "image/jpeg"))])

    assert res.status_code == 200
    assert res.json()["fields"]["article_number"] is None


def _png() -> bytes:
    out = io.BytesIO()
    Image.new("RGBA", (800, 600), (0, 128, 255, 128)).save(out, format="PNG")
    return out.getvalue()
