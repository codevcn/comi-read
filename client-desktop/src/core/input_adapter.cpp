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
        const QString candidate = QDir(seriesDir).filePath(coverName);
        if (QFileInfo::exists(candidate)) {
            coverPath = candidate;
        }
    }

    QStringList chapterDirs = outputDir.entryList(QDir::Dirs | QDir::NoDotAndDotDot);
    std::sort(chapterDirs.begin(), chapterDirs.end(), [](const QString& a, const QString& b) {
        return naturalCompare(a, b) < 0;
    });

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

        const QString chapterRaw = opts.chapterOverride.trimmed().isEmpty() ? chDirName : opts.chapterOverride.trimmed();
        const QString chLabel = formatChapterLabel(chapterRaw);

        PreparedChapter pc;
        pc.detectedMode = InputMode::Kannimy;
        pc.seriesName = seriesTitle;
        pc.chapterLabel = chLabel;
        pc.coverSourcePath = coverPath;
        pc.outputFileName = QStringLiteral("%1 Ch.%2.cbz")
            .arg(sanitizeFileSegment(seriesTitle, QStringLiteral("Series")), chLabel.isEmpty() ? QStringLiteral("01") : chLabel);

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
        *errorOut = QStringLiteral("No translated chapter images found under %1/output/*/translated").arg(seriesDir);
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

    if (info.isFile()) {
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

    return inspectPlainImages(info.absoluteFilePath(), opts, errorOut);
}

} // namespace comiread
