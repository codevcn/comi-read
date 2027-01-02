import * as fsp from 'fs/promises';
import * as path from 'path';
import { Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';
import { COVER_IMAGE_DIMENSIONS, CoverImageSize, EncodeFormat } from '../../common/enums';
import { StorageService } from '../storage/storage.service';

// Bounded libvips resource limits per P04-T05
sharp.cache({ files: 0, memory: 64, items: 64 });
sharp.concurrency(Math.min(4, Math.max(1, require('os').cpus().length)));

const MAX_INPUT_PIXELS = 268_402_689; // Sharp default ~16384^2

@Injectable()
export class ImageService {
  private readonly logger = new Logger(ImageService.name);
  private readonly cardThumbnails = new Map<string, Promise<string>>();

  constructor(private readonly storage: StorageService) {}

  async getSeriesCardThumbnail(id: number, source: string, modifiedAt: Date, width: 160 | 320): Promise<string> {
    const target = this.storage.resolveCachePath('series-covers', `${id}-${width}.webp`);
    const key = `${target}:${modifiedAt.getTime()}`;
    const pending = this.cardThumbnails.get(key);
    if (pending) return pending;
    const task = (async () => {
      const cached = await fsp.stat(target).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      });
      if (cached?.mtime.getTime() === modifiedAt.getTime()) return target;
      const thumbnail = await sharp(source, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS })
        .rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
      await this.storage.writeFileAtomic(target, thumbnail, modifiedAt);
      return target;
    })();
    this.cardThumbnails.set(key, task);
    try {
      return await task;
    } finally {
      this.cardThumbnails.delete(key);
    }
  }

  getExtensionForFormat(format: EncodeFormat): string {
    switch (format) {
      case EncodeFormat.WEBP:
        return '.webp';
      case EncodeFormat.AVIF:
        return '.avif';
      case EncodeFormat.JPEG:
        return '.jpg';
      case EncodeFormat.PNG:
      default:
        return '.png';
    }
  }

  getContentTypeForFile(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
      case '.png':
        return 'image/png';
      case '.jpg':
      case '.jpeg':
        return 'image/jpeg';
      case '.webp':
        return 'image/webp';
      case '.avif':
        return 'image/avif';
      case '.gif':
        return 'image/gif';
      case '.bmp':
        return 'image/bmp';
      case '.tif':
      case '.tiff':
        return 'image/tiff';
      default:
        return 'application/octet-stream';
    }
  }

  async writeCoverThumbnail(
    input: Buffer,
    fileNameBase: string,
    encodeFormat: EncodeFormat = EncodeFormat.PNG,
    coverSize: CoverImageSize = CoverImageSize.Default,
  ): Promise<{ fileName: string; primaryColor: string; secondaryColor: string }> {
    const dims = COVER_IMAGE_DIMENSIONS[coverSize] ?? COVER_IMAGE_DIMENSIONS[CoverImageSize.Default];
    const ext = this.getExtensionForFormat(encodeFormat);
    const fileName = `${fileNameBase}${ext}`;
    const targetPath = this.storage.resolveCoverPath(fileName);

    let pipeline = sharp(input, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize(dims.width, dims.height, { fit: 'cover', position: 'top' });

    pipeline = this.applyEncode(pipeline, encodeFormat);
    const outBuffer = await pipeline.toBuffer();
    await this.storage.writeFileAtomic(targetPath, outBuffer);

    const { primaryColor, secondaryColor } = await this.calculateColors(outBuffer);
    return { fileName, primaryColor, secondaryColor };
  }

  async writeAvatarThumbnail(
    input: Buffer,
    fileNameBase: string,
    encodeFormat: EncodeFormat = EncodeFormat.PNG,
    size: number = 400,
  ): Promise<{ fileName: string; primaryColor: string; secondaryColor: string }> {
    const ext = this.getExtensionForFormat(encodeFormat);
    const fileName = `${fileNameBase}${ext}`;
    const targetPath = this.storage.resolveCoverPath(fileName);

    let pipeline = sharp(input, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize(size, size, { fit: 'cover', position: 'centre' });

    pipeline = this.applyEncode(pipeline, encodeFormat);
    const outBuffer = await pipeline.toBuffer();
    await this.storage.writeFileAtomic(targetPath, outBuffer);

    const { primaryColor, secondaryColor } = await this.calculateColors(outBuffer);
    return { fileName, primaryColor, secondaryColor };
  }

  async encodeImage(
    input: Buffer,
    encodeFormat: EncodeFormat,
    options?: { maxWidth?: number; maxHeight?: number; quality?: number; greyscale?: boolean },
  ): Promise<Buffer> {
    let pipeline = sharp(input, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS }).rotate();
    if (options?.maxWidth || options?.maxHeight) {
      pipeline = pipeline.resize(options.maxWidth || undefined, options.maxHeight || undefined, {
        fit: 'inside',
        withoutEnlargement: true,
      });
    }
    if (options?.greyscale) {
      pipeline = pipeline.greyscale();
    }
    pipeline = this.applyEncode(pipeline, encodeFormat, options?.quality);
    return pipeline.toBuffer();
  }

  async getImageDimensions(input: Buffer | string): Promise<{ width: number; height: number }> {
    const meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    return { width: meta.width ?? 0, height: meta.height ?? 0 };
  }

  async validateAndInspectImage(input: Buffer): Promise<{ width: number; height: number; format: string; ext: string }> {
    const meta = await sharp(input, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    const format = String(meta.format ?? '').toLowerCase();
    const extMap: Record<string, string> = {
      png: '.png',
      jpeg: '.jpg',
      jpg: '.jpg',
      webp: '.webp',
      gif: '.gif',
      avif: '.avif',
      tiff: '.tiff',
    };
    const ext = extMap[format];
    if (!width || !height || !ext) {
      throw new Error('Unsupported or invalid raster image');
    }
    return { width, height, format, ext };
  }

  async calculateColors(input: Buffer): Promise<{ primaryColor: string; secondaryColor: string }> {
    try {
      const stats = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
        .resize(64, 64, { fit: 'inside' })
        .stats();
      const [r, g, b] = stats.channels.slice(0, 3).map((c) => Math.round(c.mean));
      const toHex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
      const primaryColor = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
      const secondaryColor = `#${toHex(Math.round(r * 0.65))}${toHex(Math.round(g * 0.65))}${toHex(Math.round(b * 0.65))}`;
      return { primaryColor, secondaryColor };
    } catch (err) {
      this.logger.warn(`Color extraction failed: ${(err as Error).message}`);
      return { primaryColor: '#1e1e2e', secondaryColor: '#11111b' };
    }
  }

  async readImageFile(filePath: string): Promise<Buffer> {
    return fsp.readFile(filePath);
  }

  private applyEncode(pipeline: sharp.Sharp, format: EncodeFormat, quality = 85): sharp.Sharp {
    switch (format) {
      case EncodeFormat.WEBP:
        return pipeline.webp({ quality });
      case EncodeFormat.AVIF:
        return pipeline.avif({ quality: Math.min(quality, 80) });
      case EncodeFormat.JPEG:
        return pipeline.jpeg({ quality, mozjpeg: true });
      case EncodeFormat.PNG:
      default:
        return pipeline.png({ compressionLevel: 6 });
    }
  }
}
