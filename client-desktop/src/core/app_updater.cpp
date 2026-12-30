#include "core/app_updater.hpp"

#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QEventLoop>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QProcess>
#include <QRegularExpression>
#include <QSet>
#include <QTimer>
#include <QUrl>

#include "core/config_store.hpp"
#include "core/hash_utils.hpp"

#ifdef _WIN32
#include <windows.h>
#include <shellapi.h>
#include <tlhelp32.h>
#endif

#ifndef COMIREAD_UPDATE_REPO
#define COMIREAD_UPDATE_REPO "codevcn/comi-read"
#endif

namespace comiread {

namespace {

bool isAllDigits(const QString& s) {
    if (s.isEmpty()) return false;
    for (const QChar ch : s) {
        if (!ch.isDigit()) return false;
    }
    return true;
}

int comparePrerelease(const QString& a, const QString& b) {
    if (a == b) return 0;
    if (a.isEmpty()) return 1;  // stable > prerelease
    if (b.isEmpty()) return -1; // prerelease < stable

    const QStringList partsA = a.split(QLatin1Char('.'));
    const QStringList partsB = b.split(QLatin1Char('.'));
    const int n = qMin(partsA.size(), partsB.size());

    for (int i = 0; i < n; ++i) {
        const QString& pa = partsA[i];
        const QString& pb = partsB[i];
        if (pa == pb) continue;
        const bool numA = isAllDigits(pa);
        const bool numB = isAllDigits(pb);
        if (numA && numB) {
            const qint64 ia = pa.toLongLong();
            const qint64 ib = pb.toLongLong();
            if (ia != ib) return ia < ib ? -1 : 1;
            continue;
        }
        if (numA != numB) return numA ? -1 : 1;
        return pa.compare(pb, Qt::CaseSensitive) < 0 ? -1 : 1;
    }
    if (partsA.size() == partsB.size()) return 0;
    return partsA.size() < partsB.size() ? -1 : 1;
}

QString extractSha256Digest(const QString& rawDigest) {
    const QString trimmed = rawDigest.trimmed().toLower();
    if (!trimmed.startsWith(QLatin1String("sha256:"))) return {};
    const QString hex = trimmed.mid(7).trimmed();
    static const QRegularExpression hexRe(QStringLiteral("^[0-9a-f]{64}$"));
    return hexRe.match(hex).hasMatch() ? hex : QString();
}

QString quoteWinArg(const QString& arg) {
    if (arg.isEmpty()) return QStringLiteral("\"\"");
    if (!arg.contains(QLatin1Char(' ')) && !arg.contains(QLatin1Char('\t')) && !arg.contains(QLatin1Char('"'))) {
        return arg;
    }
    QString out;
    out.append(QLatin1Char('"'));
    int backslashes = 0;
    for (const QChar ch : arg) {
        if (ch == QLatin1Char('\\')) {
            ++backslashes;
        } else if (ch == QLatin1Char('"')) {
            out.append(QString(backslashes * 2 + 1, QLatin1Char('\\')));
            out.append(QLatin1Char('"'));
            backslashes = 0;
        } else {
            out.append(QString(backslashes, QLatin1Char('\\')));
            out.append(ch);
            backslashes = 0;
        }
    }
    out.append(QString(backslashes * 2, QLatin1Char('\\')));
    out.append(QLatin1Char('"'));
    return out;
}

bool testDirectoryWritable(const QString& dirPath) {
    QDir dir(dirPath);
    if (!dir.exists()) return false;
    const QString probeName = QStringLiteral(".comiread-write-probe-%1-%2")
        .arg(QCoreApplication::applicationPid())
        .arg(QDateTime::currentMSecsSinceEpoch());
    const QString probePath = dir.filePath(probeName);
    QFile f(probePath);
    if (!f.open(QIODevice::WriteOnly | QIODevice::NewOnly)) {
        return false;
    }
    f.close();
    QFile::remove(probePath);
    return true;
}

QString formatIsoEpoch(qint64 epochSec) {
    if (epochSec <= 0) return {};
    return QDateTime::fromSecsSinceEpoch(epochSec, Qt::UTC).toLocalTime().toString(QStringLiteral("HH:mm:ss dd/MM/yyyy"));
}

} // namespace

QString SemVer::toString() const {
    if (!valid) return {};
    QString out = QStringLiteral("%1.%2.%3").arg(major).arg(minor).arg(patch);
    if (!prerelease.isEmpty()) {
        out += QLatin1Char('-') + prerelease;
    }
    return out;
}

SemVer parseSemVer(const QString& raw) {
    SemVer v;
    QString s = raw.trimmed();
    if (s.startsWith(QLatin1Char('v')) || s.startsWith(QLatin1Char('V'))) {
        s = s.mid(1);
    }
    const int plusPos = s.indexOf(QLatin1Char('+'));
    if (plusPos >= 0) {
        s = s.left(plusPos);
    }
    static const QRegularExpression re(QStringLiteral("^(\\d+)\\.(\\d+)\\.(\\d+)(?:-([0-9A-Za-z.-]+))?$"));
    const QRegularExpressionMatch m = re.match(s);
    if (!m.hasMatch()) return v;

    bool ok1 = false, ok2 = false, ok3 = false;
    v.major = m.captured(1).toInt(&ok1);
    v.minor = m.captured(2).toInt(&ok2);
    v.patch = m.captured(3).toInt(&ok3);
    v.prerelease = m.captured(4);
    v.valid = ok1 && ok2 && ok3;
    return v;
}

int compareSemVer(const SemVer& a, const SemVer& b) {
    if (a.major != b.major) return a.major < b.major ? -1 : 1;
    if (a.minor != b.minor) return a.minor < b.minor ? -1 : 1;
    if (a.patch != b.patch) return a.patch < b.patch ? -1 : 1;
    return comparePrerelease(a.prerelease, b.prerelease);
}

bool isAllowedUpdateDownloadUrl(const QString& rawUrl, QString* reasonOut) {
    const QUrl url(rawUrl.trimmed());
    if (!url.isValid() || url.scheme().compare(QStringLiteral("https"), Qt::CaseInsensitive) != 0) {
        if (reasonOut) *reasonOut = QStringLiteral("Update URL must use HTTPS: %1").arg(rawUrl);
        return false;
    }
    const QString host = url.host().toLower();
    static const QSet<QString> allowedHosts{
        QStringLiteral("api.github.com"),
        QStringLiteral("github.com"),
        QStringLiteral("release-assets.githubusercontent.com"),
        QStringLiteral("objects.githubusercontent.com"),
    };
    if (!allowedHosts.contains(host)) {
        if (reasonOut) *reasonOut = QStringLiteral("Disallowed update download host: %1").arg(host);
        return false;
    }
    return true;
}

QJsonObject UpdateReleaseInfo::toJson() const {
    return {
        {QStringLiteral("tagName"), tagName},
        {QStringLiteral("version"), version},
        {QStringLiteral("name"), name},
        {QStringLiteral("releaseUrl"), releaseUrl},
        {QStringLiteral("publishedAt"), publishedAt},
        {QStringLiteral("prerelease"), prerelease},
        {QStringLiteral("assetName"), asset.name},
        {QStringLiteral("assetSizeBytes"), asset.sizeBytes},
        {QStringLiteral("sha256"), asset.sha256},
    };
}

QJsonObject InstallEnvInfo::toJson() const {
    return {
        {QStringLiteral("installMode"), installMode},
        {QStringLiteral("appDir"), appDir},
        {QStringLiteral("dirWritable"), dirWritable},
        {QStringLiteral("needsElevation"), needsElevation},
        {QStringLiteral("guiRunning"), guiRunning},
    };
}

QJsonObject UpdateCheckResult::toJson() const {
    QJsonObject obj{
        {QStringLiteral("ok"), ok},
        {QStringLiteral("exitCode"), exitCode},
        {QStringLiteral("currentVersion"), currentVersion},
        {QStringLiteral("updateAvailable"), updateAvailable},
        {QStringLiteral("cached"), cached},
        {QStringLiteral("installMode"), env.installMode},
        {QStringLiteral("installDir"), env.appDir},
        {QStringLiteral("needsElevation"), env.needsElevation},
        {QStringLiteral("guiRunning"), env.guiRunning},
    };
    if (release.valid) {
        obj.insert(QStringLiteral("latestVersion"), release.version);
        obj.insert(QStringLiteral("releaseTag"), release.tagName);
        obj.insert(QStringLiteral("releaseUrl"), release.releaseUrl);
        obj.insert(QStringLiteral("publishedAt"), release.publishedAt);
        obj.insert(QStringLiteral("prerelease"), release.prerelease);
        obj.insert(QStringLiteral("assetName"), release.asset.name);
        obj.insert(QStringLiteral("assetSizeBytes"), release.asset.sizeBytes);
        obj.insert(QStringLiteral("sha256"), release.asset.sha256);
        obj.insert(QStringLiteral("releaseNotesSummary"), release.body.left(1200));
    }
    if (rateLimited) {
        obj.insert(QStringLiteral("rateLimited"), true);
        if (rateLimitResetEpoch > 0) obj.insert(QStringLiteral("rateLimitResetEpoch"), rateLimitResetEpoch);
    }
    if (!errorMessage.isEmpty()) {
        obj.insert(QStringLiteral("error"), errorMessage);
    }
    return obj;
}

UpdateReleaseInfo parseGitHubReleaseJson(
    const QJsonObject& obj,
    bool requireDigest,
    QString* errorOut) {
    UpdateReleaseInfo info;
    if (obj.value(QStringLiteral("draft")).toBool()) {
        if (errorOut) *errorOut = QStringLiteral("Release is a draft.");
        return info;
    }
    const QString tag = obj.value(QStringLiteral("tag_name")).toString().trimmed();
    const SemVer sv = parseSemVer(tag);
    if (!sv.valid) {
        if (errorOut) *errorOut = QStringLiteral("Release tag is not valid SemVer: %1").arg(tag);
        return info;
    }

    const QString expectedExact = QStringLiteral("ComiRead-Setup-%1.exe").arg(sv.toString());
    static const QRegularExpression setupRe(QStringLiteral("^ComiRead-Setup-.*\\.exe$"), QRegularExpression::CaseInsensitiveOption);

    const QJsonArray assets = obj.value(QStringLiteral("assets")).toArray();
    QJsonObject chosen;
    for (const QJsonValue& val : assets) {
        const QJsonObject a = val.toObject();
        const QString name = a.value(QStringLiteral("name")).toString().trimmed();
        if (name.compare(expectedExact, Qt::CaseInsensitive) == 0) {
            chosen = a;
            break;
        }
        if (chosen.isEmpty() && setupRe.match(name).hasMatch()) {
            chosen = a;
        }
    }

    if (chosen.isEmpty()) {
        if (errorOut) *errorOut = QStringLiteral("No ComiRead-Setup-*.exe asset found in release %1.").arg(tag);
        return info;
    }

    const QString dlUrl = chosen.value(QStringLiteral("browser_download_url")).toString().trimmed();
    QString urlErr;
    if (!isAllowedUpdateDownloadUrl(dlUrl, &urlErr)) {
        if (errorOut) *errorOut = urlErr;
        return info;
    }

    const QString sha256 = extractSha256Digest(chosen.value(QStringLiteral("digest")).toString());
    if (requireDigest && sha256.isEmpty()) {
        if (errorOut) *errorOut = QStringLiteral("Release asset %1 is missing a valid sha256 digest.").arg(chosen.value(QStringLiteral("name")).toString());
        return info;
    }

    info.valid = true;
    info.tagName = tag;
    info.version = sv.toString();
    info.name = obj.value(QStringLiteral("name")).toString().trimmed();
    if (info.name.isEmpty()) info.name = tag;
    info.releaseUrl = obj.value(QStringLiteral("html_url")).toString().trimmed();
    info.publishedAt = obj.value(QStringLiteral("published_at")).toString().trimmed();
    info.body = obj.value(QStringLiteral("body")).toString().trimmed();
    info.prerelease = obj.value(QStringLiteral("prerelease")).toBool();
    info.asset.name = chosen.value(QStringLiteral("name")).toString().trimmed();
    info.asset.downloadUrl = dlUrl;
    info.asset.sizeBytes = chosen.value(QStringLiteral("size")).toInteger();
    info.asset.sha256 = sha256;
    return info;
}

UpdateReleaseInfo selectReleaseFromListJson(
    const QJsonArray& arr,
    const QString& targetVersion,
    bool includePrerelease,
    bool requireDigest,
    QString* errorOut) {
    const QString trimmedTarget = targetVersion.trimmed();
    const SemVer targetSv = trimmedTarget.isEmpty() ? SemVer{} : parseSemVer(trimmedTarget);
    if (!trimmedTarget.isEmpty() && !targetSv.valid) {
        if (errorOut) *errorOut = QStringLiteral("Invalid target version format: %1 (expected X.Y.Z or vX.Y.Z)").arg(trimmedTarget);
        return {};
    }

    UpdateReleaseInfo best;
    SemVer bestSv;
    QString lastErr;

    for (const QJsonValue& val : arr) {
        if (!val.isObject()) continue;
        const QJsonObject obj = val.toObject();
        if (obj.value(QStringLiteral("draft")).toBool()) continue;
        const bool isPre = obj.value(QStringLiteral("prerelease")).toBool();
        if (targetSv.valid) {
            const SemVer candSv = parseSemVer(obj.value(QStringLiteral("tag_name")).toString());
            if (!candSv.valid || compareSemVer(candSv, targetSv) != 0) continue;
            return parseGitHubReleaseJson(obj, requireDigest, errorOut);
        }
        if (isPre && !includePrerelease) continue;

        QString err;
        const UpdateReleaseInfo cand = parseGitHubReleaseJson(obj, requireDigest, &err);
        if (!cand.valid) {
            lastErr = err;
            continue;
        }
        const SemVer candSv = parseSemVer(cand.version);
        if (!best.valid || compareSemVer(candSv, bestSv) > 0) {
            best = cand;
            bestSv = candSv;
        }
    }

    if (!best.valid && errorOut) {
        if (targetSv.valid) {
            *errorOut = QStringLiteral("Release version %1 not found on GitHub.").arg(targetSv.toString());
        } else {
            *errorOut = lastErr.isEmpty() ? QStringLiteral("No compatible release found on GitHub.") : lastErr;
        }
    }
    return best;
}

QString AppUpdater::defaultRepo() {
    return QStringLiteral(COMIREAD_UPDATE_REPO);
}

QString AppUpdater::defaultDownloadDir() {
    return QDir::cleanPath(QDir::tempPath() + QStringLiteral("/ComiRead/updates"));
}

QString AppUpdater::updateLogPath() {
    return QDir::cleanPath(defaultDownloadDir() + QStringLiteral("/update.log"));
}

bool AppUpdater::isGuiProcessRunning() {
#ifdef _WIN32
    const DWORD selfPid = GetCurrentProcessId();
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return false;
    PROCESSENTRY32W entry{};
    entry.dwSize = sizeof(entry);
    bool found = false;
    if (Process32FirstW(snap, &entry)) {
        do {
            if (entry.th32ProcessID != selfPid && _wcsicmp(entry.szExeFile, L"comiread-gui.exe") == 0) {
                found = true;
                break;
            }
        } while (Process32NextW(snap, &entry));
    }
    CloseHandle(snap);
    return found;
#else
    return false;
#endif
}

InstallEnvInfo AppUpdater::detectInstallEnv(const QString& overrideAppDir) {
    InstallEnvInfo info;
    const QString rawDir = overrideAppDir.trimmed().isEmpty()
        ? QCoreApplication::applicationDirPath()
        : overrideAppDir.trimmed();
    info.appDir = QDir::cleanPath(rawDir);
    info.uninstallerPath = QDir(info.appDir).filePath(QStringLiteral("unins000.exe"));

    const QString lowerDir = info.appDir.toLower();
    if (QFileInfo::exists(info.uninstallerPath)) {
        info.installMode = QStringLiteral("installed");
    } else if (QFileInfo::exists(QDir(info.appDir).filePath(QStringLiteral("CMakeCache.txt")))
        || lowerDir.contains(QStringLiteral("/client-desktop/build/"))) {
        info.installMode = QStringLiteral("dev");
    } else {
        info.installMode = QStringLiteral("portable");
    }

    info.dirWritable = testDirectoryWritable(info.appDir);
    info.needsElevation = (info.installMode == QLatin1String("installed")) && !info.dirWritable;
    info.guiRunning = isGuiProcessRunning();
    return info;
}

UpdateCheckResult AppUpdater::checkForUpdate(const UpdateCheckOptions& opts) {
    UpdateCheckResult res;
    res.currentVersion = opts.currentVersion.trimmed().isEmpty()
        ? QCoreApplication::applicationVersion()
        : opts.currentVersion.trimmed();
    res.env = detectInstallEnv();

    const SemVer curSv = parseSemVer(res.currentVersion);
    if (!curSv.valid) {
        res.exitCode = 2;
        res.errorMessage = QStringLiteral("Current application version is not valid SemVer: %1").arg(res.currentVersion);
        return res;
    }

    const QString repo = opts.repo.trimmed().isEmpty() ? defaultRepo() : opts.repo.trimmed();
    const bool usingCustomTarget = !opts.targetVersion.trimmed().isEmpty();
    if (usingCustomTarget && !parseSemVer(opts.targetVersion).valid) {
        res.exitCode = 2;
        res.errorMessage = QStringLiteral("Invalid --to version format: %1 (expected X.Y.Z or vX.Y.Z)").arg(opts.targetVersion);
        return res;
    }

    const bool canUseCache = !usingCustomTarget && !opts.noCache;
    const UpdateCacheData cache = ConfigStore::loadUpdateCache();
    const qint64 nowEpoch = QDateTime::currentSecsSinceEpoch();

    auto applyRelease = [&](const UpdateReleaseInfo& rel, bool fromCache) {
        res.ok = true;
        res.cached = fromCache;
        res.exitCode = 0;
        res.release = rel;
        const SemVer latestSv = parseSemVer(rel.version);
        res.updateAvailable = latestSv.valid && (usingCustomTarget
            ? compareSemVer(latestSv, curSv) != 0
            : compareSemVer(latestSv, curSv) > 0);
    };

    if (canUseCache
        && cache.includePrerelease == opts.includePrerelease
        && !cache.cachedJson.isEmpty()
        && cache.lastCheckedAt > 0
        && (nowEpoch - cache.lastCheckedAt) < opts.cacheTtlSec) {
        const QJsonDocument doc = QJsonDocument::fromJson(cache.cachedJson.toUtf8());
        QString parseErr;
        const UpdateReleaseInfo rel = doc.isArray()
            ? selectReleaseFromListJson(doc.array(), {}, opts.includePrerelease, true, &parseErr)
            : parseGitHubReleaseJson(doc.object(), true, &parseErr);
        if (rel.valid) {
            applyRelease(rel, true);
            return res;
        }
    }

    const bool fetchList = usingCustomTarget || opts.includePrerelease;
    const QString endpoint = fetchList
        ? QStringLiteral("https://api.github.com/repos/%1/releases?per_page=20").arg(repo)
        : QStringLiteral("https://api.github.com/repos/%1/releases/latest").arg(repo);

    QNetworkAccessManager nam;
    QNetworkRequest req{QUrl(endpoint)};
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::NoLessSafeRedirectPolicy);
    req.setRawHeader("Accept", "application/vnd.github+json");
    req.setRawHeader("X-GitHub-Api-Version", "2022-11-28");
    req.setRawHeader("User-Agent", QByteArray("ComiReadClient/") + res.currentVersion.toUtf8());
    if (!usingCustomTarget && !opts.noCache && cache.includePrerelease == opts.includePrerelease && !cache.etag.isEmpty()) {
        req.setRawHeader("If-None-Match", cache.etag.toUtf8());
    }

    QNetworkReply* reply = nam.get(req);
    QEventLoop loop;
    QTimer timer;
    timer.setSingleShot(true);
    bool timedOut = false;

    QObject::connect(&timer, &QTimer::timeout, [&]() {
        timedOut = true;
        reply->abort();
    });
    QObject::connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);

    timer.start(opts.timeoutMs > 0 ? opts.timeoutMs : 15000);
    loop.exec();
    timer.stop();

    res.httpStatus = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const QByteArray payload = reply->readAll();
    const QString etagHeader = QString::fromUtf8(reply->rawHeader("ETag")).trimmed();
    const QString resetHeader = QString::fromUtf8(reply->rawHeader("X-RateLimit-Reset")).trimmed();
    const QString remainingHeader = QString::fromUtf8(reply->rawHeader("X-RateLimit-Remaining")).trimmed();
    const auto netErr = reply->error();
    const QString netErrStr = reply->errorString();
    reply->deleteLater();

    if (timedOut) {
        res.exitCode = 1;
        res.errorMessage = QStringLiteral("Timed out while checking GitHub Releases.");
        return res;
    }

    if (res.httpStatus == 304 && !cache.cachedJson.isEmpty()) {
        const QJsonDocument doc = QJsonDocument::fromJson(cache.cachedJson.toUtf8());
        QString parseErr;
        const UpdateReleaseInfo rel = doc.isArray()
            ? selectReleaseFromListJson(doc.array(), {}, opts.includePrerelease, true, &parseErr)
            : parseGitHubReleaseJson(doc.object(), true, &parseErr);
        if (rel.valid) {
            UpdateCacheData updated = cache;
            updated.lastCheckedAt = nowEpoch;
            ConfigStore::saveUpdateCache(updated);
            applyRelease(rel, true);
            return res;
        }
    }

    if (res.httpStatus == 403 || res.httpStatus == 429) {
        const bool isLimit = remainingHeader == QLatin1String("0") || res.httpStatus == 429
            || payload.toLower().contains("rate limit");
        if (isLimit) {
            res.rateLimited = true;
            res.rateLimitResetEpoch = resetHeader.toLongLong();
            res.exitCode = 1;
            const QString resetText = res.rateLimitResetEpoch > 0
                ? QStringLiteral(" Thử lại sau %1.").arg(formatIsoEpoch(res.rateLimitResetEpoch))
                : QString();
            res.errorMessage = QStringLiteral("GitHub API rate limit exceeded.%1 (https://github.com/%2/releases)").arg(resetText, repo);
            return res;
        }
    }

    if (res.httpStatus == 404) {
        res.exitCode = 2;
        res.errorMessage = QStringLiteral("No published release found for %1.").arg(repo);
        return res;
    }

    if (netErr != QNetworkReply::NoError && res.httpStatus == 0) {
        res.exitCode = 1;
        res.errorMessage = QStringLiteral("Network error checking updates: %1").arg(netErrStr);
        return res;
    }

    if (res.httpStatus < 200 || res.httpStatus >= 300) {
        res.exitCode = 1;
        res.errorMessage = QStringLiteral("GitHub Releases API returned HTTP %1.").arg(res.httpStatus);
        return res;
    }

    const QJsonDocument doc = QJsonDocument::fromJson(payload);
    QString parseErr;
    const UpdateReleaseInfo rel = fetchList
        ? selectReleaseFromListJson(doc.array(), opts.targetVersion, opts.includePrerelease, true, &parseErr)
        : parseGitHubReleaseJson(doc.object(), true, &parseErr);

    if (!rel.valid) {
        res.exitCode = usingCustomTarget ? 2 : 1;
        res.errorMessage = parseErr.isEmpty() ? QStringLiteral("Failed to parse GitHub release metadata.") : parseErr;
        return res;
    }

    if (!usingCustomTarget) {
        UpdateCacheData next;
        next.lastCheckedAt = nowEpoch;
        next.etag = etagHeader;
        next.cachedJson = QString::fromUtf8(payload);
        next.includePrerelease = opts.includePrerelease;
        ConfigStore::saveUpdateCache(next);
    }

    applyRelease(rel, false);
    return res;
}

UpdateDownloadResult AppUpdater::downloadAndVerify(
    const UpdateReleaseInfo& release,
    const QString& destDir,
    ProgressCallback onProgress,
    CancelCallback isCancelled,
    int timeoutMs) {
    UpdateDownloadResult out;
    if (!release.valid || release.asset.name.isEmpty()) {
        out.exitCode = 2;
        out.errorMessage = QStringLiteral("Invalid release metadata.");
        return out;
    }

    QString urlErr;
    if (!isAllowedUpdateDownloadUrl(release.asset.downloadUrl, &urlErr)) {
        out.exitCode = 1;
        out.errorMessage = urlErr;
        return out;
    }

    if (release.asset.sha256.isEmpty()) {
        out.exitCode = 1;
        out.errorMessage = QStringLiteral("Missing SHA-256 digest from GitHub release metadata; refusing unverified download.");
        return out;
    }

    const QString targetDir = QDir::cleanPath(destDir.trimmed().isEmpty() ? defaultDownloadDir() : destDir.trimmed());
    if (!QDir().mkpath(targetDir)) {
        out.exitCode = 1;
        out.errorMessage = QStringLiteral("Could not create download directory: %1").arg(targetDir);
        return out;
    }

    const QString finalPath = QDir(targetDir).filePath(QFileInfo(release.asset.name).fileName());
    if (QFileInfo::exists(finalPath)) {
        QString hErr;
        const QString existingHash = sha256FileHex(finalPath, &hErr).toLower();
        if (!existingHash.isEmpty() && existingHash == release.asset.sha256.toLower()) {
            out.ok = true;
            out.reusedCache = true;
            out.exitCode = 0;
            out.filePath = finalPath;
            out.sha256 = existingHash;
            out.bytesDownloaded = QFileInfo(finalPath).size();
            if (onProgress) onProgress(out.bytesDownloaded, out.bytesDownloaded);
            return out;
        }
        QFile::remove(finalPath);
    }

    const QString partPath = finalPath + QStringLiteral(".part");
    QFile::remove(partPath);

    QFile partFile(partPath);
    if (!partFile.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        out.exitCode = 1;
        out.errorMessage = QStringLiteral("Could not open temp file for writing: %1").arg(partPath);
        return out;
    }

    // Manual redirect loop (max 5 hops) so every redirect target is validated against the HTTPS host allowlist
    QUrl currentUrl(release.asset.downloadUrl);
    QNetworkAccessManager nam;
    qint64 totalWritten = 0;
    bool okTransfer = false;
    bool abortedByCancel = false;
    bool timedOut = false;
    QString transferErr;

    for (int hop = 0; hop < 6; ++hop) {
        QString hopUrlErr;
        if (!isAllowedUpdateDownloadUrl(currentUrl.toString(), &hopUrlErr)) {
            transferErr = hopUrlErr;
            break;
        }

        QNetworkRequest req(currentUrl);
        req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
        req.setRawHeader("User-Agent", QByteArray("ComiReadClient/") + QCoreApplication::applicationVersion().toUtf8());

        QNetworkReply* reply = nam.get(req);
        QEventLoop loop;
        QTimer timer;
        timer.setSingleShot(true);
        QTimer cancelTimer;
        cancelTimer.setInterval(120);

        bool redirect = false;
        QUrl nextUrl;
        qint64 expectedTotal = release.asset.sizeBytes;

        QObject::connect(&timer, &QTimer::timeout, [&]() {
            timedOut = true;
            reply->abort();
        });
        QObject::connect(&cancelTimer, &QTimer::timeout, [&]() {
            if (isCancelled && isCancelled()) {
                abortedByCancel = true;
                reply->abort();
            }
        });
        QObject::connect(reply, &QNetworkReply::metaDataChanged, [&]() {
            const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            if (status >= 300 && status < 400) {
                redirect = true;
                nextUrl = currentUrl.resolved(reply->header(QNetworkRequest::LocationHeader).toUrl());
            } else {
                const qint64 cl = reply->header(QNetworkRequest::ContentLengthHeader).toLongLong();
                if (cl > 0) expectedTotal = cl;
            }
        });
        QObject::connect(reply, &QNetworkReply::readyRead, [&]() {
            if (redirect) {
                reply->readAll();
                return;
            }
            const QByteArray chunk = reply->readAll();
            if (!chunk.isEmpty()) {
                partFile.write(chunk);
                totalWritten += chunk.size();
                if (onProgress) onProgress(totalWritten, expectedTotal);
            }
        });
        QObject::connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);

        timer.start(timeoutMs > 0 ? timeoutMs : 180000);
        if (isCancelled) cancelTimer.start();
        loop.exec();
        timer.stop();
        cancelTimer.stop();

        const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        if (status >= 300 && status < 400) {
            redirect = true;
            nextUrl = currentUrl.resolved(reply->header(QNetworkRequest::LocationHeader).toUrl());
            reply->deleteLater();
            if (!nextUrl.isValid()) {
                transferErr = QStringLiteral("Invalid redirect location while downloading update.");
                break;
            }
            currentUrl = nextUrl;
            continue;
        }

        if (!redirect) {
            const QByteArray tail = reply->readAll();
            if (!tail.isEmpty()) {
                partFile.write(tail);
                totalWritten += tail.size();
                if (onProgress) onProgress(totalWritten, expectedTotal);
            }
        }

        const auto netErr = reply->error();
        const QString errStr = reply->errorString();
        reply->deleteLater();

        if (abortedByCancel || timedOut) {
            break;
        }
        if (netErr != QNetworkReply::NoError || status < 200 || status >= 300) {
            transferErr = status > 0
                ? QStringLiteral("Download failed with HTTP %1.").arg(status)
                : QStringLiteral("Download failed: %1").arg(errStr);
            break;
        }

        okTransfer = true;
        break;
    }

    partFile.flush();
    partFile.close();

    if (abortedByCancel) {
        QFile::remove(partPath);
        out.cancelled = true;
        out.exitCode = 1;
        out.errorMessage = QStringLiteral("Update download cancelled.");
        return out;
    }
    if (timedOut) {
        QFile::remove(partPath);
        out.exitCode = 1;
        out.errorMessage = QStringLiteral("Update download timed out.");
        return out;
    }
    if (!okTransfer) {
        QFile::remove(partPath);
        out.exitCode = 1;
        out.errorMessage = transferErr.isEmpty() ? QStringLiteral("Too many redirects downloading update.") : transferErr;
        return out;
    }

    QString hashErr;
    const QString actualHash = sha256FileHex(partPath, &hashErr).toLower();
    if (actualHash.isEmpty()) {
        QFile::remove(partPath);
        out.exitCode = 1;
        out.errorMessage = QStringLiteral("Failed to compute SHA-256 of downloaded file: %1").arg(hashErr);
        return out;
    }
    if (actualHash != release.asset.sha256.toLower()) {
        QFile::remove(partPath);
        out.exitCode = 1;
        out.errorMessage = QStringLiteral("SHA-256 mismatch! Expected %1, got %2. File removed for safety.")
            .arg(release.asset.sha256, actualHash);
        return out;
    }

    if (!QFile::rename(partPath, finalPath)) {
        QFile::remove(partPath);
        out.exitCode = 1;
        out.errorMessage = QStringLiteral("Failed to finalize downloaded installer at %1").arg(finalPath);
        return out;
    }

    out.ok = true;
    out.exitCode = 0;
    out.filePath = finalPath;
    out.sha256 = actualHash;
    out.bytesDownloaded = totalWritten;
    return out;
}

QStringList AppUpdater::buildInstallerArgs(
    const QString& installDir,
    const QString& logFile,
    bool silent,
    bool verySilent,
    bool relaunchGui,
    bool closeApps) {
    QStringList args;
    if (silent || verySilent) {
        args << QStringLiteral("/SP-");
        args << (verySilent ? QStringLiteral("/VERYSILENT") : QStringLiteral("/SILENT"));
        args << QStringLiteral("/NORESTART");
        args << QStringLiteral("/SUPPRESSMSGBOXES");
    }
    if (closeApps) {
        args << QStringLiteral("/CLOSEAPPLICATIONS");
        args << QStringLiteral("/FORCECLOSEAPPLICATIONS");
    }
    if (!installDir.trimmed().isEmpty()) {
        args << QStringLiteral("/DIR=%1").arg(QDir::toNativeSeparators(installDir.trimmed()));
    }
    if (!logFile.trimmed().isEmpty()) {
        args << QStringLiteral("/LOG=%1").arg(QDir::toNativeSeparators(logFile.trimmed()));
    }
    if (relaunchGui) {
        args << QStringLiteral("/RELAUNCHGUI=1");
    }
    return args;
}

bool AppUpdater::launchInstallerDetached(
    const QString& installerPath,
    const QStringList& args,
    bool elevate,
    qint64* pidOut,
    QString* errorOut) {
    if (!QFileInfo::exists(installerPath)) {
        if (errorOut) *errorOut = QStringLiteral("Installer file not found: %1").arg(installerPath);
        return false;
    }

#ifdef _WIN32
    if (elevate) {
        QStringList quoted;
        for (const QString& a : args) {
            quoted.append(quoteWinArg(a));
        }
        const QString params = quoted.join(QLatin1Char(' '));
        const QString nativeExe = QDir::toNativeSeparators(installerPath);

        SHELLEXECUTEINFOW sei{};
        sei.cbSize = sizeof(sei);
        sei.fMask = SEE_MASK_NOCLOSEPROCESS;
        sei.lpVerb = L"runas";
        sei.lpFile = reinterpret_cast<LPCWSTR>(nativeExe.utf16());
        sei.lpParameters = reinterpret_cast<LPCWSTR>(params.utf16());
        sei.nShow = SW_SHOWNORMAL;

        if (!ShellExecuteExW(&sei)) {
            const DWORD err = GetLastError();
            if (errorOut) {
                *errorOut = (err == ERROR_CANCELLED)
                    ? QStringLiteral("Elevation (UAC) was cancelled by user.")
                    : QStringLiteral("Failed to launch elevated installer (Win32 error %1).").arg(err);
            }
            return false;
        }
        if (pidOut && sei.hProcess) {
            *pidOut = static_cast<qint64>(GetProcessId(sei.hProcess));
        }
        if (sei.hProcess) {
            CloseHandle(sei.hProcess);
        }
        return true;
    }
#else
    Q_UNUSED(elevate);
#endif

    qint64 pid = 0;
    const bool started = QProcess::startDetached(installerPath, args, QFileInfo(installerPath).absolutePath(), &pid);
    if (!started) {
        if (errorOut) *errorOut = QStringLiteral("Failed to start installer process: %1").arg(installerPath);
        return false;
    }
    if (pidOut) *pidOut = pid;
    return true;
}

void AppUpdater::cleanupOldInstallers(const QString& cacheDir, const QString& keepFileName) {
    QDir dir(cacheDir.trimmed().isEmpty() ? defaultDownloadDir() : cacheDir.trimmed());
    if (!dir.exists()) return;
    const QString keepLower = keepFileName.trimmed().toLower();
    const QFileInfoList entries = dir.entryInfoList(
        QStringList{QStringLiteral("ComiRead-Setup-*.exe"), QStringLiteral("ComiRead-Setup-*.part")},
        QDir::Files);
    for (const QFileInfo& fi : entries) {
        if (!keepLower.isEmpty() && fi.fileName().toLower() == keepLower) continue;
        QFile::remove(fi.absoluteFilePath());
    }
}

} // namespace comiread
