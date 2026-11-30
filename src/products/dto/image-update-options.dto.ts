import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export type ImageUpdateMode = 'patch' | 'append' | 'replace';

export function parseStringArrayField(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return undefined;
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => (typeof item === 'string' ? item.trim() : item)).filter(Boolean);
      }
    } catch {
      return [trimmed];
    }
    return [trimmed];
  }
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === 'string' ? item.trim() : item)).filter((item) => item !== '');
  }
  return value;
}

function parseNumberArrayField(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number') return [value];
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return undefined;
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => Number(item));
      }
      if (typeof parsed === 'number') {
        return [parsed];
      }
    } catch {
      return trimmed
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .map((part) => Number(part));
    }
  }
  if (Array.isArray(value)) {
    return value.map((item) => Number(item));
  }
  return value;
}

function parseOptionalBoolean(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  if (value === 'true' || value === true || value === 1 || value === '1') return true;
  if (value === 'false' || value === false || value === 0 || value === '0') return false;
  return value;
}

/**
 * Optional image-update controls shared by product and variant PATCH DTOs.
 * Lets staff replace specific slots/URLs, remove specific images, append new
 * images, or replace the entire gallery explicitly.
 */
export class ImageUpdateOptionsDto {
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim().toLowerCase();
    return trimmed === '' ? undefined : trimmed;
  })
  @IsIn(['patch', 'append', 'replace'])
  imageUpdateMode?: ImageUpdateMode;

  @IsOptional()
  @Transform(({ obj, key, value }) => parseOptionalBoolean(obj && key in obj ? obj[key] : value))
  @IsBoolean()
  replaceAllImages?: boolean;

  @IsOptional()
  @Transform(({ value }) => parseNumberArrayField(value))
  @IsArray()
  @IsInt({ each: true })
  @Min(0, { each: true })
  replaceImageIndexes?: number[];

  @IsOptional()
  @Transform(({ value }) => parseStringArrayField(value))
  @IsArray()
  @IsString({ each: true })
  replaceImageUrls?: string[];

  @IsOptional()
  @Transform(({ value }) => parseStringArrayField(value))
  @IsArray()
  @IsString({ each: true })
  removeImages?: string[];
}
