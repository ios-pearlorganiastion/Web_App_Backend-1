import { BadRequestException } from '@nestjs/common';
import { Request } from 'express';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { getFullImageUrl, PRODUCT_UPLOAD_DIR } from '../uploads/uploads.config';
import { ImageUpdateMode } from './dto/image-update-options.dto';

export interface ImageUpdateDtoFields {
  imageUrl?: string;
  images?: string[];
  imageUpdateMode?: ImageUpdateMode;
  replaceAllImages?: boolean;
  replaceImageIndexes?: number[];
  replaceImageUrls?: string[];
  removeImages?: string[];
}

export interface ResolveImageUpdateInput {
  currentImageUrl: string | null | undefined;
  currentImages: string[] | null | undefined;
  dto: ImageUpdateDtoFields;
  files?: Express.Multer.File[];
  req?: Request;
}

export interface ResolveImageUpdateResult {
  imageUrl?: string | null;
  images?: string[];
  staleLocalUrls: string[];
}

/**
 * Normalizes local upload URLs to `/uploads/products/<filename>` so comparisons
 * succeed regardless of protocol, host, or query parameters.
 */
export function normalizeProductImageKey(url: string): string {
  const trimmed = url.trim();
  if (trimmed.includes('/uploads/products/')) {
    const filename = trimmed.split('/uploads/products/')[1].split('?')[0].replace(/^\/+/, '');
    return `/uploads/products/${filename}`;
  }
  return trimmed;
}

function deduplicateImages(urls: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const url of urls) {
    const cleaned = typeof url === 'string' ? url.trim() : '';
    if (!cleaned) continue;
    const key = normalizeProductImageKey(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

function parseIndexedFieldname(fieldname?: string): number | null {
  if (!fieldname) return null;
  const match = fieldname.match(/^(?:images?|photos?|gallery)(?:\[(\d+)\]|_(\d+))$/i);
  if (!match) return null;
  const rawIndex = match[1] ?? match[2];
  const parsed = parseInt(rawIndex, 10);
  return Number.isNaN(parsed) || parsed < 0 ? null : parsed;
}

function isPrimaryImageFieldname(fieldname?: string): boolean {
  return Boolean(fieldname && /^(?:imageUrl|primaryImage|coverImage)$/i.test(fieldname));
}

/**
 * Computes the next `imageUrl`, `images`, and list of obsolete local image
 * files to delete for partial or full image updates on a product or variant.
 */
export function resolveImageUpdate({
  currentImageUrl,
  currentImages,
  dto,
  files,
  req,
}: ResolveImageUpdateInput): ResolveImageUpdateResult {
  const existingGallery = Array.isArray(currentImages) ? currentImages.filter(Boolean) : [];
  const baseGallery =
    existingGallery.length > 0
      ? [...existingGallery]
      : currentImageUrl
        ? [currentImageUrl]
        : [];

  const uploadedFiles = files ?? [];
  const hasFiles = uploadedFiles.length > 0;
  const hasDtoImages = dto.images !== undefined;
  const trimmedDtoImageUrl =
    typeof dto.imageUrl === 'string' ? dto.imageUrl.trim() : dto.imageUrl;
  const hasDtoImageUrl = trimmedDtoImageUrl !== undefined && trimmedDtoImageUrl !== '';
  const hasRemoveImages = Boolean(dto.removeImages && dto.removeImages.length > 0);
  const hasTargetIndexes = Boolean(dto.replaceImageIndexes && dto.replaceImageIndexes.length > 0);
  const hasTargetUrls = Boolean(dto.replaceImageUrls && dto.replaceImageUrls.length > 0);
  const isReplaceAll = dto.replaceAllImages === true || dto.imageUpdateMode === 'replace';

  if (!hasFiles && (hasTargetIndexes || hasTargetUrls)) {
    throw new BadRequestException(
      'Uploaded image files are required when replaceImageIndexes or replaceImageUrls is specified',
    );
  }

  if (hasTargetIndexes && hasTargetUrls) {
    throw new BadRequestException('Specify either replaceImageIndexes or replaceImageUrls, not both');
  }

  if (hasTargetIndexes && dto.replaceImageIndexes!.length !== uploadedFiles.length) {
    throw new BadRequestException(
      'replaceImageIndexes length must match the number of uploaded files',
    );
  }

  if (hasTargetUrls && dto.replaceImageUrls!.length !== uploadedFiles.length) {
    throw new BadRequestException(
      'replaceImageUrls length must match the number of uploaded files',
    );
  }

  if (!hasFiles && !hasDtoImages && !hasDtoImageUrl && !hasRemoveImages && !isReplaceAll) {
    return { staleLocalUrls: [] };
  }

  let nextImages: string[] = isReplaceAll
    ? hasDtoImages
      ? [...dto.images!].filter(Boolean)
      : []
    : hasDtoImages
      ? [...dto.images!].filter(Boolean)
      : [...baseGallery];

  const currentPrimaryKey = currentImageUrl ? normalizeProductImageKey(currentImageUrl) : null;
  let replacedPrimaryUrl: string | undefined;
  let explicitPrimaryFromFile: string | undefined;
  let uploadedUrls: string[] = [];

  if (hasFiles) {
    uploadedUrls = uploadedFiles.map((file) => getFullImageUrl(file.filename, req));

    if (hasTargetIndexes) {
      uploadedUrls.forEach((fileUrl, i) => {
        const targetIdx = dto.replaceImageIndexes![i];
        if (targetIdx < nextImages.length) {
          if (
            currentPrimaryKey &&
            normalizeProductImageKey(nextImages[targetIdx]) === currentPrimaryKey
          ) {
            replacedPrimaryUrl = fileUrl;
          }
          nextImages[targetIdx] = fileUrl;
        } else {
          nextImages.push(fileUrl);
        }
      });
    } else if (hasTargetUrls) {
      uploadedUrls.forEach((fileUrl, i) => {
        const targetUrl = dto.replaceImageUrls![i];
        const targetKey = normalizeProductImageKey(targetUrl);
        const matchIdx = nextImages.findIndex(
          (existing) => normalizeProductImageKey(existing) === targetKey,
        );

        if (matchIdx !== -1) {
          if (
            currentPrimaryKey &&
            normalizeProductImageKey(nextImages[matchIdx]) === currentPrimaryKey
          ) {
            replacedPrimaryUrl = fileUrl;
          }
          nextImages[matchIdx] = fileUrl;
        } else if (currentPrimaryKey && targetKey === currentPrimaryKey) {
          replacedPrimaryUrl = fileUrl;
          nextImages.unshift(fileUrl);
        } else {
          throw new BadRequestException(
            `Target image URL '${targetUrl}' was not found on this item`,
          );
        }
      });
    } else {
      uploadedFiles.forEach((file, i) => {
        const fileUrl = uploadedUrls[i];
        const indexedTarget =
          dto.imageUpdateMode === 'append' ? null : parseIndexedFieldname(file.fieldname);

        if (indexedTarget !== null) {
          if (indexedTarget < nextImages.length) {
            if (
              currentPrimaryKey &&
              normalizeProductImageKey(nextImages[indexedTarget]) === currentPrimaryKey
            ) {
              replacedPrimaryUrl = fileUrl;
            }
            nextImages[indexedTarget] = fileUrl;
          } else {
            nextImages.push(fileUrl);
          }
        } else if (isPrimaryImageFieldname(file.fieldname)) {
          explicitPrimaryFromFile = fileUrl;
          const primaryIdx = currentPrimaryKey
            ? nextImages.findIndex((u) => normalizeProductImageKey(u) === currentPrimaryKey)
            : -1;
          if (primaryIdx !== -1) {
            nextImages[primaryIdx] = fileUrl;
          } else {
            nextImages.unshift(fileUrl);
          }
        } else {
          nextImages.push(fileUrl);
        }
      });
    }
  }

  if (hasRemoveImages) {
    const removeKeys = new Set(dto.removeImages!.map(normalizeProductImageKey));
    nextImages = nextImages.filter((url) => !removeKeys.has(normalizeProductImageKey(url)));
  }

  nextImages = deduplicateImages(nextImages);

  let nextImageUrl: string | null;
  if (explicitPrimaryFromFile) {
    nextImageUrl = explicitPrimaryFromFile;
  } else if (hasDtoImageUrl) {
    nextImageUrl = trimmedDtoImageUrl || null;
    if (nextImageUrl) {
      const targetKey = normalizeProductImageKey(nextImageUrl);
      const alreadyInGallery = nextImages.some((u) => normalizeProductImageKey(u) === targetKey);
      if (!alreadyInGallery) {
        if (!hasDtoImages && !hasFiles && !isReplaceAll && currentPrimaryKey) {
          const primaryIdx = nextImages.findIndex(
            (u) => normalizeProductImageKey(u) === currentPrimaryKey,
          );
          if (primaryIdx !== -1) {
            nextImages[primaryIdx] = nextImageUrl;
          } else {
            nextImages.unshift(nextImageUrl);
          }
        } else {
          nextImages.unshift(nextImageUrl);
        }
        nextImages = deduplicateImages(nextImages);
      }
    }
  } else if (replacedPrimaryUrl !== undefined) {
    nextImageUrl = replacedPrimaryUrl;
  } else if (isReplaceAll) {
    nextImageUrl = nextImages[0] ?? null;
  } else if (currentPrimaryKey) {
    const stillExists = nextImages.some((u) => normalizeProductImageKey(u) === currentPrimaryKey);
    nextImageUrl = stillExists ? currentImageUrl! : (nextImages[0] ?? null);
  } else {
    nextImageUrl = nextImages[0] ?? null;
  }

  const keptKeys = new Set(
    [...nextImages, ...(nextImageUrl ? [nextImageUrl] : [])].map(normalizeProductImageKey),
  );

  const previousUrls = deduplicateImages([
    ...(currentImageUrl ? [currentImageUrl] : []),
    ...existingGallery,
    ...uploadedUrls,
  ]);
  const staleLocalUrls = previousUrls.filter(
    (oldUrl) => !keptKeys.has(normalizeProductImageKey(oldUrl)),
  );

  return {
    imageUrl: nextImageUrl,
    images: nextImages,
    staleLocalUrls,
  };
}

/**
 * Removes obsolete local product image files from disk after a DB update succeeds.
 */
export function deleteLocalProductImages(urls: string[]): void {
  for (const oldUrl of urls) {
    if (typeof oldUrl !== 'string' || !oldUrl.includes('/uploads/products/')) continue;
    const rawFilename = oldUrl.split('/uploads/products/')[1]?.split('?')[0]?.replace(/^\/+/, '');
    if (
      !rawFilename ||
      rawFilename.includes('/') ||
      rawFilename.includes('\\') ||
      rawFilename.includes('..')
    ) {
      continue;
    }
    const oldFilePath = join(PRODUCT_UPLOAD_DIR, rawFilename);
    if (existsSync(oldFilePath)) {
      try {
        unlinkSync(oldFilePath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}
