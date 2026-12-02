import { CameraOutlined, CloseOutlined } from "@ant-design/icons";
import { useTranslate } from "@refinedev/core";
import { Alert, Button, Input, Space, Typography } from "antd";
import { useEffect, useRef, useState } from "react";

export const MAX_PHOTOS = 4;
const MAX_SIDE = 1600;
const JPEG_QUALITY = 0.85;

interface Photo {
  blob: Blob;
  url: string;
}

/**
 * Downscale an image file to at most MAX_SIDE px as a JPEG, keeping uploads small. Browsers apply the EXIF
 * orientation when decoding, so the result is upright.
 */
async function downscale(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("encode failed"))), "image/jpeg", JPEG_QUALITY),
  );
}

/**
 * Take or pick up to MAX_PHOTOS photos, preview them, and submit them with an optional text hint.
 */
export function PhotoPicker(props: { onSubmit: (photos: Blob[], hint: string) => void; disabled: boolean }) {
  const t = useTranslate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [hint, setHint] = useState("");
  const [error, setError] = useState<string>();
  const [processing, setProcessing] = useState(false);

  // Free the preview URLs when the picker goes away.
  const photosRef = useRef(photos);
  photosRef.current = photos;
  useEffect(() => () => photosRef.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const addFiles = async (files: File[]) => {
    setError(undefined);
    const room = MAX_PHOTOS - photos.length;
    if (files.length > room) {
      setError(t("assist.photo.max", { max: MAX_PHOTOS }));
    }
    setProcessing(true);
    const added: Photo[] = [];
    for (const file of files.slice(0, room)) {
      try {
        const blob = await downscale(file);
        added.push({ blob, url: URL.createObjectURL(blob) });
      } catch {
        setError(t("assist.photo.unreadable", { name: file.name }));
      }
    }
    setPhotos((prev) => [...prev, ...added]);
    setProcessing(false);
  };

  const remove = (index: number) => {
    URL.revokeObjectURL(photos[index].url);
    setPhotos((prev) => prev.filter((_, i) => i !== index));
  };

  return (
    <div style={{ marginBottom: 16 }}>
      <Typography.Paragraph type="secondary">{t("assist.photo.help", { max: MAX_PHOTOS })}</Typography.Paragraph>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <div className="photo-picker-thumbs">
        {photos.map((photo, i) => (
          <div key={photo.url} className="photo-picker-thumb">
            <img src={photo.url} alt="" />
            <Button
              size="small"
              shape="circle"
              icon={<CloseOutlined />}
              title={t("assist.photo.remove")}
              disabled={props.disabled}
              onClick={() => remove(i)}
            />
          </div>
        ))}
        {photos.length < MAX_PHOTOS && (
          <Button
            className="photo-picker-add"
            icon={<CameraOutlined />}
            loading={processing}
            disabled={props.disabled}
            onClick={() => inputRef.current?.click()}
          >
            {t("assist.photo.add")}
          </Button>
        )}
      </div>
      {error && <Alert type="warning" showIcon message={error} style={{ marginTop: 12 }} />}
      <Space.Compact style={{ width: "100%", marginTop: 12 }}>
        <Input
          value={hint}
          onChange={(e) => setHint(e.target.value)}
          placeholder={t("assist.photo.hint_placeholder")}
          disabled={props.disabled}
        />
        <Button
          type="primary"
          disabled={photos.length === 0 || processing}
          loading={props.disabled}
          onClick={() =>
            props.onSubmit(
              photos.map((p) => p.blob),
              hint.trim(),
            )
          }
        >
          {t("assist.look_up")}
        </Button>
      </Space.Compact>
    </div>
  );
}
