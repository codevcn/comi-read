import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AgeRating, LibraryType, MangaFormat } from '../../src/common/enums';
import { hashPassword, verifyPassword } from '../../src/common/password-hasher';
import {
  isSafeArchiveEntryName,
  naturalCompare,
  normalizeSeriesName,
  resolveContainedPath,
} from '../../src/common/path-safety';
import { ArchiveService } from '../../src/infrastructure/media/archive.service';
import { KavitaParser } from '../../src/modules/scanner/parser';

describe('PasswordHasher (ASP.NET Core Identity v2/v3 compatibility)', () => {
  it('hashes and verifies v3 PBKDF2-HMAC-SHA512 passwords', async () => {
    const hash = await hashPassword('ComiRead!123');
    const ok = await verifyPassword(hash, 'ComiRead!123');
    expect(ok.valid).toBe(true);
    expect(ok.needsRehash).toBe(false);

    const bad = await verifyPassword(hash, 'WrongPassword');
    expect(bad.valid).toBe(false);
  });

  it('verifies legacy ASP.NET Identity v2 PBKDF2-HMAC-SHA1 hashes and flags rehash', async () => {
    const salt = crypto.randomBytes(16);
    const subkey = crypto.pbkdf2Sync('LegacyPass1', salt, 1000, 32, 'sha1');
    const buf = Buffer.alloc(49);
    buf[0] = 0x00;
    salt.copy(buf, 1);
    subkey.copy(buf, 17);
    const v2Hash = buf.toString('base64');

    const res = await verifyPassword(v2Hash, 'LegacyPass1');
    expect(res.valid).toBe(true);
    expect(res.needsRehash).toBe(true);
  });
});

describe('Path safety and natural sort', () => {
  it('blocks path traversal and absolute escapes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comi-path-'));
    try {
      const ok = resolveContainedPath(root, 'sub/file.cbz');
      expect(ok.startsWith(root)).toBe(true);
      expect(() => resolveContainedPath(root, '../outside.cbz')).toThrow();
      expect(() => resolveContainedPath(root, 'sub/../../outside.cbz')).toThrow();
      expect(() => resolveContainedPath(root, 'bad\0file.cbz')).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('validates safe archive entries against Zip Slip', () => {
    expect(isSafeArchiveEntryName('001.jpg')).toBe(true);
    expect(isSafeArchiveEntryName('ch1/002.png')).toBe(true);
    expect(isSafeArchiveEntryName('../evil.sh')).toBe(false);
    expect(isSafeArchiveEntryName('/etc/passwd')).toBe(false);
    expect(isSafeArchiveEntryName('C:\\Windows\\system32')).toBe(false);
    expect(isSafeArchiveEntryName('ok\0evil')).toBe(false);
  });

  it('sorts pages naturally and normalizes Unicode/Vietnamese titles', () => {
    const pages = ['10.jpg', '2.jpg', '1.jpg', '03.jpg'];
    pages.sort(naturalCompare);
    expect(pages).toEqual(['1.jpg', '2.jpg', '03.jpg', '10.jpg']);
    expect(normalizeSeriesName('Thám Tử Lừng Danh Conan!')).toBe('thamtulungdanhconan');
  });
});

describe('KavitaParser behavioral parity', () => {
  it('parses manga volume, decimal chapters, ranges, and specials', () => {
    const ch = KavitaParser.parseFileName('One Piece - Vol. 04 Ch. 054.5 - Extra.cbz', LibraryType.Manga);
    expect(ch.series).toBe('One Piece');
    expect(ch.volumes).toBe('4');
    expect(ch.chapters).toBe('54.5');
    expect(ch.minNumber).toBe(54.5);

    const rng = KavitaParser.parseFileName('Bleach ch01-05.cbz', LibraryType.Manga);
    expect(rng.chapters).toBe('1-5');
    expect(rng.minNumber).toBe(1);
    expect(rng.maxNumber).toBe(5);

    const sp = KavitaParser.parseFileName('Grand Blue - SP02.cbz', LibraryType.Manga);
    expect(sp.isSpecial).toBe(true);
    expect(sp.volumes).toBe('100000');
  });

  it('parses localized Thai, Russian, Japanese, and Korean volume markers', () => {
    expect(KavitaParser.parseVolume('Naruto เล่ม 5')).toBe('5');
    expect(KavitaParser.parseVolume('Блич Том 12')).toBe('12');
    expect(KavitaParser.parseVolume('進撃の巨人 第3巻')).toBe('3');
    expect(KavitaParser.parseVolume('원피스 7권')).toBe('7');
  });

  it('follows Image library folder contract (filename does not parse chapter)', () => {
    const imgInCh = KavitaParser.parseFile(
      '/manga/My Manga/Chapter 2/001.jpg',
      '/manga',
      LibraryType.Image,
    );
    expect(imgInCh).not.toBeNull();
    expect(imgInCh!.series).toBe('My Manga');
    expect(imgInCh!.chapters).toBe('2');
    expect(imgInCh!.isSpecial).toBe(false);
    expect(imgInCh!.format).toBe(MangaFormat.Image);

    const imgAtRoot = KavitaParser.parseFile(
      '/manga/My Manga/cover.jpg',
      '/manga',
      LibraryType.Image,
    );
    expect(imgAtRoot!.isSpecial).toBe(true);
    expect(imgAtRoot!.volumes).toBe('100000');
  });

  it('lets ComicInfo.xml override filename metadata when enabled', () => {
    const parsed = KavitaParser.parseFile(
      '/manga/UnknownFile_01.cbz',
      '/manga',
      LibraryType.Manga,
      true,
      { series: 'Frieren', localizedSeries: 'Sousou no Frieren', volume: '2', number: '12.5', title: 'Journey' },
    );
    expect(parsed!.series).toBe('Frieren');
    expect(parsed!.localizedSeries).toBe('Sousou no Frieren');
    expect(parsed!.volumes).toBe('2');
    expect(parsed!.chapters).toBe('12.5');
    expect(parsed!.title).toBe('Journey');
  });
});

describe('ArchiveService XML security and age ratings', () => {
  const svc = new ArchiveService();

  it('parses valid ComicInfo.xml safely and disables XML entities', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <ComicInfo>
        <Series>Test Manga</Series>
        <Title>First Step</Title>
        <Number>1</Number>
        <Writer>Alice</Writer>
        <Genre>Action, Adventure</Genre>
        <AgeRating>Teen</AgeRating>
      </ComicInfo>`;
    const parsed = svc.parseComicInfoXml(xml);
    expect(parsed?.series).toBe('Test Manga');
    expect(parsed?.writer).toBe('Alice');
    expect(ArchiveService.parseAgeRating(parsed?.ageRating)).toBe(AgeRating.Teen);

    const xxe = `<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]><ComicInfo><Series>&xxe;</Series></ComicInfo>`;
    const xxeRes = svc.parseComicInfoXml(xxe);
    expect(xxeRes?.series ?? '').not.toContain('root:');
  });
});
