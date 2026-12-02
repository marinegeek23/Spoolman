import { useTranslate } from "@refinedev/core";
import type { DecodeHintType as DecodeHint } from "@zxing/library";
import { Alert, Button, Input, Space, Typography } from "antd";
import { useEffect, useRef, useState } from "react";

// Retail product barcodes only; Spoolman's own QR labels are handled elsewhere.
const NATIVE_FORMATS = ["ean_13", "upc_a", "ean_8", "upc_e"];
const BARCODE = /^\d{8,14}$/;

// BarcodeDetector isn't in TypeScript's DOM lib yet.
interface NativeBarcodeDetector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
interface NativeBarcodeDetectorClass {
  new (options: { formats: string[] }): NativeBarcodeDetector;
  getSupportedFormats(): Promise<string[]>;
}

async function nativeDetector(): Promise<NativeBarcodeDetector | undefined> {
  const Detector = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorClass }).BarcodeDetector;
  if (!Detector) return undefined;
  try {
    const supported = await Detector.getSupportedFormats();
    const formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
    // Some platforms expose the API without a working EAN decoder; fall back to ZXing there.
    return formats.includes("ean_13") ? new Detector({ formats }) : undefined;
  } catch {
    return undefined;
  }
}

function describeCameraError(e: unknown): string {
  const name = (e as Error)?.name;
  if (name === "NotAllowedError") return "camera permission was denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "no camera was found";
  if (name === "NotReadableError") return "the camera is in use by another app";
  return (e as Error)?.message || "unknown error";
}

/**
 * Live rear-camera view that reads EAN/UPC barcodes, plus a text box for USB scanners or typed digits.
 * The camera runs only while this component is mounted.
 */
export function BarcodeScanner(props: { onDetected: (code: string) => void }) {
  const t = useTranslate();
  const videoRef = useRef<HTMLVideoElement>(null);
  const onDetectedRef = useRef(props.onDetected);
  onDetectedRef.current = props.onDetected;
  const [cameraState, setCameraState] = useState<"starting" | "scanning" | "error">("starting");
  const [cameraError, setCameraError] = useState("");
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    let zxingControls: { stop: () => void } | undefined;

    const stopCamera = () => {
      stopped = true;
      window.clearTimeout(timer);
      zxingControls?.stop();
      stream?.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    };
    const found = (code: string) => {
      if (stopped || !BARCODE.test(code)) return;
      stopCamera();
      onDetectedRef.current(code);
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("this browser doesn't allow camera access here");
      }
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (stopped) {
        stopCamera();
        return;
      }
      const detector = await nativeDetector();
      if (stopped) return;
      if (detector) {
        video.srcObject = stream;
        await video.play();
        setCameraState("scanning");
        const tick = async () => {
          if (stopped) return;
          try {
            const codes = await detector.detect(video);
            const hit = codes.find((c) => BARCODE.test(c.rawValue));
            if (hit) {
              found(hit.rawValue);
              return;
            }
          } catch {
            // Frames can fail to decode while the video is starting up; keep trying.
          }
          timer = window.setTimeout(tick, 150);
        };
        tick();
      } else {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import("@zxing/browser"),
          import("@zxing/library"),
        ]);
        if (stopped) return;
        const hints = new Map<DecodeHint, unknown>([
          [
            DecodeHintType.POSSIBLE_FORMATS,
            [BarcodeFormat.EAN_13, BarcodeFormat.UPC_A, BarcodeFormat.EAN_8, BarcodeFormat.UPC_E],
          ],
        ]);
        const reader = new BrowserMultiFormatReader(hints);
        zxingControls = await reader.decodeFromStream(stream, video, (result) => {
          if (result) found(result.getText());
        });
        if (stopped) {
          zxingControls.stop();
          return;
        }
        setCameraState("scanning");
      }
    })().catch((e) => {
      if (stopped) return;
      stopCamera();
      setCameraError(describeCameraError(e));
      setCameraState("error");
    });

    return stopCamera;
  }, []);

  const submitTyped = () => {
    const code = typed.replace(/[\s-]/g, "");
    if (!BARCODE.test(code)) {
      setTypedError(true);
      return;
    }
    onDetectedRef.current(code);
  };

  // On phones, focusing the text box would pop the keyboard over the camera view.
  const coarsePointer = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

  return (
    <div style={{ marginBottom: 16 }}>
      {cameraState === "error" ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t("assist.barcode.camera_error", { reason: cameraError })}
        />
      ) : (
        <div className="barcode-scanner-view">
          <video ref={videoRef} playsInline muted autoPlay />
          <div className="barcode-scanner-aim" />
          {cameraState === "starting" && (
            <Typography.Text className="barcode-scanner-status">{t("assist.barcode.camera_starting")}</Typography.Text>
          )}
        </div>
      )}
      {cameraState !== "error" && (
        <Typography.Paragraph type="secondary" style={{ margin: "8px 0" }}>
          {t("assist.barcode.camera_hint")}
        </Typography.Paragraph>
      )}
      <Space.Compact style={{ width: "100%" }}>
        <Input
          value={typed}
          inputMode="numeric"
          status={typedError ? "error" : undefined}
          placeholder={t("assist.barcode.input_placeholder")}
          onChange={(e) => {
            setTyped(e.target.value);
            setTypedError(false);
          }}
          onPressEnter={submitTyped}
          autoFocus={!coarsePointer}
        />
        <Button type="primary" onClick={submitTyped}>
          {t("assist.look_up")}
        </Button>
      </Space.Compact>
      {typedError && <Typography.Text type="danger">{t("assist.barcode.invalid")}</Typography.Text>}
    </div>
  );
}
