import { useQuery } from "@tanstack/react-query";
import { getAPIURL } from "./url";

export interface AssistStatus {
  enabled: boolean;
  model: string;
}

export interface AssistSource {
  title: string;
  url: string;
}

export interface AssistResult<F> {
  fields: F;
  notes: string;
  sources: AssistSource[];
  model: string;
  input_tokens: number;
  output_tokens: number;
  web_searches: number;
}

export function useAssistStatus() {
  return useQuery<AssistStatus>({
    queryKey: ["assistStatus"],
    staleTime: Infinity,
    queryFn: async () => {
      const response = await fetch(getAPIURL() + "/assist/status");
      if (!response.ok) {
        return { enabled: false, model: "" };
      }
      return response.json();
    },
  });
}

export interface BarcodeMatch {
  id: number;
  name: string | null;
  vendor: string | null;
}

export interface BarcodeResult<F> {
  code: string;
  matches: BarcodeMatch[];
  // null when existing filaments already have this barcode and the lookup wasn't forced
  result: AssistResult<F> | null;
}

/**
 * POST to an assist endpoint. Throws an Error with a one-sentence message on failure; failures at the reverse
 * proxy (which answers with HTML, not our JSON) are called out as such.
 */
async function postAssist<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${getAPIURL()}/assist/${path}`, { method: "POST", ...init });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new Error(
      "Could not reach the Spoolman server; check your connection, or reload the page if your login expired.",
    );
  }
  if (response.ok) {
    return response.json();
  }
  const data = await response.json().catch(() => null);
  if (data?.message) {
    throw new Error(data.message);
  }
  if (response.status === 413) {
    throw new Error("The upload was rejected as too large (HTTP 413), probably by the reverse proxy.");
  }
  if (response.status === 502 || response.status === 504) {
    throw new Error(
      `The reverse proxy gave up waiting for Spoolman (HTTP ${response.status}); the lookup took too long or the server is down.`,
    );
  }
  throw new Error(`Assist request failed (HTTP ${response.status}).`);
}

/**
 * Run an assist lookup. Throws an Error with the server's message on failure.
 */
export async function runAssist<F>(task: string, body: object, signal?: AbortSignal): Promise<AssistResult<F>> {
  return postAssist(task, {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

/**
 * Look up a filament by its retail barcode (EAN/UPC).
 */
export async function runBarcodeAssist<F>(
  body: { code: string; force: boolean; current: object; context: object },
  signal?: AbortSignal,
): Promise<BarcodeResult<F>> {
  return postAssist("filament/barcode", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

/**
 * Look up a filament from photos of its label or box.
 */
export async function runPhotoAssist<F>(
  photos: Blob[],
  body: { hint: string; current: object; context: object },
  signal?: AbortSignal,
): Promise<AssistResult<F>> {
  const form = new FormData();
  photos.forEach((photo, i) => form.append("photos", photo, `photo${i + 1}.jpg`));
  form.append("hint", body.hint);
  form.append("current", JSON.stringify(body.current));
  form.append("context", JSON.stringify(body.context));
  return postAssist("filament/photo", { body: form, signal });
}

/**
 * Rough cost estimate in USD, for showing next to a result.
 */
export function estimateAssistCost(result: AssistResult<unknown>): number {
  const prices: Record<string, [number, number]> = {
    "claude-opus-5-5": [4, 20],
    "claude-sonnet-5-5": [2, 10],
    "claude-haiku-5-5": [0.1, 0.5],
  };
  const [inPrice, outPrice] = prices[result.model] ?? [4, 20];
  return (result.input_tokens * inPrice + result.output_tokens * outPrice) / 1_000_000 + result.web_searches * 0.01;
}
