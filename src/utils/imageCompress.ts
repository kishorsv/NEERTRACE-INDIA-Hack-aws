/**
 * Compresses and resizes user-selected evidence photos client-side before
 * base64 encoding so uploads and IndexedDB offline entries remain fast and compact.
 */
export async function compressImageFile(
  file: File,
  options: { maxEdgePx?: number; quality?: number; maxInputBytes?: number } = {}
): Promise<string> {
  const maxEdgePx = options.maxEdgePx ?? 1280;
  const quality = options.quality ?? 0.78;
  const maxInputBytes = options.maxInputBytes ?? 8_000_000;

  if (file.size > maxInputBytes) {
    throw new Error('Selected photo exceeds 8MB maximum input limit.');
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return rawDataUrl;
  }

  try {
    const img = await loadImage(rawDataUrl);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) return rawDataUrl;

    const scale = Math.min(1, maxEdgePx / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return rawDataUrl;

    ctx.drawImage(img, 0, 0, targetW, targetH);
    const mime = file.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const compressed = canvas.toDataURL(mime, quality);
    if (compressed.length > 0 && compressed.length < rawDataUrl.length) {
      return compressed;
    }
    return rawDataUrl;
  } catch {
    return rawDataUrl;
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read selected photo file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read selected photo file.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image'));
    img.src = src;
  });
}
