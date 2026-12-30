#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QTemporaryDir>
#include <QtTest/QtTest>

#ifdef _WIN32
#include <windows.h>
#include <bcrypt.h>
#endif

#include "core/app_updater.hpp"
#include "core/browser_auth.hpp"
#include "core/cbz_packer.hpp"
#include "core/comic_info_builder.hpp"
#include "core/config_store.hpp"
#include "core/hash_utils.hpp"
#include "core/input_adapter.hpp"
#include "core/models.hpp"
#include "core/natural_sort.hpp"

using namespace comiread;

namespace {

void writeBytes(const QString& path, const QByteArray& data) {
    QDir().mkpath(QFileInfo(path).absolutePath());
    QFile f(path);
    QVERIFY(f.open(QIODevice::WriteOnly));
    QCOMPARE(f.write(data), data.size());
}

} // namespace

class TestComiCore : public QObject {
    Q_OBJECT
private slots:
    void naturalSortOrdersNumbersProperly() {
        QVERIFY(naturalCompare(QStringLiteral("page2.png"), QStringLiteral("page10.png")) < 0);
        QVERIFY(naturalCompare(QStringLiteral("chapter_5"), QStringLiteral("chapter_12")) < 0);
        QCOMPARE(naturalCompare(QStringLiteral("001.png"), QStringLiteral("001.png")), 0);
    }

    void formatAndSanitizeHelpers() {
        QCOMPARE(formatChapterLabel(QStringLiteral("chapter_05")), QStringLiteral("05"));
        QCOMPARE(formatChapterLabel(QStringLiteral("chapter_5")), QStringLiteral("05"));
        QCOMPARE(formatChapterLabel(QStringLiteral("chapter_12_5")), QStringLiteral("12.5"));
        QCOMPARE(formatChapterLabel(QStringLiteral("chapter_12.5")), QStringLiteral("12.5"));
        QCOMPARE(formatChapterLabel(QStringLiteral("chapter_01_25")), QStringLiteral("01.25"));
        QCOMPARE(formatChapterLabel(QStringLiteral("12_5")), QStringLiteral("12.5"));
        QCOMPARE(formatChapterLabel(QStringLiteral("Ch. 12.5")), QStringLiteral("12.5"));
        QCOMPARE(formatChapterLabel(QStringLiteral("chapter_05_extra")), QStringLiteral("05"));
        QCOMPARE(formatChapterLabel(QStringLiteral("chapter_05_translated")), QStringLiteral("05"));
        QCOMPARE(formatChapterLabel(QStringLiteral("  special_extra  ")), QStringLiteral("special_extra"));
        QCOMPARE(sanitizeFileSegment(QStringLiteral("A/B:C*?<>|")), QStringLiteral("A_B_C_"));
        QCOMPARE(sanitizeFileSegment(QStringLiteral(".."), QStringLiteral("Fallback")), QStringLiteral("Fallback"));
    }

    void kannimyDecimalChaptersDoNotCollide() {
        QTemporaryDir tmp;
        QVERIFY(tmp.isValid());
        const QString seriesDir = tmp.filePath(QStringLiteral("decimal-manga"));
        const QJsonObject meta{
            {QStringLiteral("schema_version"), QStringLiteral("kannimy-series/1.0")},
            {QStringLiteral("title"), QStringLiteral("Decimal Manga")},
        };
        writeBytes(seriesDir + QStringLiteral("/series.json"), QJsonDocument(meta).toJson());
        writeBytes(seriesDir + QStringLiteral("/output/chapter_12/modal_v1/translated/001.png"), QByteArray("CH12"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_12_5/modal_v1/translated/001.png"), QByteArray("CH12_5"));

        QString err;
        const QList<PreparedChapter> chs = inspectInputPath(seriesDir, {}, &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));
        QCOMPARE(chs.size(), 2);

        QStringList labels;
        QStringList files;
        for (const PreparedChapter& ch : chs) {
            labels.append(ch.chapterLabel);
            files.append(ch.outputFileName);
        }
        QVERIFY(labels.contains(QStringLiteral("12")));
        QVERIFY(labels.contains(QStringLiteral("12.5")));
        QVERIFY(files.contains(QStringLiteral("Decimal Manga Ch.12.cbz")));
        QVERIFY(files.contains(QStringLiteral("Decimal Manga Ch.12.5.cbz")));
    }

    void kannimyChapterJsonPriorityAndOverride() {
        QTemporaryDir tmp;
        QVERIFY(tmp.isValid());
        const QString seriesDir = tmp.filePath(QStringLiteral("meta-manga"));
        const QJsonObject meta{
            {QStringLiteral("schema_version"), QStringLiteral("kannimy-series/1.0")},
            {QStringLiteral("title"), QStringLiteral("Meta Manga")},
        };
        writeBytes(seriesDir + QStringLiteral("/series.json"), QJsonDocument(meta).toJson());

        // String chapter_number in chapter.json overrides directory name
        writeBytes(seriesDir + QStringLiteral("/chapters/extra_01/chapter.json"),
                   QJsonDocument(QJsonObject{{QStringLiteral("chapter_number"), QStringLiteral("12.5")}}).toJson());
        writeBytes(seriesDir + QStringLiteral("/output/extra_01/v1/translated/001.png"), QByteArray("EXTRA"));

        // Numeric chapter_number in chapter.json
        writeBytes(seriesDir + QStringLiteral("/chapters/bonus_02/chapter.json"),
                   QJsonDocument(QJsonObject{{QStringLiteral("chapter_number"), 5}}).toJson());
        writeBytes(seriesDir + QStringLiteral("/output/bonus_02/v1/translated/001.png"), QByteArray("BONUS"));

        // Corrupt chapter.json falls back cleanly to directory name
        writeBytes(seriesDir + QStringLiteral("/chapters/chapter_08/chapter.json"), QByteArray("{broken json"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_08/v1/translated/001.png"), QByteArray("CH8"));

        // Missing chapter_number falls back to directory name
        writeBytes(seriesDir + QStringLiteral("/chapters/chapter_09_5/chapter.json"),
                   QJsonDocument(QJsonObject{{QStringLiteral("title"), QStringLiteral("Nine point five")}}).toJson());
        writeBytes(seriesDir + QStringLiteral("/output/chapter_09_5/v1/translated/001.png"), QByteArray("CH9_5"));

        QString err;
        InspectOptions opts;
        opts.mode = InputMode::Kannimy;
        const QList<PreparedChapter> chs = inspectInputPath(seriesDir, opts, &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));
        QCOMPARE(chs.size(), 4);

        QMap<QString, QString> byLabel;
        for (const PreparedChapter& ch : chs) {
            byLabel.insert(ch.chapterLabel, ch.outputFileName);
        }
        QVERIFY(byLabel.contains(QStringLiteral("12.5")));
        QVERIFY(byLabel.contains(QStringLiteral("05")));
        QVERIFY(byLabel.contains(QStringLiteral("08")));
        QVERIFY(byLabel.contains(QStringLiteral("09.5")));

        // --chapter override takes highest precedence over chapter.json
        opts.chapterDirFilter = QStringLiteral("extra_01");
        opts.chapterOverride = QStringLiteral("99");
        const QList<PreparedChapter> overridden = inspectInputPath(seriesDir, opts, &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));
        QCOMPARE(overridden.size(), 1);
        QCOMPARE(overridden[0].chapterLabel, QStringLiteral("99"));
        QCOMPARE(overridden[0].outputFileName, QStringLiteral("Meta Manga Ch.99.cbz"));
    }

    void kannimyChapterDirFilterAndFailClosedCases() {
        QTemporaryDir tmp;
        QVERIFY(tmp.isValid());
        const QString seriesDir = tmp.filePath(QStringLiteral("filter-manga"));
        const QJsonObject meta{
            {QStringLiteral("schema_version"), QStringLiteral("kannimy-series/1.0")},
            {QStringLiteral("title"), QStringLiteral("Filter Manga")},
        };
        writeBytes(seriesDir + QStringLiteral("/series.json"), QJsonDocument(meta).toJson());
        writeBytes(seriesDir + QStringLiteral("/output/chapter_12/modal_v1/translated/001.png"), QByteArray("CH12"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_12_5/modal_v1/translated/001.png"), QByteArray("CH12_5_V1"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_12_5/modal_v2/translated/001.png"), QByteArray("CH12_5_V2"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_12_5/modal_v2/translated/002.png"), QByteArray("CH12_5_V2_P2"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_empty/modal_v1/clean/001.png"), QByteArray("CLEAN_ONLY"));

        // Valid filter + variant + packing
        InspectOptions opts;
        opts.mode = InputMode::Kannimy;
        opts.chapterDirFilter = QStringLiteral("chapter_12_5");
        opts.variantOverride = QStringLiteral("modal_v2");
        QString err;
        const QList<PreparedChapter> chs = inspectInputPath(seriesDir, opts, &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));
        QCOMPARE(chs.size(), 1);
        QCOMPARE(chs[0].chapterLabel, QStringLiteral("12.5"));
        QCOMPARE(chs[0].outputFileName, QStringLiteral("Filter Manga Ch.12.5.cbz"));
        QCOMPARE(chs[0].pages.size(), 2);

        const QString outCbz = tmp.filePath(QStringLiteral("packed/Filter Manga Ch.12.5.cbz"));
        QVERIFY2(packPreparedChapterToCbz(chs[0], outCbz, &err), qPrintable(err));
        const QStringList entries = listZipEntries(outCbz, &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));
        QCOMPARE(entries, (QStringList{
            QStringLiteral("ComicInfo.xml"),
            QStringLiteral("001.png"),
            QStringLiteral("002.png"),
        }));

        // Non-existent chapter dir fails closed
        opts.chapterDirFilter = QStringLiteral("chapter_999");
        QVERIFY(inspectInputPath(seriesDir, opts, &err).isEmpty());
        QVERIFY(!err.isEmpty());

        // Missing translated/ fails closed
        opts.chapterDirFilter = QStringLiteral("chapter_empty");
        opts.variantOverride.clear();
        err.clear();
        QVERIFY(inspectInputPath(seriesDir, opts, &err).isEmpty());
        QVERIFY(!err.isEmpty());

        // Wrong variant fails closed
        opts.chapterDirFilter = QStringLiteral("chapter_12_5");
        opts.variantOverride = QStringLiteral("nonexistent_variant");
        err.clear();
        QVERIFY(inspectInputPath(seriesDir, opts, &err).isEmpty());
        QVERIFY(!err.isEmpty());

        // Traversal & invalid segments fail closed
        const QStringList badFilters = {
            QStringLiteral(".."),
            QStringLiteral("."),
            QStringLiteral("../chapter_12"),
            QStringLiteral("chapter_12/modal_v1"),
            QStringLiteral("chapter_12\\modal_v1"),
            QStringLiteral("C:/Windows"),
            QStringLiteral("chapter_12") + QChar('\0') + QStringLiteral("x"),
        };
        opts.variantOverride.clear();
        for (const QString& bad : badFilters) {
            opts.chapterDirFilter = bad;
            err.clear();
            QVERIFY2(inspectInputPath(seriesDir, opts, &err).isEmpty(), qPrintable(bad));
            QVERIFY2(!err.isEmpty(), qPrintable(bad));
        }

        // Filter combined with non-kannimy modes fails closed
        const QString plainDir = tmp.filePath(QStringLiteral("plain-images"));
        writeBytes(plainDir + QStringLiteral("/001.png"), QByteArray("IMG"));
        InspectOptions imgOpts;
        imgOpts.mode = InputMode::Images;
        imgOpts.chapterDirFilter = QStringLiteral("chapter_12_5");
        err.clear();
        QVERIFY(inspectInputPath(plainDir, imgOpts, &err).isEmpty());
        QVERIFY(err.contains(QStringLiteral("kannimy"), Qt::CaseInsensitive));

        // Filter on archive file fails closed
        const QString cbzFile = tmp.filePath(QStringLiteral("sample.cbz"));
        writeBytes(cbzFile, QByteArray("PK"));
        InspectOptions fileOpts;
        fileOpts.mode = InputMode::Auto;
        fileOpts.chapterDirFilter = QStringLiteral("chapter_12_5");
        err.clear();
        QVERIFY(inspectInputPath(cbzFile, fileOpts, &err).isEmpty());
        QVERIFY(err.contains(QStringLiteral("kannimy"), Qt::CaseInsensitive));
    }

    void kannimyCoverPathContainment() {
        QTemporaryDir tmp;
        QVERIFY(tmp.isValid());
        const QString outsideSecret = tmp.filePath(QStringLiteral("secret.jpg"));
        writeBytes(outsideSecret, QByteArray("SECRET"));

        const QString seriesDir = tmp.filePath(QStringLiteral("cover-manga"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_01/translated/001.png"), QByteArray("PAGE1"));

        auto inspectWithCover = [&](const QString& coverName, QString* errOut) -> QList<PreparedChapter> {
            const QJsonObject meta{
                {QStringLiteral("schema_version"), QStringLiteral("kannimy-series/1.0")},
                {QStringLiteral("title"), QStringLiteral("Cover Manga")},
                {QStringLiteral("cover_filename"), coverName},
            };
            writeBytes(seriesDir + QStringLiteral("/series.json"), QJsonDocument(meta).toJson());
            errOut->clear();
            InspectOptions opts;
            opts.mode = InputMode::Kannimy;
            return inspectInputPath(seriesDir, opts, errOut);
        };

        QString err;
        // Traversal / absolute / backslash / null byte fail closed
        const QStringList badCovers = {
            QStringLiteral("../secret.jpg"),
            QStringLiteral("..\\secret.jpg"),
            QStringLiteral("sub/../secret.jpg"),
            outsideSecret,
            QStringLiteral("/etc/passwd"),
            QStringLiteral("\\\\server\\share\\cover.jpg"),
            QStringLiteral("cover.jpg") + QChar('\0') + QStringLiteral(".png"),
        };
        for (const QString& bad : badCovers) {
            QVERIFY2(inspectWithCover(bad, &err).isEmpty(), qPrintable(bad));
            QVERIFY2(!err.isEmpty(), qPrintable(bad));
        }

        // Valid relative filename that does not exist skips cover gracefully
        const QList<PreparedChapter> missingCoverOk = inspectWithCover(QStringLiteral("missing-cover.jpg"), &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));
        QCOMPARE(missingCoverOk.size(), 1);
        QVERIFY(missingCoverOk[0].coverSourcePath.isEmpty());
        QCOMPARE(missingCoverOk[0].pages.size(), 1);

        // Real OS symlink pointing outside seriesDir fails closed when OS allows symlink creation
        const QString symCover = seriesDir + QStringLiteral("/sym_cover.jpg");
        QFile::remove(symCover);
#ifdef _WIN32
        const DWORD symFlags = SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE;
        const bool symCreated = CreateSymbolicLinkW(
            reinterpret_cast<const wchar_t*>(QDir::toNativeSeparators(symCover).utf16()),
            reinterpret_cast<const wchar_t*>(QDir::toNativeSeparators(outsideSecret).utf16()),
            symFlags) != 0;
        if (symCreated) {
            QVERIFY(inspectWithCover(QStringLiteral("sym_cover.jpg"), &err).isEmpty());
            QVERIFY(!err.isEmpty());
            DeleteFileW(reinterpret_cast<const wchar_t*>(QDir::toNativeSeparators(symCover).utf16()));
        } else {
            qInfo("Skipping file symlink containment assertion (CreateSymbolicLinkW denied, err=%lu)", GetLastError());
        }
#else
        if (QFile::link(outsideSecret, symCover)) {
            QVERIFY(inspectWithCover(QStringLiteral("sym_cover.jpg"), &err).isEmpty());
            QVERIFY(!err.isEmpty());
            QFile::remove(symCover);
        } else {
            qInfo("Skipping file symlink containment assertion (OS denied symlink creation)");
        }
#endif

#ifdef _WIN32
        // NTFS junction escape test on output/<chapterDirFilter>
        const QString outsideChDir = tmp.filePath(QStringLiteral("outside-chapter"));
        writeBytes(outsideChDir + QStringLiteral("/translated/001.png"), QByteArray("OUTSIDE"));
        const QString junctionPath = QDir::toNativeSeparators(seriesDir + QStringLiteral("/output/junc_ch"));
        QProcess mklink;
        mklink.start(QStringLiteral("cmd.exe"), {
            QStringLiteral("/c"),
            QStringLiteral("mklink"),
            QStringLiteral("/J"),
            junctionPath,
            QDir::toNativeSeparators(outsideChDir),
        });
        if (mklink.waitForFinished(5000) && mklink.exitCode() == 0) {
            const QJsonObject meta{
                {QStringLiteral("schema_version"), QStringLiteral("kannimy-series/1.0")},
                {QStringLiteral("title"), QStringLiteral("Cover Manga")},
            };
            writeBytes(seriesDir + QStringLiteral("/series.json"), QJsonDocument(meta).toJson());
            InspectOptions jOpts;
            jOpts.mode = InputMode::Kannimy;
            jOpts.chapterDirFilter = QStringLiteral("junc_ch");
            err.clear();
            QVERIFY(inspectInputPath(seriesDir, jOpts, &err).isEmpty());
            QVERIFY(!err.isEmpty());
            QDir().rmdir(junctionPath);
        } else {
            qInfo("Skipping NTFS junction containment assertion (mklink /J unavailable)");
        }
#endif
    }

    void comicInfoBuilderEscapesAndSetsRtl() {
        ComicMetadata m;
        m.series = QStringLiteral("Love & Peace");
        m.chapterNumber = QStringLiteral("05");
        m.writers = { QStringLiteral("Aoto Hibiki") };
        m.tags = { QStringLiteral("Romance"), QStringLiteral("Drama") };
        m.readingDirection = QStringLiteral("rtl");
        m.languageIso = QStringLiteral("vi");

        const QString xml = QString::fromUtf8(buildComicInfoXml(m, 34, 0));
        QVERIFY(xml.contains(QStringLiteral("<Series>Love &amp; Peace</Series>")));
        QVERIFY(xml.contains(QStringLiteral("<Manga>YesAndRightToLeft</Manga>")));
        QVERIFY(xml.contains(QStringLiteral("<PageCount>34</PageCount>")));
        QVERIFY(xml.contains(QStringLiteral("Type=\"FrontCover\"")));
    }

    void kannimyAdapterFiltersTranslatedOnlyAndPacksCbz() {
        QTemporaryDir tmp;
        QVERIFY(tmp.isValid());
        const QString seriesDir = tmp.filePath(QStringLiteral("my-manga"));

        QJsonObject meta{
            {QStringLiteral("schema_version"), QStringLiteral("kannimy-series/1.0")},
            {QStringLiteral("title"), QStringLiteral("Sample Manga")},
            {QStringLiteral("original_title"), QStringLiteral("サンプル")},
            {QStringLiteral("slug"), QStringLiteral("sample-manga")},
            {QStringLiteral("description"), QStringLiteral("Test desc")},
            {QStringLiteral("authors"), QJsonArray{QStringLiteral("Writer One")}},
            {QStringLiteral("artists"), QJsonArray{QStringLiteral("Artist One")}},
            {QStringLiteral("tags"), QJsonArray{QStringLiteral("Action"), QStringLiteral("Comedy")}},
            {QStringLiteral("target_language"), QStringLiteral("vi")},
            {QStringLiteral("reading_direction"), QStringLiteral("rtl")},
            {QStringLiteral("cover_filename"), QStringLiteral("cover.jpg")},
        };
        writeBytes(seriesDir + QStringLiteral("/series.json"), QJsonDocument(meta).toJson());
        writeBytes(seriesDir + QStringLiteral("/cover.jpg"), QByteArray("\xFF\xD8\xFF\xE0" "FAKEJPG", 11));
        writeBytes(seriesDir + QStringLiteral("/chapters/chapter_05/001.png"), QByteArray("RAW"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_05/modal_v1/clean/p001.png"), QByteArray("CLEAN"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_05/modal_v1/compare/p001.png"), QByteArray("CMP"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_05/modal_v1/masks/p001_mask.png"), QByteArray("MASK"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_05/modal_v1/translated/p001.png"), QByteArray("TRANS1"));
        writeBytes(seriesDir + QStringLiteral("/output/chapter_05/modal_v1/translated/p002.png"), QByteArray("TRANS2"));

        QString err;
        const QList<PreparedChapter> chs = inspectInputPath(seriesDir, {}, &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));
        QCOMPARE(chs.size(), 1);
        QCOMPARE(chs[0].detectedMode, InputMode::Kannimy);
        QCOMPARE(chs[0].seriesName, QStringLiteral("Sample Manga"));
        QCOMPARE(chs[0].chapterLabel, QStringLiteral("05"));
        QCOMPARE(chs[0].outputFileName, QStringLiteral("Sample Manga Ch.05.cbz"));
        QCOMPARE(chs[0].pages.size(), 3); // cover + 2 translated pages ONLY

        const QString outCbz = tmp.filePath(QStringLiteral("out/Sample Manga Ch.05.cbz"));
        QVERIFY2(packPreparedChapterToCbz(chs[0], outCbz, &err), qPrintable(err));

        const QStringList entries = listZipEntries(outCbz, &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));
        QCOMPARE(entries, (QStringList{
            QStringLiteral("ComicInfo.xml"),
            QStringLiteral("000_cover.jpg"),
            QStringLiteral("001.png"),
            QStringLiteral("002.png"),
        }));
        QCOMPARE(sha256FileHex(outCbz).size(), 64);
    }

    void pkceChallengeMatchesRfc7636TestVector() {
        // RFC 7636 Appendix B test vector
        const QString verifier = QStringLiteral("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
        const QString expected = QStringLiteral("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        QCOMPARE(computePkceChallenge(verifier), expected);

        const QString rnd1 = generateRandomBase64Url(32);
        const QString rnd2 = generateRandomBase64Url(32);
        QVERIFY(rnd1.size() >= 43);
        QVERIFY(rnd1 != rnd2);
    }

    void httpsPolicyEnforcedOutsideLoopback() {
        QVERIFY(isSecureServerUrl(QStringLiteral("https://comiread.yangyry.site")));
        QVERIFY(isSecureServerUrl(QStringLiteral("http://127.0.0.1:5000")));
        QVERIFY(isSecureServerUrl(QStringLiteral("http://localhost:5000")));
        QVERIFY(!isSecureServerUrl(QStringLiteral("http://comiread.yangyry.site")));
        QVERIFY(!isSecureServerUrl(QStringLiteral("http://47.129.89.212:5000")));
        QVERIFY(!isSecureServerUrl(QStringLiteral("ftp://comiread.yangyry.site")));
    }

#ifdef _WIN32
    void rs256IdTokenVerificationWithWin32Cng() {
        BCRYPT_ALG_HANDLE hAlg = nullptr;
        BCRYPT_KEY_HANDLE hKey = nullptr;
        QCOMPARE(BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_RSA_ALGORITHM, nullptr, 0), LONG(0));
        QCOMPARE(BCryptGenerateKeyPair(hAlg, &hKey, 2048, 0), LONG(0));
        QCOMPARE(BCryptFinalizeKeyPair(hKey, 0), LONG(0));

        ULONG blobLen = 0;
        QCOMPARE(BCryptExportKey(hKey, nullptr, BCRYPT_RSAPUBLIC_BLOB, nullptr, 0, &blobLen, 0), LONG(0));
        QByteArray pubBlob(static_cast<int>(blobLen), '\0');
        QCOMPARE(BCryptExportKey(hKey, nullptr, BCRYPT_RSAPUBLIC_BLOB, reinterpret_cast<PUCHAR>(pubBlob.data()), blobLen, &blobLen, 0), LONG(0));

        const auto* hdr = reinterpret_cast<const BCRYPT_RSAKEY_BLOB*>(pubBlob.constData());
        const QByteArray exp = pubBlob.mid(static_cast<int>(sizeof(BCRYPT_RSAKEY_BLOB)), static_cast<int>(hdr->cbPublicExp));
        const QByteArray mod = pubBlob.mid(static_cast<int>(sizeof(BCRYPT_RSAKEY_BLOB)) + static_cast<int>(hdr->cbPublicExp), static_cast<int>(hdr->cbModulus));

        const QJsonObject jwks{
            {QStringLiteral("keys"), QJsonArray{
                QJsonObject{
                    {QStringLiteral("kty"), QStringLiteral("RSA")},
                    {QStringLiteral("use"), QStringLiteral("sig")},
                    {QStringLiteral("alg"), QStringLiteral("RS256")},
                    {QStringLiteral("kid"), QStringLiteral("test-kid-1")},
                    {QStringLiteral("n"), QString::fromLatin1(mod.toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals))},
                    {QStringLiteral("e"), QString::fromLatin1(exp.toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals))},
                }
            }}
        };

        auto signJwt = [&](const QJsonObject& jwtHeader, const QJsonObject& payload) -> QString {
            const QByteArray hB64 = QJsonDocument(jwtHeader).toJson(QJsonDocument::Compact).toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals);
            const QByteArray pB64 = QJsonDocument(payload).toJson(QJsonDocument::Compact).toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals);
            const QByteArray input = hB64 + '.' + pB64;
            QByteArray digest = QCryptographicHash::hash(input, QCryptographicHash::Sha256);
            BCRYPT_PKCS1_PADDING_INFO pad{};
            pad.pszAlgId = BCRYPT_SHA256_ALGORITHM;
            ULONG sigLen = 0;
            BCryptSignHash(hKey, &pad, reinterpret_cast<PUCHAR>(digest.data()), static_cast<ULONG>(digest.size()), nullptr, 0, &sigLen, BCRYPT_PAD_PKCS1);
            QByteArray sig(static_cast<int>(sigLen), '\0');
            BCryptSignHash(hKey, &pad, reinterpret_cast<PUCHAR>(digest.data()), static_cast<ULONG>(digest.size()), reinterpret_cast<PUCHAR>(sig.data()), sigLen, &sigLen, BCRYPT_PAD_PKCS1);
            return QString::fromLatin1(input + '.' + sig.toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals));
        };

        const qint64 now = 1798530000;
        const QJsonObject header{{QStringLiteral("alg"), QStringLiteral("RS256")}, {QStringLiteral("kid"), QStringLiteral("test-kid-1")}};
        const QJsonObject claims{
            {QStringLiteral("iss"), QStringLiteral("https://comiread.yangyry.site")},
            {QStringLiteral("sub"), QStringLiteral("1")},
            {QStringLiteral("aud"), QStringLiteral("comiread-cli")},
            {QStringLiteral("nonce"), QStringLiteral("nonce-value-1234567890")},
            {QStringLiteral("preferred_username"), QStringLiteral("Codevcn")},
            {QStringLiteral("iat"), now},
            {QStringLiteral("exp"), now + 3600},
        };
        const QString validToken = signJwt(header, claims);
        QJsonObject out;
        QString err;
        QVERIFY2(verifyRs256IdToken(validToken, jwks, QStringLiteral("https://comiread.yangyry.site"), QStringLiteral("comiread-cli"), QStringLiteral("nonce-value-1234567890"), now, &out, &err), qPrintable(err));
        QCOMPARE(out.value(QStringLiteral("preferred_username")).toString(), QStringLiteral("Codevcn"));

        // Wrong nonce rejected
        QVERIFY(!verifyRs256IdToken(validToken, jwks, QStringLiteral("https://comiread.yangyry.site"), QStringLiteral("comiread-cli"), QStringLiteral("wrong-nonce-1234567890"), now, &out, &err));
        // Wrong issuer rejected
        QVERIFY(!verifyRs256IdToken(validToken, jwks, QStringLiteral("https://evil.example"), QStringLiteral("comiread-cli"), QStringLiteral("nonce-value-1234567890"), now, &out, &err));
        // Tampered payload rejected
        QStringList parts = validToken.split(QLatin1Char('.'));
        QJsonObject badClaims = claims;
        badClaims.insert(QStringLiteral("sub"), QStringLiteral("999"));
        parts[1] = QString::fromLatin1(QJsonDocument(badClaims).toJson(QJsonDocument::Compact).toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals));
        QVERIFY(!verifyRs256IdToken(parts.join(QLatin1Char('.')), jwks, QStringLiteral("https://comiread.yangyry.site"), QStringLiteral("comiread-cli"), QStringLiteral("nonce-value-1234567890"), now, &out, &err));
        // alg=none rejected
        const QString noneToken = signJwt(QJsonObject{{QStringLiteral("alg"), QStringLiteral("none")}, {QStringLiteral("kid"), QStringLiteral("test-kid-1")}}, claims);
        QVERIFY(!verifyRs256IdToken(noneToken, jwks, QStringLiteral("https://comiread.yangyry.site"), QStringLiteral("comiread-cli"), QStringLiteral("nonce-value-1234567890"), now, &out, &err));

        BCryptDestroyKey(hKey);
        BCryptCloseAlgorithmProvider(hAlg, 0);
    }
#endif

    void semVerParseAndCompare() {
        const SemVer v032 = parseSemVer(QStringLiteral("v0.3.2"));
        const SemVer v0310 = parseSemVer(QStringLiteral("0.3.10"));
        const SemVer v040Beta1 = parseSemVer(QStringLiteral("0.4.0-beta.1"));
        const SemVer v040Beta2 = parseSemVer(QStringLiteral("0.4.0-beta.2"));
        const SemVer v040 = parseSemVer(QStringLiteral("0.4.0+build.12"));
        QVERIFY(v032.valid && v0310.valid && v040Beta1.valid && v040Beta2.valid && v040.valid);
        QCOMPARE(v032.toString(), QStringLiteral("0.3.2"));
        QCOMPARE(v040.toString(), QStringLiteral("0.4.0"));
        QVERIFY(compareSemVer(v032, v0310) < 0);
        QVERIFY(compareSemVer(v0310, v040Beta1) < 0);
        QVERIFY(compareSemVer(v040Beta1, v040Beta2) < 0);
        QVERIFY(compareSemVer(v040Beta2, v040) < 0);
        QVERIFY(!parseSemVer(QStringLiteral("not-a-version")).valid);
    }

    void updateDownloadUrlAllowlist() {
        QVERIFY(isAllowedUpdateDownloadUrl(QStringLiteral("https://github.com/codevcn/comi-read/releases/download/v0.4.0/ComiRead-Setup-0.4.0.exe")));
        QVERIFY(isAllowedUpdateDownloadUrl(QStringLiteral("https://release-assets.githubusercontent.com/abc/ComiRead-Setup-0.4.0.exe")));
        QVERIFY(isAllowedUpdateDownloadUrl(QStringLiteral("https://objects.githubusercontent.com/abc/ComiRead-Setup-0.4.0.exe")));
        QVERIFY(!isAllowedUpdateDownloadUrl(QStringLiteral("http://github.com/codevcn/comi-read/releases/download/v0.4.0/ComiRead-Setup-0.4.0.exe")));
        QVERIFY(!isAllowedUpdateDownloadUrl(QStringLiteral("https://evil.example/ComiRead-Setup-0.4.0.exe")));
    }

    void githubReleaseParserRequiresValidDigest() {
        const QString goodSha = QStringLiteral("70ccca9b984e6cb4d0e7840118ae329816e117b3de7b43e699392fbd49f34943");
        const QJsonObject validRelease{
            {QStringLiteral("tag_name"), QStringLiteral("v0.4.0")},
            {QStringLiteral("name"), QStringLiteral("Comi Read Client v0.4.0")},
            {QStringLiteral("html_url"), QStringLiteral("https://github.com/codevcn/comi-read/releases/tag/v0.4.0")},
            {QStringLiteral("published_at"), QStringLiteral("2026-12-30T16:00:00Z")},
            {QStringLiteral("prerelease"), false},
            {QStringLiteral("draft"), false},
            {QStringLiteral("assets"), QJsonArray{
                QJsonObject{
                    {QStringLiteral("name"), QStringLiteral("ComiRead-Setup-0.4.0.exe")},
                    {QStringLiteral("browser_download_url"), QStringLiteral("https://github.com/codevcn/comi-read/releases/download/v0.4.0/ComiRead-Setup-0.4.0.exe")},
                    {QStringLiteral("size"), 25915228},
                    {QStringLiteral("digest"), QStringLiteral("sha256:") + goodSha},
                }
            }}
        };
        QString err;
        const UpdateReleaseInfo info = parseGitHubReleaseJson(validRelease, true, &err);
        QVERIFY2(info.valid, qPrintable(err));
        QCOMPARE(info.version, QStringLiteral("0.4.0"));
        QCOMPARE(info.asset.sha256, goodSha);

        // Missing digest rejected when requireDigest = true
        QJsonObject missingDigest = validRelease;
        QJsonArray badAssets = missingDigest.value(QStringLiteral("assets")).toArray();
        QJsonObject badAsset = badAssets[0].toObject();
        badAsset.remove(QStringLiteral("digest"));
        badAssets[0] = badAsset;
        missingDigest.insert(QStringLiteral("assets"), badAssets);
        QVERIFY(!parseGitHubReleaseJson(missingDigest, true, &err).valid);

        // Prerelease selection & --to target lookup
        QJsonObject preRelease = validRelease;
        preRelease.insert(QStringLiteral("tag_name"), QStringLiteral("v0.5.0-beta.1"));
        preRelease.insert(QStringLiteral("prerelease"), true);
        const QJsonArray list{ preRelease, validRelease };
        QCOMPARE(selectReleaseFromListJson(list, {}, false, true, &err).version, QStringLiteral("0.4.0"));
        QCOMPARE(selectReleaseFromListJson(list, {}, true, true, &err).version, QStringLiteral("0.5.0-beta.1"));
        QCOMPARE(selectReleaseFromListJson(list, QStringLiteral("v0.4.0"), false, true, &err).version, QStringLiteral("0.4.0"));
        QVERIFY(!selectReleaseFromListJson(list, QStringLiteral("9.9.9"), false, true, &err).valid);
    }

    void installerArgsIncludeRelaunchAndDir() {
        const QStringList guiArgs = AppUpdater::buildInstallerArgs(
            QStringLiteral("D:/Programs/Comi Read"),
            QStringLiteral("C:/Temp/update.log"),
            true, false, true, true);
        QVERIFY(guiArgs.contains(QStringLiteral("/SILENT")));
        QVERIFY(guiArgs.contains(QStringLiteral("/RELAUNCHGUI=1")));
        QVERIFY(guiArgs.contains(QStringLiteral("/CLOSEAPPLICATIONS")));
        QVERIFY(guiArgs.contains(QStringLiteral("/FORCECLOSEAPPLICATIONS")));

        const QStringList cliArgs = AppUpdater::buildInstallerArgs(
            QStringLiteral("D:/Programs/Comi Read"),
            QStringLiteral("C:/Temp/update.log"),
            true, true, false, true);
        QVERIFY(cliArgs.contains(QStringLiteral("/VERYSILENT")));
        QVERIFY(!cliArgs.contains(QStringLiteral("/RELAUNCHGUI=1")));
    }

#ifdef _WIN32
    void credentialStorePersistsLargeOidcTokenBlob() {
        const QString testProfile = QStringLiteral("__comi_unit_test_cred__");
        ClientProfile p;
        p.name = testProfile;
        p.serverUrl = QStringLiteral("https://comiread.yangyry.site");
        p.authMode = QStringLiteral("oidc");
        p.username = QStringLiteral("cred-tester");
        // Exceeds MinGW-w64 legacy CRED_MAX_CREDENTIAL_BLOB_SIZE (512) while staying well within WinSDK 2560
        p.accessToken = QString(900, QLatin1Char('A'));
        p.refreshToken = QString(64, QLatin1Char('R'));

        QString err;
        QVERIFY2(ConfigStore::save(p, &err), qPrintable(err));
        const ClientProfile loaded = ConfigStore::load(testProfile);
        ConfigStore::clear(testProfile);

        QCOMPARE(loaded.accessToken, p.accessToken);
        QCOMPARE(loaded.refreshToken, p.refreshToken);
    }
#endif
};

QTEST_MAIN(TestComiCore)
#include "test_core.moc"
