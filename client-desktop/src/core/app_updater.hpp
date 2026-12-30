#pragma once

#include <QJsonArray>
#include <QJsonObject>
#include <QString>
#include <QStringList>
#include <QtGlobal>
#include <functional>

namespace comiread {

struct SemVer {
    int major = 0;
    int minor = 0;
    int patch = 0;
    QString prerelease;
    bool valid = false;

    QString toString() const;
};

SemVer parseSemVer(const QString& raw);
int compareSemVer(const SemVer& a, const SemVer& b);

bool isAllowedUpdateDownloadUrl(const QString& rawUrl, QString* reasonOut = nullptr);

struct ReleaseAssetInfo {
    QString name;
    QString downloadUrl;
    qint64 sizeBytes = 0;
    QString sha256; // lowercase 64-char hex from GitHub assets[].digest
};

struct UpdateReleaseInfo {
    bool valid = false;
    QString tagName;
    QString version; // normalized SemVer string without leading 'v'
    QString name;
    QString releaseUrl;
    QString publishedAt;
    QString body;
    bool prerelease = false;
    ReleaseAssetInfo asset;

    QJsonObject toJson() const;
};

UpdateReleaseInfo parseGitHubReleaseJson(
    const QJsonObject& obj,
    bool requireDigest = true,
    QString* errorOut = nullptr);

UpdateReleaseInfo selectReleaseFromListJson(
    const QJsonArray& arr,
    const QString& targetVersion,
    bool includePrerelease,
    bool requireDigest = true,
    QString* errorOut = nullptr);

struct InstallEnvInfo {
    QString installMode = QStringLiteral("portable"); // "installed" | "portable" | "dev"
    QString appDir;
    QString uninstallerPath;
    bool dirWritable = false;
    bool needsElevation = false;
    bool guiRunning = false;

    QJsonObject toJson() const;
};

struct UpdateCheckOptions {
    QString currentVersion;
    QString repo;
    QString targetVersion; // optional exact version/tag (e.g. "0.3.2" or "v0.3.2")
    bool includePrerelease = false;
    bool noCache = false;
    int cacheTtlSec = 21600; // 6h default (CLI); GUI auto-check passes 86400 (24h)
    int timeoutMs = 15000;
};

struct UpdateCheckResult {
    bool ok = false;
    bool cached = false;
    bool rateLimited = false;
    qint64 rateLimitResetEpoch = 0;
    int httpStatus = 0;
    int exitCode = 0;
    QString errorMessage;
    QString currentVersion;
    UpdateReleaseInfo release;
    bool updateAvailable = false;
    InstallEnvInfo env;

    QJsonObject toJson() const;
};

struct UpdateDownloadResult {
    bool ok = false;
    bool cancelled = false;
    bool reusedCache = false;
    int exitCode = 0;
    QString filePath;
    QString sha256;
    qint64 bytesDownloaded = 0;
    QString errorMessage;
};

class AppUpdater {
public:
    using ProgressCallback = std::function<void(qint64 receivedBytes, qint64 totalBytes)>;
    using CancelCallback = std::function<bool()>;

    static QString defaultRepo();
    static QString defaultDownloadDir();
    static QString updateLogPath();

    static InstallEnvInfo detectInstallEnv(const QString& overrideAppDir = {});
    static bool isGuiProcessRunning();

    static UpdateCheckResult checkForUpdate(const UpdateCheckOptions& opts);

    static UpdateDownloadResult downloadAndVerify(
        const UpdateReleaseInfo& release,
        const QString& destDir = {},
        ProgressCallback onProgress = {},
        CancelCallback isCancelled = {},
        int timeoutMs = 180000);

    static QStringList buildInstallerArgs(
        const QString& installDir,
        const QString& logFile,
        bool silent,
        bool verySilent,
        bool relaunchGui,
        bool closeApps);

    static bool launchInstallerDetached(
        const QString& installerPath,
        const QStringList& args,
        bool elevate,
        qint64* pidOut = nullptr,
        QString* errorOut = nullptr);

    static void cleanupOldInstallers(const QString& cacheDir, const QString& keepFileName = {});
};

} // namespace comiread
