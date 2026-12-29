#include "core/cbz_packer.hpp"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <cstdio>
#include <cstring>

#include "core/comic_info_builder.hpp"
#include "miniz.h"

namespace comiread {

namespace {

FILE* openFileUnicode(const QString& filePath, const wchar_t* wmode, const char* amode) {
#ifdef _WIN32
    Q_UNUSED(amode);
    return _wfopen(reinterpret_cast<const wchar_t*>(filePath.utf16()), wmode);
#else
    Q_UNUSED(wmode);
    const QByteArray utf8 = QFile::encodeName(filePath);
    return std::fopen(utf8.constData(), amode);
#endif
}

} // namespace

bool packPreparedChapterToCbz(const PreparedChapter& chapter, const QString& destCbzPath, QString* errorOut) {
    if (chapter.pages.isEmpty()) {
        if (errorOut) *errorOut = QStringLiteral("Chapter contains no readable pages");
        return false;
    }

    const QFileInfo destInfo(destCbzPath);
    if (!QDir().mkpath(destInfo.absolutePath())) {
        if (errorOut) *errorOut = QStringLiteral("Cannot create output directory: %1").arg(destInfo.absolutePath());
        return false;
    }

    const QString tmpPath = destCbzPath + QStringLiteral(".part");
    QFile::remove(tmpPath);

    FILE* fp = openFileUnicode(tmpPath, L"wb", "wb");
    if (!fp) {
        if (errorOut) *errorOut = QStringLiteral("Cannot open temp archive for writing: %1").arg(tmpPath);
        return false;
    }

    mz_zip_archive zip;
    std::memset(&zip, 0, sizeof(zip));
    if (!mz_zip_writer_init_cfile(&zip, fp, 0)) {
        std::fclose(fp);
        QFile::remove(tmpPath);
        if (errorOut) *errorOut = QStringLiteral("Failed to initialize ZIP writer");
        return false;
    }

    auto fail = [&](const QString& msg) {
        mz_zip_writer_end(&zip);
        std::fclose(fp);
        QFile::remove(tmpPath);
        if (errorOut) *errorOut = msg;
        return false;
    };

    int frontCoverIndex = -1;
    for (int i = 0; i < chapter.pages.size(); ++i) {
        if (chapter.pages[i].isFrontCover) {
            frontCoverIndex = i;
            break;
        }
    }

    // Write ComicInfo.xml first (compressed)
    const QByteArray comicInfo = buildComicInfoXml(chapter.metadata, chapter.pages.size(), frontCoverIndex);
    if (!mz_zip_writer_add_mem(
            &zip,
            "ComicInfo.xml",
            comicInfo.constData(),
            static_cast<size_t>(comicInfo.size()),
            6)) {
        return fail(QStringLiteral("Failed adding ComicInfo.xml to archive"));
    }

    // Add pages uncompressed (level 0) for fast packing of already-compressed images
    for (const PageEntry& page : chapter.pages) {
        QFile in(page.sourcePath);
        if (!in.open(QIODevice::ReadOnly)) {
            return fail(QStringLiteral("Cannot read page file: %1 (%2)").arg(page.sourcePath, in.errorString()));
        }
        const QByteArray data = in.readAll();
        in.close();
        if (data.isEmpty()) {
            return fail(QStringLiteral("Page file is empty: %1").arg(page.sourcePath));
        }

        const QByteArray entryUtf8 = page.archiveName.toUtf8();
        if (!mz_zip_writer_add_mem(
                &zip,
                entryUtf8.constData(),
                data.constData(),
                static_cast<size_t>(data.size()),
                MZ_NO_COMPRESSION)) {
            return fail(QStringLiteral("Failed adding page to archive: %1").arg(page.archiveName));
        }
    }

    if (!mz_zip_writer_finalize_archive(&zip)) {
        return fail(QStringLiteral("Failed finalizing CBZ archive"));
    }
    if (!mz_zip_writer_end(&zip)) {
        std::fclose(fp);
        QFile::remove(tmpPath);
        if (errorOut) *errorOut = QStringLiteral("Failed closing CBZ writer");
        return false;
    }
    std::fclose(fp);

    QFile::remove(destCbzPath);
    if (!QFile::rename(tmpPath, destCbzPath)) {
        QFile::remove(tmpPath);
        if (errorOut) *errorOut = QStringLiteral("Failed moving completed CBZ into place: %1").arg(destCbzPath);
        return false;
    }
    return true;
}

QStringList listZipEntries(const QString& zipPath, QString* errorOut) {
    FILE* fp = openFileUnicode(zipPath, L"rb", "rb");
    if (!fp) {
        if (errorOut) *errorOut = QStringLiteral("Cannot open archive: %1").arg(zipPath);
        return {};
    }

    mz_zip_archive zip;
    std::memset(&zip, 0, sizeof(zip));
    if (!mz_zip_reader_init_cfile(&zip, fp, 0, 0)) {
        std::fclose(fp);
        if (errorOut) *errorOut = QStringLiteral("Invalid ZIP archive: %1").arg(zipPath);
        return {};
    }

    QStringList names;
    const mz_uint count = mz_zip_reader_get_num_files(&zip);
    names.reserve(static_cast<qsizetype>(count));
    for (mz_uint i = 0; i < count; ++i) {
        char buf[1024];
        const mz_uint len = mz_zip_reader_get_filename(&zip, i, buf, sizeof(buf));
        if (len > 0) {
            names.append(QString::fromUtf8(buf));
        }
    }
    mz_zip_reader_end(&zip);
    std::fclose(fp);
    return names;
}

} // namespace comiread
