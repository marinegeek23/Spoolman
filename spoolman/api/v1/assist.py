"""AI assist API."""

import json
import logging
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, File, Form, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from spoolman import assist
from spoolman.api.v1.models import Message
from spoolman.database import filament
from spoolman.database.database import get_db_session

router = APIRouter(
    prefix="/assist",
    tags=["assist"],
)

logger = logging.getLogger(__name__)


class AssistStatus(BaseModel):
    enabled: bool
    model: str


@router.get(
    "/status",
    name="Get assist status",
)
async def status() -> AssistStatus:
    """Whether AI assist is configured on this server."""
    return AssistStatus(enabled=assist.get_api_key() is not None, model=assist.get_model())


MAX_PHOTO_BYTES = 20 * 1024 * 1024


def _error(message: str) -> JSONResponse:
    return JSONResponse(status_code=400, content=Message(message=message).model_dump())


class BarcodeRequest(BaseModel):
    code: str = Field(description="The scanned or typed EAN/UPC barcode digits.")
    current: dict[str, Any] = Field(default_factory=dict, description="Current form values.")
    context: dict[str, Any] = Field(
        default_factory=dict,
        description="Extra context, e.g. existing vendor/material names or the user's currency.",
    )
    force: bool = Field(
        default=False,
        description="Look the barcode up even if existing filaments already have it as their article number.",
    )


class BarcodeMatch(BaseModel):
    id: int
    name: str | None
    vendor: str | None


class BarcodeResponse(BaseModel):
    code: str = Field(description="The normalized barcode.")
    matches: list[BarcodeMatch] = Field(description="Existing filaments whose article number is this barcode.")
    result: assist.AssistResponse | None = Field(
        description="Lookup result; null when matches were found and force was false.",
    )


@router.post(
    "/filament/barcode",
    name="Look up a filament by barcode",
    response_model=BarcodeResponse,
    responses={400: {"model": Message}},
)
async def lookup_barcode(
    db: Annotated[AsyncSession, Depends(get_db_session)],
    body: BarcodeRequest,
) -> BarcodeResponse | JSONResponse:
    """Check existing filaments for the barcode, then identify the product on the web and suggest form values."""
    if assist.get_api_key() is None:
        return _error("ANTHROPIC_API_KEY is not set on the Spoolman server.")
    try:
        code = assist.normalize_barcode(body.code)
        found, _ = await filament.find(
            db=db,
            article_number=",".join(f'"{v}"' for v in assist.barcode_variants(code)),
        )
        matches = [BarcodeMatch(id=f.id, name=f.name, vendor=f.vendor.name if f.vendor else None) for f in found]
        if matches and not body.force:
            return BarcodeResponse(code=code, matches=matches, result=None)
        req = assist.AssistRequest(query=code, current=body.current, context=body.context)
        result = await assist.lookup_barcode(code, req)
    except assist.AssistError as e:
        return _error(str(e))
    return BarcodeResponse(code=code, matches=matches, result=result)


@router.post(
    "/filament/photo",
    name="Look up a filament from photos",
    response_model=assist.AssistResponse,
    responses={400: {"model": Message}},
)
async def lookup_photo(
    photos: Annotated[list[UploadFile], File(description="1-4 photos of the spool label, box or side sticker.")],
    hint: Annotated[str, Form(description="Optional text hint, e.g. the brand.")] = "",
    current: Annotated[str, Form(description="Current form values, as a JSON object.")] = "{}",
    context: Annotated[str, Form(description="Extra context, as a JSON object.")] = "{}",
) -> assist.AssistResponse | JSONResponse:
    """Read the label in the photos, fill gaps from SpoolmanDB and the web, and suggest form values."""
    try:
        current_values = json.loads(current)
        context_values = json.loads(context)
    except json.JSONDecodeError:
        return _error("current and context must be JSON objects.")
    if not isinstance(current_values, dict) or not isinstance(context_values, dict):
        return _error("current and context must be JSON objects.")
    if not 1 <= len(photos) <= assist.MAX_PHOTOS:
        return _error(f"Send between 1 and {assist.MAX_PHOTOS} photos.")

    data = []
    for photo in photos:
        content = await photo.read(MAX_PHOTO_BYTES + 1)
        if len(content) > MAX_PHOTO_BYTES:
            return _error(f"Each photo must be under {MAX_PHOTO_BYTES // (1024 * 1024)} MB.")
        data.append(content)

    try:
        req = assist.AssistRequest(query=hint, current=current_values, context=context_values)
        return await assist.lookup_photos(data, req)
    except assist.AssistError as e:
        return _error(str(e))


@router.post(
    "/{task}",
    name="Look up info for a form",
    response_model=assist.AssistResponse,
    responses={400: {"model": Message}},
)
async def lookup(
    task: Literal["filament", "vendor", "filament_type", "spool_type", "spool"],
    body: assist.AssistRequest,
) -> assist.AssistResponse | JSONResponse:
    """Look something up on the web and return suggested form field values."""
    try:
        return await assist.lookup(task, body)
    except assist.AssistError as e:
        return _error(str(e))
