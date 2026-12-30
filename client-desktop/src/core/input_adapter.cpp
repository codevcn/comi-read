#include "core/input_adapter.hpp"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QRegularExpression>
#include <QSet>
#include <algorithm>
#include <cmath>

#ifdef _WIN32
#include <windows.h>
#endif

#include "core/natural_sort.hpp"

namespace comiread {

namespace {

bool isSupportedImageExt(const QString& suffixLower) {
    static const QSet<QString> exts = {
        QStringLiteral("png"), QStringLiteral("jpg"), QStringLiteral("jpeg"),
        QStringLiteral("webp"), QStringLiteral("gif"), QStringLiteral("avif"),
        QStringLiteral("bmp"), QStringLiteral("tif"), QStringLiteral("tiff"),
    };
    return exts.contains(suffixLower);
}

bool isSupportedArchiveExt(const QString& suffixLower) {
    static const QSet<QString> exts = {
        QStringLiteral("cbz"), QStringLiteral("zip"), QStringLiteral("epub"), QStringLiteral("pdf"),
    };
    return exts.contains(suffixLower);
}

bool isIgnoredFileName(const QString& name) {
    return name.startsWith(QStringLiteral("._"))
        || name.compare(QStringLiteral(".DS_Store"), Qt::CaseInsensitive) == 0
        || name.compare(QStringLiteral("Thumbs.db"), Qt::CaseInsensitive) == 0;
}

QStringList collectSortedImages(const QString& dirPath) {
    QDir dir(dirPath);
    QStringList files;
    const QFileInfoList entries = dir.entryInfoList(QDir::Files | QDir::Readable);
    for (const QFileInfo& fi : entries) {
        if (isIgnoredFileName(fi.fileName())) continue;
        if (isSupportedImageExt(fi.suffix().toLower())) {
            files.append(fi.absoluteFilePath());
        }
    }
    std::sort(files.begin(), files.end(), [](const QString& a, const QString& b) {
        return naturalCompare(QFileInfo(a).fileName(), QFileInfo(b).fileName()) < 0;
    });
    return files;
}

QStringList jsonArrayToStringList(const QJsonArray& arr) {
    QStringList out;
    for (const QJsonValue& v : arr) {
        const QString s = v.toString().trimmed();
        if (!s.isEmpty()) out.append(s);
    }
    return out;
}

bool isKannimySeriesDir(const QString& dirPath, QJsonObject* seriesJsonOut = nullptr) {
    const QString metaPath = QDir(dirPath).filePath(QStringLiteral("series.json"));
    if (!QFileInfo::exists(metaPath)) return false;
    QFile f(metaPath);
    if (!f.open(QIODevice::ReadOnly)) return false;
    const QJsonDocument doc = QJsonDocument::fromJson(f.readAll());
    if (!doc.isObject()) return false;
    const QJsonObject obj = doc.object();
    if (!obj.value(QStringLiteral("schema_version")).toString().startsWith(QStringLiteral("kannimy-series/"))) {
        return false;
    }
    if (seriesJsonOut) *seriesJsonOut = obj;
    return true;
}

QString inferSeriesFromArchiveName(const QString& baseName) {
    static const QRegularExpression splitRe(
        QStringLiteral("(?:[\\s_\\-]+)(?:vol(?:ume)?|ch(?:apter|p)?|ep(?:isode)?|issue|v|c)\\.?\\s*#?\\d"),
        QRegularExpression::CaseInsensitiveOption);
    const QRegularExpressionMatch m = splitRe.match(baseName);
    if (m.hasMatch() && m.capturedStart() > 0) {
        return baseName.left(m.capturedStart()).trimmed();
    }
    return baseName.trimmed();
}

QString normalizeCanonicalDir(const QString& dirPath) {
    QString norm = QDir::cleanPath(QDir::fromNativeSeparators(dirPath));
    while (norm.size() > 1 && norm.endsWith(QLatin1Char('/'))) {
        if (norm.size() == 3 && norm[1] == QLatin1Char(':')) break;
        norm.chop(1);
    }
    return norm;
}

bool isStrictlyInsideDir(const QString& canonicalRootRaw, const QString& canonicalCandidateRaw) {
    if (canonicalRootRaw.isEmpty() || canonicalCandidateRaw.isEmpty()) return false;
    const QString root = normalizeCanonicalDir(canonicalRootRaw);
    const QString candidate = normalizeCanonicalDir(canonicalCandidateRaw);
    QString prefix = root;
    if (!prefix.endsWith(QLatin1Char('/'))) {
        prefix.append(QLatin1Char('/'));
    }
#ifdef _WIN32
    return candidate.size() > prefix.size() && candidate.startsWith(prefix, Qt::CaseInsensitive);
#else
    return candidate.size() > prefix.size() && candidate.startsWith(prefix, Qt::CaseSensitive);
#endif
}

bool hasControlChars(const QString& raw) {
    for (const QChar c : raw) {
        if (c.unicode() < 0x20 || c.unicode() == 0x7f) return true;
    }
    return false;
}

bool isSafeSingleSegment(const QString& raw, QString* errorOut) {
    if (raw.isEmpty() || raw.trimmed().isEmpty()) {
        if (errorOut) *errorOut = QStringLiteral("Chapter directory filter must not be empty.");
        return false;
    }
    if (hasControlChars(raw)) {
        if (errorOut) *errorOut = QStringLiteral("Unsafe control or null character in path segment: %1").arg(raw);
        return false;
    }
    if (raw == QLatin1String(".") || raw == QLatin1String("..")) {
        if (errorOut) *errorOut = QStringLiteral("Invalid relative path segment: %1").arg(raw);
        return false;
    }
    if (raw.contains(QLatin1Char('/')) || raw.contains(QLatin1Char('\\')) || raw.contains(QLatin1Char(':')) || QDir::isAbsolutePath(raw)) {
        if (errorOut) *errorOut = QStringLiteral("Expected a single safe directory name (no '/', '\\\\', ':', or absolute path): %1").arg(raw);
        return false;
    }
    return true;
}

bool isSafeRelativePath(const QString& raw, QString* errorOut) {
    if (raw.isEmpty() || raw.trimmed().isEmpty()) {
        if (errorOut) *errorOut = QStringLiteral("Relative path must not be empty.");
        return false;
    }
    if (hasControlChars(raw)) {
        if (errorOut) *errorOut = QStringLiteral("Unsafe control or null character in relative path: %1").arg(raw);
        return false;
    }
    if (QDir::isAbsolutePath(raw) || raw.startsWith(QLatin1Char('/')) || raw.contains(QLatin1Char('\\')) || raw.contains(QLatin1Char(':'))) {
        if (errorOut) *errorOut = QStringLiteral("Absolute path, backslash, or drive/stream prefix is not allowed: %1").arg(raw);
        return false;
    }
    const QStringList parts = raw.split(QLatin1Char('/'));
    bool hasRealSegment = false;
    for (const QString& part : parts) {
        if (part == QLatin1String("..")) {
            if (errorOut) *errorOut = QStringLiteral("Path traversal ('..') is not allowed: %1").arg(raw);
            return false;
        }
        if (!part.isEmpty() && part != QLatin1String(".")) {
            hasRealSegment = true;
        }
    }
    if (!hasRealSegment) {
        if (errorOut) *errorOut = QStringLiteral("Invalid relative path: %1").arg(raw);
        return false;
    }
    return true;
}

enum class ContainmentResult {
    Ok,
    Missing,
    InvalidPath,
    EscapesRoot,
    InvalidTarget,
};

struct ContainedPathOutcome {
    ContainmentResult status = ContainmentResult::Missing;
    QString canonicalPath;
    QString error;
};

QString resolveRealPath(const QString& path) {
#ifdef _WIN32
    const QString native = QDir::toNativeSeparators(path);
    HANDLE h = CreateFileW(
        reinterpret_cast<const wchar_t*>(native.utf16()),
        0,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        nullptr,
        OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS,
        nullptr);
    if (h == INVALID_HANDLE_VALUE) {
        return {};
    }
    const DWORD needed = GetFinalPathNameByHandleW(h, nullptr, 0, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    if (needed == 0) {
        CloseHandle(h);
        return {};
    }
    QString buf(static_cast<qsizetype>(needed), QChar('\0'));
    const DWORD written = GetFinalPathNameByHandleW(
        h,
        reinterpret_cast<wchar_t*>(buf.data()),
        needed,
        FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    CloseHandle(h);
    if (written == 0 || written >= needed) {
        return {};
    }
    buf.resize(static_cast<qsizetype>(written));
    if (buf.startsWith(QStringLiteral("\\\\?\\UNC\\"), Qt::CaseInsensitive)) {
        buf = QStringLiteral("//") + buf.mid(8);
    } else if (buf.startsWith(QStringLiteral("\\\\?\\"))) {
        buf = buf.mid(4);
    }
    return QDir::fromNativeSeparators(buf);
#else
    return QFileInfo(path).canonicalFilePath();
#endif
}

bool isLinkOrReparsePoint(const QString& path) {
#ifdef _WIN32
    const DWORD attrs = GetFileAttributesW(reinterpret_cast<const wchar_t*>(QDir::toNativeSeparators(path).utf16()));
    return attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
#else
    return QFileInfo(path).isSymLink();
#endif
}

ContainedPathOutcome resolveContainedPath(
    const QString& rootDirPath,
    const QString& relativePath,
    bool requireSingleSegment,
    bool expectDirectory) {
    ContainedPathOutcome res;
    if (requireSingleSegment) {
        if (!isSafeSingleSegment(relativePath, &res.error)) {
            res.status = ContainmentResult::InvalidPath;
            return res;
        }
    } else {
        if (!isSafeRelativePath(relativePath, &res.error)) {
            res.status = ContainmentResult::InvalidPath;
            return res;
        }
    }

    const QString rootCanonical = resolveRealPath(rootDirPath);
    if (rootCanonical.isEmpty()) {
        res.status = ContainmentResult::Missing;
        res.error = QStringLiteral("Base directory does not exist: %1").arg(rootDirPath);
        return res;
    }

    const QString candidatePath = QDir(rootCanonical).filePath(relativePath);
    const QFileInfo fi(candidatePath);
    const bool isReparse = isLinkOrReparsePoint(candidatePath);
    if (!fi.exists() && !isReparse) {
        res.status = ContainmentResult::Missing;
        res.error = QStringLiteral("Path does not exist: %1").arg(relativePath);
        return res;
    }

    const QString targetCanonical = resolveRealPath(candidatePath);
    if (targetCanonical.isEmpty()) {
        if (isReparse) {
            res.status = ContainmentResult::EscapesRoot;
            res.error = QStringLiteral("Broken symlink or junction is not allowed: %1").arg(relativePath);
            return res;
        }
        res.status = ContainmentResult::Missing;
        res.error = QStringLiteral("Target does not exist: %1").arg(relativePath);
        return res;
    }

    if (!isStrictlyInsideDir(rootCanonical, targetCanonical)) {
        res.status = ContainmentResult::EscapesRoot;
        res.error = QStringLiteral("Path escapes allowed directory: %1").arg(relativePath);
        return res;
    }

    if (expectDirectory) {
        if (!fi.isDir()) {
            res.status = ContainmentResult::InvalidTarget;
            res.error = QStringLiteral("Expected a directory: %1").arg(relativePath);
            return res;
        }
    } else {
        if (!fi.isFile() || !fi.isReadable()) {
            res.status = ContainmentResult::InvalidTarget;
            res.error = QStringLiteral("Expected a readable regular file: %1").arg(relativePath);
            return res;
        }
    }

    res.status = ContainmentResult::Ok;
    res.canonicalPath = targetCanonical;
    return res;
}

QString readKannimyChapterNumber(const QString& seriesDir, const QString& chDirName) {
    QString segErr;
    if (!isSafeSingleSegment(chDirName, &segErr)) return {};

    const QString seriesCanonical = resolveRealPath(seriesDir);
    const QString chaptersRoot = QDir(seriesDir).filePath(QStringLiteral("chapters"));
    const QString chaptersCanonical = resolveRealPath(chaptersRoot);
    if (seriesCanonical.isEmpty() || chaptersCanonical.isEmpty()) return {};
    if (!isStrictlyInsideDir(seriesCanonical, chaptersCanonical)) return {};

    const ContainedPathOutcome metaOutcome = resolveContainedPath(
        chaptersCanonical,
        chDirName + QStringLiteral("/chapter.json"),
        /*requireSingleSegment=*/false,
        /*expectDirectory=*/false);
    if (metaOutcome.status != ContainmentResult::Ok) return {};

    QFile f(metaOutcome.canonicalPath);
    if (!f.open(QIODevice::ReadOnly)) return {};
    const QJsonDocument doc = QJsonDocument::fromJson(f.readAll());
    if (!doc.isObject()) return {};

    const QJsonValue val = doc.object().value(QStringLiteral("chapter_number"));
    if (val.isString()) {
        return val.toString().trimmed();
    }
    if (val.isDouble()) {
        const double d = val.toDouble();
        if (!std::isfinite(d) || d < 0.0) return {};
        const double truncated = std::trunc(d);
        if (d == truncated && d <= 9007199254740991.0) {
            return QString::number(static_cast<qlonglong>(truncated));
        }
        return QString::number(d, 'g', 12);
    }
    return {};
}

QList<PreparedChapter> inspectKannimy(const QString& seriesDir, const QJsonObject& seriesObj, const InspectOptions& opts, QString* errorOut) {
    QList<PreparedChapter> out;
    const QString outputDirPath = QDir(seriesDir).filePath(QStringLiteral("output"));
    QDir outputDir(outputDirPath);
    if (!outputDir.exists()) {
        if (errorOut) *errorOut = QStringLiteral("No output/ directory found in kannimy series folder: %1").arg(seriesDir);
        return out;
    }

    const QString seriesTitle = opts.seriesOverride.trimmed().isEmpty()
        ? seriesObj.value(QStringLiteral("title")).toString(QFileInfo(seriesDir).fileName()).trimmed()
        : opts.seriesOverride.trimmed();

    QString coverPath;
    const QString coverName = seriesObj.value(QStringLiteral("cover_filename")).toString().trimmed();
    if (!coverName.isEmpty()) {
        const ContainedPathOutcome coverOutcome = resolveContainedPath(
            seriesDir,
            coverName,
            /*requireSingleSegment=*/false,
            /*expectDirectory=*/false);
        if (coverOutcome.status == ContainmentResult::Ok) {
            coverPath = coverOutcome.canonicalPath;
        } else if (coverOutcome.status != ContainmentResult::Missing) {
            if (errorOut) {
                *errorOut = QStringLiteral("Invalid cover_filename in series.json: %1").arg(coverOutcome.error);
            }
            return out;
        }
    }

    QStringList chapterDirs;
    const QString chapterDirFilter = opts.chapterDirFilter;
    if (!chapterDirFilter.isEmpty()) {
        const ContainedPathOutcome chOutcome = resolveContainedPath(
            outputDirPath,
            chapterDirFilter,
            /*requireSingleSegment=*/true,
            /*expectDirectory=*/true);
        if (chOutcome.status != ContainmentResult::Ok) {
            if (errorOut) {
                *errorOut = QStringLiteral("Invalid --chapter-dir '%1': %2").arg(chapterDirFilter, chOutcome.error);
            }
            return out;
        }
        chapterDirs.append(chapterDirFilter);
    } else {
        chapterDirs = outputDir.entryList(QDir::Dirs | QDir::NoDotAndDotDot);
        std::sort(chapterDirs.begin(), chapterDirs.end(), [](const QString& a, const QString& b) {
            return naturalCompare(a, b) < 0;
        });
    }

    for (const QString& chDirName : chapterDirs) {
        const QString chAbs = outputDir.filePath(chDirName);
        QDir chDir(chAbs);

        // Pick variant directory containing translated/
        QString translatedDirPath;
        if (!opts.variantOverride.trimmed().isEmpty()) {
            const QString candidate = chDir.filePath(opts.variantOverride.trimmed() + QStringLiteral("/translated"));
            if (QDir(candidate).exists()) translatedDirPath = candidate;
        } else {
            // Check direct translated/ or newest variant/*/translated/
            if (QDir(chDir.filePath(QStringLiteral("translated"))).exists()) {
                translatedDirPath = chDir.filePath(QStringLiteral("translated"));
            } else {
                const QFileInfoList variants = chDir.entryInfoList(QDir::Dirs | QDir::NoDotAndDotDot, QDir::Time);
                for (const QFileInfo& vi : variants) {
                    const QString candidate = QDir(vi.absoluteFilePath()).filePath(QStringLiteral("translated"));
                    if (QDir(candidate).exists()) {
                        translatedDirPath = candidate;
                        break;
                    }
                }
            }
        }

        if (translatedDirPath.isEmpty()) continue;
        const QStringList images = collectSortedImages(translatedDirPath);
        if (images.isEmpty()) continue;

        QString chapterRaw = opts.chapterOverride.trimmed();
        if (chapterRaw.isEmpty()) {
            chapterRaw = readKannimyChapterNumber(seriesDir, chDirName);
        }
        if (chapterRaw.isEmpty()) {
            chapterRaw = chDirName;
        }
        const QString chLabel = formatChapterLabel(chapterRaw);
        const QString safeChapterFilePart = sanitizeFileSegment(chLabel.isEmpty() ? QStringLiteral("01") : chLabel, QStringLiteral("01"));

        PreparedChapter pc;
        pc.detectedMode = InputMode::Kannimy;
        pc.seriesName = seriesTitle;
        pc.chapterLabel = chLabel;
        pc.coverSourcePath = coverPath;
        pc.outputFileName = QStringLiteral("%1 Ch.%2.cbz")
            .arg(sanitizeFileSegment(seriesTitle, QStringLiteral("Series")), safeChapterFilePart);

        pc.metadata.series = seriesTitle;
        pc.metadata.originalTitle = seriesObj.value(QStringLiteral("original_title")).toString();
        pc.metadata.slug = seriesObj.value(QStringLiteral("slug")).toString();
        pc.metadata.chapterNumber = chLabel;
        pc.metadata.summary = seriesObj.value(QStringLiteral("description")).toString();
        pc.metadata.writers = jsonArrayToStringList(seriesObj.value(QStringLiteral("authors")).toArray());
        pc.metadata.artists = jsonArrayToStringList(seriesObj.value(QStringLiteral("artists")).toArray());
        pc.metadata.tags = jsonArrayToStringList(seriesObj.value(QStringLiteral("tags")).toArray());
        pc.metadata.languageIso = seriesObj.value(QStringLiteral("target_language")).toString();
        pc.metadata.readingDirection = seriesObj.value(QStringLiteral("reading_direction")).toString();
        pc.metadata.status = seriesObj.value(QStringLiteral("status")).toString();
        pc.metadata.seriesUrl = seriesObj.value(QStringLiteral("series_url")).toString();

        // Optional cover page at index 0 flagged as FrontCover
        if (!coverPath.isEmpty()) {
            PageEntry ce;
            ce.sourcePath = coverPath;
            ce.archiveName = QStringLiteral("000_cover.%1").arg(QFileInfo(coverPath).suffix().toLower());
            ce.isFrontCover = true;
            pc.pages.append(ce);
        }

        for (int i = 0; i < images.size(); ++i) {
            const QFileInfo fi(images[i]);
            PageEntry pe;
            pe.sourcePath = images[i];
            pe.archiveName = QStringLiteral("%1.%2")
                .arg(i + 1, 3, 10, QLatin1Char('0'))
                .arg(fi.suffix().toLower());
            pc.pages.append(pe);
        }

        out.append(pc);
    }

    if (out.isEmpty() && errorOut) {
        if (!chapterDirFilter.isEmpty()) {
            const QString variantNote = opts.variantOverride.trimmed().isEmpty()
                ? QString()
                : QStringLiteral(" (variant '%1')").arg(opts.variantOverride.trimmed());
            *errorOut = QStringLiteral("No translated chapter images found for --chapter-dir '%1'%2 under %3/output")
                .arg(chapterDirFilter, variantNote, seriesDir);
        } else {
            *errorOut = QStringLiteral("No translated chapter images found under %1/output/*/translated").arg(seriesDir);
        }
    }
    return out;
}

QList<PreparedChapter> inspectPlainImages(const QString& dirPath, const InspectOptions& opts, QString* errorOut) {
    QList<PreparedChapter> out;
    const QFileInfo dirInfo(dirPath);
    const QStringList directImages = collectSortedImages(dirPath);

    auto makeFromDir = [&](const QString& folder, const QStringList& imgs, const QString& seriesName, const QString& chRaw) {
        const QString chLabel = formatChapterLabel(chRaw);
        PreparedChapter pc;
        pc.detectedMode = InputMode::Images;
        pc.seriesName = seriesName;
        pc.chapterLabel = chLabel;
        pc.outputFileName = chLabel.isEmpty()
            ? QStringLiteral("%1.cbz").arg(sanitizeFileSegment(seriesName, QStringLiteral("Series")))
            : QStringLiteral("%1 Ch.%2.cbz").arg(sanitizeFileSegment(seriesName, QStringLiteral("Series")), chLabel);
        pc.metadata.series = seriesName;
        pc.metadata.chapterNumber = chLabel;
        Q_UNUSED(folder);

        for (int i = 0; i < imgs.size(); ++i) {
            const QFileInfo fi(imgs[i]);
            PageEntry pe;
            pe.sourcePath = imgs[i];
            pe.archiveName = QStringLiteral("%1.%2")
                .arg(i + 1, 3, 10, QLatin1Char('0'))
                .arg(fi.suffix().toLower());
            pc.pages.append(pe);
        }
        return pc;
    };

    if (!directImages.isEmpty()) {
        const QString chRaw = opts.chapterOverride.trimmed().isEmpty() ? dirInfo.fileName() : opts.chapterOverride.trimmed();
        const QString seriesName = opts.seriesOverride.trimmed().isEmpty()
            ? dirInfo.dir().dirName()
            : opts.seriesOverride.trimmed();
        out.append(makeFromDir(dirPath, directImages, seriesName.isEmpty() ? dirInfo.fileName() : seriesName, chRaw));
        return out;
    }

    // Subfolder per chapter inside a series folder
    QDir root(dirPath);
    QStringList subDirs = root.entryList(QDir::Dirs | QDir::NoDotAndDotDot);
    std::sort(subDirs.begin(), subDirs.end(), [](const QString& a, const QString& b) {
        return naturalCompare(a, b) < 0;
    });
    const QString seriesName = opts.seriesOverride.trimmed().isEmpty() ? dirInfo.fileName() : opts.seriesOverride.trimmed();
    for (const QString& sub : subDirs) {
        const QString subPath = root.filePath(sub);
        const QStringList imgs = collectSortedImages(subPath);
        if (imgs.isEmpty()) continue;
        const QString chRaw = opts.chapterOverride.trimmed().isEmpty() ? sub : opts.chapterOverride.trimmed();
        out.append(makeFromDir(subPath, imgs, seriesName, chRaw));
    }

    if (out.isEmpty() && errorOut) {
        *errorOut = QStringLiteral("No readable image files found in folder: %1").arg(dirPath);
    }
    return out;
}

} // namespace

QList<PreparedChapter> inspectInputPath(const QString& inputPath, const InspectOptions& opts, QString* errorOut) {
    QFileInfo info(inputPath);
    if (!info.exists()) {
        if (errorOut) *errorOut = QStringLiteral("Input path does not exist: %1").arg(inputPath);
        return {};
    }

    const bool hasChapterDirFilter = !opts.chapterDirFilter.isEmpty();

    if (info.isFile()) {
        if (hasChapterDirFilter) {
            if (errorOut) *errorOut = QStringLiteral("--chapter-dir is only supported in kannimy mode (got archive file: %1)").arg(inputPath);
            return {};
        }
        const QString ext = info.suffix().toLower();
        if (!isSupportedArchiveExt(ext)) {
            if (errorOut) *errorOut = QStringLiteral("Unsupported input file type: .%1 (supported: .cbz, .zip, .epub, .pdf)").arg(ext);
            return {};
        }
        PreparedChapter pc;
        pc.detectedMode = InputMode::Archive;
        pc.directFilePath = info.absoluteFilePath();
        pc.outputFileName = info.fileName();
        pc.seriesName = opts.seriesOverride.trimmed().isEmpty()
            ? inferSeriesFromArchiveName(info.completeBaseName())
            : opts.seriesOverride.trimmed();
        pc.chapterLabel = opts.chapterOverride.trimmed();
        pc.metadata.series = pc.seriesName;
        pc.metadata.chapterNumber = pc.chapterLabel;
        return { pc };
    }

    // Directory input
    QJsonObject seriesObj;
    if (opts.mode == InputMode::Kannimy || (opts.mode == InputMode::Auto && isKannimySeriesDir(info.absoluteFilePath(), &seriesObj))) {
        if (seriesObj.isEmpty() && !isKannimySeriesDir(info.absoluteFilePath(), &seriesObj)) {
            if (errorOut) *errorOut = QStringLiteral("Directory does not contain a valid kannimy-series/1.0 series.json: %1").arg(inputPath);
            return {};
        }
        return inspectKannimy(info.absoluteFilePath(), seriesObj, opts, errorOut);
    }

    if (hasChapterDirFilter) {
        if (errorOut) {
            *errorOut = QStringLiteral("--chapter-dir is only supported in kannimy mode (resolved mode: %1)").arg(inputModeToString(opts.mode == InputMode::Auto ? InputMode::Images : opts.mode));
        }
        return {};
    }

    return inspectPlainImages(info.absoluteFilePath(), opts, errorOut);
}

} // namespace comiread
