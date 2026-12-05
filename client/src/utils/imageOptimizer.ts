const OPTIMIZABLE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/bmp',
]);

const OPTIMIZE_THRESHOLD_BYTES = 1.2 * 1024 * 1024; // 1.2 MB
const MAX_DIMENSION = 2048;

export interface OptimizedUploadResult {
  file: File;
  wasOptimized: boolean;
  originalBytes: number;
  finalBytes: number;
}

/**
 * Downscales & compresses large gallery photos client-side before upload so
 * multi-megabyte camera images upload in under a second while preserving crisp HD detail.
 * Leaves non-images, SVGs, animated GIFs, small files, and opt-out uploads untouched.
 */
export async function maybeOptimizeImage(
  file: File,
  enabled: boolean
): Promise<OptimizedUploadResult> {
  const originalBytes = file.size;
  if (
    !enabled ||
    !OPTIMIZABLE_TYPES.has(file.type.toLowerCase()) ||
    originalBytes <= OPTIMIZE_THRESHOLD_BYTES
  ) {
    return { file, wasOptimized: false, originalBytes, finalBytes: originalBytes };
  }

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return { file, wasOptimized: false, originalBytes, finalBytes: originalBytes };
    }

    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    // Preserve transparency for PNG/WebP via WebP, use JPEG for photos
    const targetMime =
      file.type.toLowerCase() === 'image/png' || file.type.toLowerCase() === 'image/webp'
        ? 'image/webp'
        : 'image/jpeg';

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, targetMime, 0.86)
    );

    if (!blob || blob.size >= originalBytes) {
      return { file, wasOptimized: false, originalBytes, finalBytes: originalBytes };
    }

    const ext = targetMime === 'image/webp' ? '.webp' : '.jpg';
    const baseName = file.name.replace(/\.[^.]+$/, '');
    const optimizedFile = new File([blob], `${baseName}${ext}`, {
      type: targetMime,
      lastModified: file.lastModified,
    });

    return {
      file: optimizedFile,
      wasOptimized: true,
      originalBytes,
      finalBytes: optimizedFile.size,
    };
  } catch {
    return { file, wasOptimized: false, originalBytes, finalBytes: originalBytes };
  }
}
