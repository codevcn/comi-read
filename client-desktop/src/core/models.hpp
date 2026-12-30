#pragma once

#include <QJsonObject>
#include <QString>
#include <QStringList>
#include <QtGlobal>

namespace comiread {

enum class InputMode {
    Auto,
    Archive,
    Images,
    Kannimy
};

enum class AuthScheme {
    None,
    BearerJwt,
    ApiKey,
    IngestKey
};

QString inputModeToString(InputMode mode);
InputMode parseInputMode(const QString& raw, bool* ok = nullptr);

/**
 * Enforces HTTPS for all non-loopback server URLs (RFC 8252).
 * Allows http:// only for 127.0.0.1, localhost, or ::1.
 */
bool isSecureServerUrl(const QString& rawUrl, QString* reasonOut = nullptr);

struct ComicMetadata {
    QString series;
    QString originalTitle;
    QString slug;
    QString chapterNumber;
    QString title;
    QString summary;
    QStringList writers;
    QStringList artists;
    QStringList tags;
    QString languageIso;
    QString readingDirection; // "rtl" | "ltr" | ""
    QString status;
    QString seriesUrl;
};

struct PageEntry {
    QString sourcePath;
    QString archiveName;
    bool isFrontCover = false;
};

struct PreparedChapter {
    InputMode detectedMode = InputMode::Archive;
    QString seriesName;
    QString chapterLabel;
    QString outputFileName;
    QString directFilePath; // non-empty if uploading existing .cbz/.zip/.epub/.pdf directly
    QString coverSourcePath;
    ComicMetadata metadata;
    QList<PageEntry> pages;
    bool needsPacking() const { return directFilePath.isEmpty(); }
};

struct ServerCapabilities {
    QString version;
    QStringList supportedExtensions;
    qint64 maxChunkBytes = 25 * 1024 * 1024;
    qint64 maxFileBytes = 512 * 1024 * 1024;
    qint64 minFreeBytes = 3LL * 1024 * 1024 * 1024;
    qint64 diskFreeBytes = -1;
    QString librariesRoot;
};

struct RemoteLibrary {
    int id = 0;
    QString name;
    int type = 0;
    QString defaultFolder;
    int folderCount = 0;
};

struct ClientProfile {
    QString name = QStringLiteral("default");
    QString serverUrl;
    QString authMode = QStringLiteral("oidc"); // "oidc" | "oauth" (legacy ApiKey) | "key" (IngestKey)
    QString clientId = QStringLiteral("comiread-cli");
    QString username;
    QString email;
    QString expiresAtUtc;
    qint64 accessTokenExpiresAt = 0; // Unix epoch seconds
    // Secrets stored exclusively in OS credential store (Windows Credential Manager)
    QString accessToken;
    QString refreshToken;
    QString apiKey;
    int defaultLibraryId = 0;
    int chunkSizeMb = 16;
    QString watchFolder;
    bool watchEnabled = false;
};

struct UpdateCacheData {
    qint64 lastCheckedAt = 0; // Unix epoch seconds
    QString etag;
    QString cachedJson;
    bool includePrerelease = false;
};

struct WhoAmIInfo {
    bool authenticated = false;
    QString authType;
    QString username;
    QString email;
    QString keyName;
    QString expiresAtUtc;
    bool isAdmin = false;
};

struct TokenRefreshUpdate {
    QString accessToken;
    QString refreshToken;
    qint64 accessTokenExpiresAt = 0;
    QString expiresAtUtc;
};

struct BrowserAuthResult {
    bool ok = false;
    bool cancelled = false;
    int exitCode = 0;
    QString accessToken;
    QString refreshToken;
    QString idToken;
    QString apiKey; // kept for legacy callers / tests
    QString keyName;
    QString clientId;
    QString scope;
    QString sub;
    QString username;
    QString email;
    int expiresInSec = 0;
    qint64 accessTokenExpiresAt = 0;
    QString expiresAtUtc;
    QString errorMessage;
};

struct UploadResult {
    bool ok = false;
    bool duplicate = false;
    int exitCode = 0; // 0=ok, 1=runtime, 2=bad input, 3=auth, 4=rejected, 5=duplicate
    QString status;
    QString uploadId;
    QString finalPath;
    QString sha256;
    int libraryId = 0;
    int jobId = 0;
    QString jobStatus;
    QString errorMessage;

    QJsonObject toJson() const;
};

QString sanitizeFileSegment(const QString& raw, const QString& fallback = QStringLiteral("file"));
QString formatChapterLabel(const QString& raw);

} // namespace comiread
