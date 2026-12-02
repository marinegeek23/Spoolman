# AI assist API

The assist endpoints look things up on the web with Claude and return **suggested** form values. Nothing is
saved: the client shows the suggestions for review and writes the chosen ones through the normal Spoolman API.

All paths are under `/api/v1/assist`. Lookups take roughly 20–90 seconds, so use a generous client timeout
(the server allows up to 120 s per Claude call).

## Errors

Every endpoint answers a failed lookup with HTTP `400` and a one-sentence message meant for the user:

```json
{ "message": "012345678901 doesn't look like a valid barcode (check digit mismatch)." }
```

Validation errors in the request shape itself use FastAPI's usual `422`. Any other status with a non-JSON body
(e.g. `413`, `502`, `504`) comes from a reverse proxy in front of Spoolman, not from Spoolman.

## `GET /status`

Whether assist is configured (the server has `ANTHROPIC_API_KEY`). Hide assist features when `enabled` is false.

```json
{ "enabled": true, "model": "claude-opus-5-5" }
```

## The lookup result (`AssistResponse`)

Returned by all lookups:

```json
{
  "fields": { "vendor": "Sunlu", "name": "Sunlu PLA+ White", "density": 1.24, "price": null, "...": "..." },
  "notes": "Matched the barcode to Sunlu PLA+ 1.75 mm White, 1 kg.",
  "sources": [{ "title": "SUNLU PLA+ Filament", "url": "https://..." }],
  "model": "claude-opus-5-5",
  "input_tokens": 18234,
  "output_tokens": 912,
  "web_searches": 2
}
```

- `fields`: one key per form field. `null` means "no suggestion" (unknown, or the current value is already
  right). The keys depend on the task.
- `notes`: a sentence or two on what was found and what is uncertain. Show it to the user.
- `sources`: pages used; may be empty.
- `model`, token counts and `web_searches`: for showing a rough cost.

Filament `fields` keys: `vendor`, `name`, `material`, `density` (g/cm³), `diameter` (mm), `weight` (net g),
`spool_weight` (empty spool g), `price` (user's currency), `settings_extruder_temp`, `settings_bed_temp` (°C),
`color_hex` (6 hex digits, no `#`), `color_hexes` (list, for multi-color), `multi_color_direction`
(`"coaxial"` or `"longitudinal"`), `article_number` (EAN/UPC digits).

`vendor` and `material` are names, not IDs: match them case-insensitively against existing vendors / filament
types, and create them if missing.

## `POST /{task}` — text lookup

`task` is one of `filament`, `vendor`, `filament_type`, `spool_type`, `spool`.

```json
{
  "query": "Elegoo Rapid PETG Grey",
  "current": { "name": "…", "density": 1.27 },
  "context": {
    "existing_vendors": ["Sunlu", "eSUN"],
    "existing_material_types": ["PLA", "PETG"],
    "currency": "USD"
  }
}
```

- `query`: free text or a product page URL.
- `current`: the form's current values (same keys as `fields`); used to avoid redundant suggestions.
- `context`: free-form extra context, passed to the model as "Key name: value". The keys above are the ones the
  web client sends.

Returns an `AssistResponse`.

## `POST /filament/barcode` — retail barcode lookup

```json
{ "code": "012345678905", "force": false, "current": {}, "context": { "currency": "USD" } }
```

- `code`: EAN-13, UPC-A, EAN-8 or UPC-E digits. Spaces and dashes are stripped; 12–14 digit codes must have a
  valid check digit.
- `force`: see below. `current` and `context` are as for the text lookup.

The server first checks existing filaments whose `article_number` equals the code (a 12-digit UPC-A also
matches its 13-digit EAN form with a leading `0`, and vice versa). Then it queries Open Products Facts and
UPCitemdb for a name hint (failures are ignored), and asks Claude to identify the product.

```json
{
  "code": "012345678905",
  "matches": [{ "id": 7, "name": "Sunlu PLA+ White", "vendor": "Sunlu" }],
  "result": null
}
```

- `code`: the normalized code.
- `matches`: existing filaments with this barcode. Offer to open one instead of creating a duplicate.
- `result`: an `AssistResponse`, or `null` when there were matches and `force` was false (no Claude call is made,
  so this is fast and free). Send the same request with `force: true` to look it up anyway.

When `result` is present, `result.fields.article_number` is always the scanned code.

## `POST /filament/photo` — photo lookup

`multipart/form-data`:

| Part      | Type            | Notes                                                                 |
| --------- | --------------- | --------------------------------------------------------------------- |
| `photos`  | file, 1–4 times | JPEG/PNG/WebP etc. Under 20 MB each; downscale to ~1600 px to save upload time. |
| `hint`    | text, optional  | E.g. the brand.                                                       |
| `current` | text, optional  | JSON object, as `current` above. Default `{}`.                         |
| `context` | text, optional  | JSON object, as `context` above. Default `{}`.                         |

The server re-encodes each photo to an upright JPEG of at most 1600 px (applying EXIF rotation) and does not
store them. Claude reads the labels first, then fills gaps from SpoolmanDB and web search. Barcode digits read
from a label go in `fields.article_number` (dropped if the check digit is wrong).

Returns an `AssistResponse`. A file that isn't a readable image, or a photo count outside 1–4, gives `400`.

```sh
curl -F photos=@label.jpg -F photos=@box.jpg -F hint=Sunlu \
  -F 'context={"currency":"USD"}' https://spoolman.example/api/v1/assist/filament/photo
```
