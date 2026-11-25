export interface QueuedScreenshotItem {
  id: string;
  fileName: string;
  mimeType: string;
  base64Data: string;
  previewUrl: string;
}

export async function readAndCompressScreenshot(file: File): Promise<QueuedScreenshotItem> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });

  const fallbackMime = file.type || "image/jpeg";
  const extractParts = (url: string) => {
    const commaIdx = url.indexOf(",");
    if (commaIdx < 0) return { mimeType: fallbackMime, base64Data: url };
    const header = url.slice(0, commaIdx);
    const mimeMatch = header.match(/data:([^;]+);base64/i);
    return {
      mimeType: mimeMatch?.[1] ?? fallbackMime,
      base64Data: url.slice(commaIdx + 1),
    };
  };

  try {
    if (typeof Image !== "undefined" && typeof document !== "undefined") {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Image decode failed"));
        el.src = dataUrl;
      });

      const maxDim = 1600;
      if (img.width > maxDim || img.height > maxDim || dataUrl.length > 2_500_000) {
        const ratio = Math.min(1, maxDim / Math.max(img.width, img.height));
        const targetW = Math.max(1, Math.round(img.width * ratio));
        const targetH = Math.max(1, Math.round(img.height * ratio));
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, targetW, targetH);
          const compressedUrl = canvas.toDataURL("image/jpeg", 0.86);
          const parts = extractParts(compressedUrl);
          return {
            id: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            fileName: file.name,
            mimeType: parts.mimeType,
            base64Data: parts.base64Data,
            previewUrl: compressedUrl,
          };
        }
      }
    }
  } catch {
    // Fall back to original readAsDataURL output
  }

  const parts = extractParts(dataUrl);
  return {
    id: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    fileName: file.name,
    mimeType: parts.mimeType,
    base64Data: parts.base64Data,
    previewUrl: dataUrl,
  };
}
