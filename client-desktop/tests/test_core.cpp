#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTemporaryDir>
#include <QtTest/QtTest>

#ifdef _WIN32
#include <windows.h>
#include <bcrypt.h>
#endif

#include "core/browser_auth.hpp"
#include "core/cbz_packer.hpp"
#include "core/comic_info_builder.hpp"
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
        QCOMPARE(formatChapterLabel(QStringLiteral("Ch. 12.5")), QStringLiteral("12.5"));
        QCOMPARE(sanitizeFileSegment(QStringLiteral("A/B:C*?<>|")), QStringLiteral("A_B_C_"));
        QCOMPARE(sanitizeFileSegment(QStringLiteral(".."), QStringLiteral("Fallback")), QStringLiteral("Fallback"));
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
        QVERIFY(isSecureServerUrl(QStringLiteral("https://comiread.codevcn.site")));
        QVERIFY(isSecureServerUrl(QStringLiteral("http://127.0.0.1:5000")));
        QVERIFY(isSecureServerUrl(QStringLiteral("http://localhost:5000")));
        QVERIFY(!isSecureServerUrl(QStringLiteral("http://comiread.codevcn.site")));
        QVERIFY(!isSecureServerUrl(QStringLiteral("http://47.129.89.212:5000")));
        QVERIFY(!isSecureServerUrl(QStringLiteral("ftp://comiread.codevcn.site")));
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
            {QStringLiteral("iss"), QStringLiteral("https://comiread.codevcn.site")},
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
        QVERIFY2(verifyRs256IdToken(validToken, jwks, QStringLiteral("https://comiread.codevcn.site"), QStringLiteral("comiread-cli"), QStringLiteral("nonce-value-1234567890"), now, &out, &err), qPrintable(err));
        QCOMPARE(out.value(QStringLiteral("preferred_username")).toString(), QStringLiteral("Codevcn"));

        // Wrong nonce rejected
        QVERIFY(!verifyRs256IdToken(validToken, jwks, QStringLiteral("https://comiread.codevcn.site"), QStringLiteral("comiread-cli"), QStringLiteral("wrong-nonce-1234567890"), now, &out, &err));
        // Wrong issuer rejected
        QVERIFY(!verifyRs256IdToken(validToken, jwks, QStringLiteral("https://evil.example"), QStringLiteral("comiread-cli"), QStringLiteral("nonce-value-1234567890"), now, &out, &err));
        // Tampered payload rejected
        QStringList parts = validToken.split(QLatin1Char('.'));
        QJsonObject badClaims = claims;
        badClaims.insert(QStringLiteral("sub"), QStringLiteral("999"));
        parts[1] = QString::fromLatin1(QJsonDocument(badClaims).toJson(QJsonDocument::Compact).toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals));
        QVERIFY(!verifyRs256IdToken(parts.join(QLatin1Char('.')), jwks, QStringLiteral("https://comiread.codevcn.site"), QStringLiteral("comiread-cli"), QStringLiteral("nonce-value-1234567890"), now, &out, &err));
        // alg=none rejected
        const QString noneToken = signJwt(QJsonObject{{QStringLiteral("alg"), QStringLiteral("none")}, {QStringLiteral("kid"), QStringLiteral("test-kid-1")}}, claims);
        QVERIFY(!verifyRs256IdToken(noneToken, jwks, QStringLiteral("https://comiread.codevcn.site"), QStringLiteral("comiread-cli"), QStringLiteral("nonce-value-1234567890"), now, &out, &err));

        BCryptDestroyKey(hKey);
        BCryptCloseAlgorithmProvider(hAlg, 0);
    }
#endif
};

QTEST_MAIN(TestComiCore)
#include "test_core.moc"
