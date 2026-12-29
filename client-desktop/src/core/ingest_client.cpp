#include "core/ingest_client.hpp"

#include <QDateTime>
#include <QDir>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QSet>
#include <QTemporaryDir>
#include <QThread>
#include <QTimer>
#include <QUrl>
#include <QUrlQuery>

#include "core/cbz_packer.hpp"
#include "core/hash_utils.hpp"

namespace comiread {

IngestClient::IngestClient(QString serverUrl, ResolvedAuth auth, QObject* parent)
    : QObject(parent)
    , m_serverUrl(normalizeBaseUrl(serverUrl))
    , m_auth(std::move(auth)) {
}

void IngestClient::setCredentials(const QString& serverUrl, const ResolvedAuth& auth) {
    m_serverUrl = normalizeBaseUrl(serverUrl);
    m_auth = auth;
}

void IngestClient::setTokenRefreshCallback(TokenRefreshCallback cb) {
    m_onTokenRefreshed = std::move(cb);
}

QString IngestClient::normalizeBaseUrl(const QString& url) {
    QString out = url.trimmed();
    while (out.endsWith(QLatin1Char('/'))) {
        out.chop(1);
    }
    return out;
}

int IngestClient::classifyHttpExitCode(int httpStatus) {
    if (httpStatus == 401 || httpStatus == 403) return 3;
    if (httpStatus == 400 || httpStatus == 409 || httpStatus == 413 || httpStatus == 422 || httpStatus == 507 || httpStatus == 503) return 4;
    return 1;
}

IngestClient::HttpResponse IngestClient::sendRequest(
    const QString& method,
    const QString& apiPath,
    const QByteArray& body,
    const QString& contentType,
    const QList<QPair<QByteArray, QByteArray>>& extraHeaders,
    int timeoutMs,
    bool allowAuthRefresh) {
    HttpResponse res;
    if (m_serverUrl.isEmpty()) {
        res.networkError = QStringLiteral("Server URL is empty");
        return res;
    }

    QString urlErr;
    const QString fullUrl = m_serverUrl + apiPath;
    if (!isSecureServerUrl(fullUrl, &urlErr)) {
        res.networkError = urlErr;
        return res;
    }

    const QUrl url(fullUrl);
    QNetworkRequest req(url);
    req.setRawHeader("Accept", "application/json");
    if (!m_auth.credential.isEmpty()) {
        switch (m_auth.scheme) {
        case AuthScheme::BearerJwt:
            req.setRawHeader("Authorization", QByteArray("Bearer ") + m_auth.credential.toUtf8());
            break;
        case AuthScheme::ApiKey:
            req.setRawHeader("X-Api-Key", m_auth.credential.toUtf8());
            break;
        case AuthScheme::IngestKey:
            req.setRawHeader("X-Ingest-Key", m_auth.credential.toUtf8());
            break;
        case AuthScheme::None:
            break;
        }
    }
    if (!body.isEmpty() && !contentType.isEmpty()) {
        req.setHeader(QNetworkRequest::ContentTypeHeader, contentType);
    }
    for (const auto& kv : extraHeaders) {
        req.setRawHeader(kv.first, kv.second);
    }

    QNetworkReply* reply = nullptr;
    if (method == QLatin1String("GET")) {
        reply = m_nam.get(req);
    } else if (method == QLatin1String("POST")) {
        reply = m_nam.post(req, body);
    } else if (method == QLatin1String("PUT")) {
        reply = m_nam.put(req, body);
    } else if (method == QLatin1String("DELETE")) {
        reply = m_nam.deleteResource(req);
    } else {
        reply = m_nam.sendCustomRequest(req, method.toUtf8(), body);
    }

    QEventLoop loop;
    QTimer timer;
    timer.setSingleShot(true);
    QObject::connect(&timer, &QTimer::timeout, &loop, [&]() {
        res.timedOut = true;
        reply->abort();
    });
    QObject::connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);
    timer.start(timeoutMs);
    loop.exec();
    timer.stop();

    res.status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    res.body = reply->readAll();
    if (reply->error() != QNetworkReply::NoError && res.status == 0) {
        res.networkError = res.timedOut ? QStringLiteral("Request timed out") : reply->errorString();
    } else if (reply->error() != QNetworkReply::NoError && res.body.isEmpty()) {
        res.networkError = reply->errorString();
    }
    reply->deleteLater();

    // Auto-refresh expired OIDC access_token once using refresh_token
    if (allowAuthRefresh
        && res.status == 401
        && m_auth.scheme == AuthScheme::BearerJwt
        && !m_auth.refreshToken.isEmpty()
        && apiPath != QLatin1String("/api/ingest/auth/token")
        && apiPath != QLatin1String("/api/ingest/auth/logout")) {
        QString refErr;
        if (refreshAccessToken(&refErr)) {
            return sendRequest(method, apiPath, body, contentType, extraHeaders, timeoutMs, false);
        }
    }

    return res;
}

static QString extractServerMessage(const QByteArray& body, const QString& fallback) {
    const QJsonDocument doc = QJsonDocument::fromJson(body);
    if (doc.isObject()) {
        const QJsonObject obj = doc.object();
        const QJsonValue msg = obj.value(QStringLiteral("message"));
        if (msg.isString() && !msg.toString().isEmpty()) return msg.toString();
        if (msg.isArray() && !msg.toArray().isEmpty()) return msg.toArray().first().toString();
    }
    const QString text = QString::fromUtf8(body).trimmed();
    if (!text.isEmpty() && text.size() < 400) return text;
    return fallback;
}

BrowserAuthResult IngestClient::exchangeOidcCode(
    const QString& tokenPath,
    const QString& code,
    const QString& codeVerifier,
    const QString& redirectUri,
    const QString& clientId,
    QString* errorOut) {
    BrowserAuthResult out;
    QUrlQuery form;
    form.addQueryItem(QStringLiteral("grant_type"), QStringLiteral("authorization_code"));
    form.addQueryItem(QStringLiteral("code"), code);
    form.addQueryItem(QStringLiteral("code_verifier"), codeVerifier);
    form.addQueryItem(QStringLiteral("redirect_uri"), redirectUri);
    form.addQueryItem(QStringLiteral("client_id"), clientId);

    const QString path = tokenPath.isEmpty() ? QStringLiteral("/api/ingest/auth/token") : tokenPath;
    const HttpResponse res = sendRequest(
        QStringLiteral("POST"),
        path,
        form.toString(QUrl::FullyEncoded).toUtf8(),
        QStringLiteral("application/x-www-form-urlencoded"),
        {},
        30000,
        false);
    if (res.status != 200) {
        out.exitCode = classifyHttpExitCode(res.status);
        out.errorMessage = res.status > 0
            ? extractServerMessage(res.body, QStringLiteral("HTTP %1").arg(res.status))
            : res.networkError;
        if (errorOut) *errorOut = out.errorMessage;
        return out;
    }

    const QJsonObject obj = QJsonDocument::fromJson(res.body).object();
    out.ok = true;
    out.exitCode = 0;
    out.accessToken = obj.value(QStringLiteral("access_token")).toString();
    out.refreshToken = obj.value(QStringLiteral("refresh_token")).toString();
    out.idToken = obj.value(QStringLiteral("id_token")).toString();
    out.scope = obj.value(QStringLiteral("scope")).toString();
    out.expiresInSec = obj.value(QStringLiteral("expires_in")).toInt(3600);
    out.accessTokenExpiresAt = QDateTime::currentSecsSinceEpoch() + out.expiresInSec;
    out.username = obj.value(QStringLiteral("username")).toString();
    out.expiresAtUtc = obj.value(QStringLiteral("expires_at_utc")).toString();
    out.clientId = clientId;
    return out;
}

bool IngestClient::refreshAccessToken(QString* errorOut) {
    if (m_auth.refreshToken.isEmpty()) {
        if (errorOut) *errorOut = QStringLiteral("No refresh_token available");
        return false;
    }

    QUrlQuery form;
    form.addQueryItem(QStringLiteral("grant_type"), QStringLiteral("refresh_token"));
    form.addQueryItem(QStringLiteral("refresh_token"), m_auth.refreshToken);
    if (!m_auth.clientId.isEmpty()) {
        form.addQueryItem(QStringLiteral("client_id"), m_auth.clientId);
    }

    const HttpResponse res = sendRequest(
        QStringLiteral("POST"),
        QStringLiteral("/api/ingest/auth/token"),
        form.toString(QUrl::FullyEncoded).toUtf8(),
        QStringLiteral("application/x-www-form-urlencoded"),
        {},
        20000,
        false);
    if (res.status != 200) {
        if (errorOut) {
            *errorOut = res.status > 0
                ? extractServerMessage(res.body, QStringLiteral("HTTP %1").arg(res.status))
                : res.networkError;
        }
        return false;
    }

    const QJsonObject obj = QJsonDocument::fromJson(res.body).object();
    const QString newAccess = obj.value(QStringLiteral("access_token")).toString().trimmed();
    const QString newRefresh = obj.value(QStringLiteral("refresh_token")).toString().trimmed();
    if (newAccess.isEmpty() || newRefresh.isEmpty()) {
        if (errorOut) *errorOut = QStringLiteral("Refresh response missing tokens");
        return false;
    }

    const int expiresIn = obj.value(QStringLiteral("expires_in")).toInt(3600);
    m_auth.credential = newAccess;
    m_auth.refreshToken = newRefresh;
    m_auth.scheme = AuthScheme::BearerJwt;

    if (m_onTokenRefreshed) {
        TokenRefreshUpdate upd;
        upd.accessToken = newAccess;
        upd.refreshToken = newRefresh;
        upd.accessTokenExpiresAt = QDateTime::currentSecsSinceEpoch() + expiresIn;
        upd.expiresAtUtc = obj.value(QStringLiteral("expires_at_utc")).toString();
        m_onTokenRefreshed(upd);
    }
    return true;
}

WhoAmIInfo IngestClient::fetchWhoAmI(QString* errorOut, int* httpStatusOut) {
    WhoAmIInfo info;
    const HttpResponse res = sendRequest(QStringLiteral("GET"), QStringLiteral("/api/ingest/auth/whoami"), {}, {}, {}, 20000);
    if (httpStatusOut) *httpStatusOut = res.status;
    if (res.status != 200) {
        if (errorOut) {
            *errorOut = res.status > 0
                ? extractServerMessage(res.body, QStringLiteral("HTTP %1").arg(res.status))
                : res.networkError;
        }
        return info;
    }
    const QJsonObject obj = QJsonDocument::fromJson(res.body).object();
    info.authenticated = obj.value(QStringLiteral("authenticated")).toBool(true);
    info.authType = obj.value(QStringLiteral("authType")).toString();
    info.username = obj.value(QStringLiteral("username")).toString();
    info.email = obj.value(QStringLiteral("email")).toString();
    info.keyName = obj.value(QStringLiteral("keyName")).toString();
    info.expiresAtUtc = obj.value(QStringLiteral("expiresAtUtc")).toString();
    info.isAdmin = obj.value(QStringLiteral("isAdmin")).toBool(false);
    return info;
}

bool IngestClient::logout(QString* errorOut) {
    QJsonObject body;
    if (!m_auth.refreshToken.isEmpty()) {
        body.insert(QStringLiteral("refresh_token"), m_auth.refreshToken);
    }
    const HttpResponse res = sendRequest(
        QStringLiteral("POST"),
        QStringLiteral("/api/ingest/auth/logout"),
        QJsonDocument(body).toJson(QJsonDocument::Compact),
        QStringLiteral("application/json"),
        {},
        20000,
        false);
    if (res.status != 200) {
        if (errorOut) {
            *errorOut = res.status > 0
                ? extractServerMessage(res.body, QStringLiteral("HTTP %1").arg(res.status))
                : res.networkError;
        }
        return false;
    }
    return true;
}

ServerCapabilities IngestClient::fetchCapabilities(QString* errorOut, int* httpStatusOut) {
    ServerCapabilities cap;
    const HttpResponse res = sendRequest(QStringLiteral("GET"), QStringLiteral("/api/ingest/capabilities"), {}, {});
    if (httpStatusOut) *httpStatusOut = res.status;
    if (res.status != 200) {
        if (errorOut) {
            *errorOut = res.status > 0
                ? extractServerMessage(res.body, QStringLiteral("HTTP %1").arg(res.status))
                : res.networkError;
        }
        return cap;
    }
    const QJsonObject obj = QJsonDocument::fromJson(res.body).object();
    cap.version = obj.value(QStringLiteral("version")).toString();
    for (const QJsonValue& v : obj.value(QStringLiteral("supportedExtensions")).toArray()) {
        cap.supportedExtensions.append(v.toString());
    }
    cap.maxChunkBytes = static_cast<qint64>(obj.value(QStringLiteral("maxChunkBytes")).toDouble(cap.maxChunkBytes));
    cap.maxFileBytes = static_cast<qint64>(obj.value(QStringLiteral("maxFileBytes")).toDouble(cap.maxFileBytes));
    cap.minFreeBytes = static_cast<qint64>(obj.value(QStringLiteral("minFreeBytes")).toDouble(cap.minFreeBytes));
    if (obj.contains(QStringLiteral("diskFreeBytes")) && !obj.value(QStringLiteral("diskFreeBytes")).isNull()) {
        cap.diskFreeBytes = static_cast<qint64>(obj.value(QStringLiteral("diskFreeBytes")).toDouble(-1));
    }
    cap.librariesRoot = obj.value(QStringLiteral("librariesRoot")).toString();
    return cap;
}

QList<RemoteLibrary> IngestClient::fetchLibraries(QString* errorOut, int* httpStatusOut) {
    QList<RemoteLibrary> out;
    const HttpResponse res = sendRequest(QStringLiteral("GET"), QStringLiteral("/api/ingest/libraries"), {}, {});
    if (httpStatusOut) *httpStatusOut = res.status;
    if (res.status != 200) {
        if (errorOut) {
            *errorOut = res.status > 0
                ? extractServerMessage(res.body, QStringLiteral("HTTP %1").arg(res.status))
                : res.networkError;
        }
        return out;
    }
    const QJsonArray arr = QJsonDocument::fromJson(res.body).array();
    for (const QJsonValue& v : arr) {
        const QJsonObject o = v.toObject();
        RemoteLibrary lib;
        lib.id = o.value(QStringLiteral("id")).toInt();
        lib.name = o.value(QStringLiteral("name")).toString();
        lib.type = o.value(QStringLiteral("type")).toInt();
        lib.defaultFolder = o.value(QStringLiteral("defaultFolder")).toString();
        lib.folderCount = o.value(QStringLiteral("folderCount")).toInt();
        out.append(lib);
    }
    return out;
}

bool IngestClient::pollJobUntilDone(int jobId, QString* finalStatusOut, QString* errorOut, int timeoutSec) {
    QElapsedTimer timer;
    timer.start();
    while (timer.elapsed() < static_cast<qint64>(timeoutSec) * 1000) {
        const HttpResponse res = sendRequest(
            QStringLiteral("GET"),
            QStringLiteral("/api/ingest/jobs/%1").arg(jobId),
            {},
            {},
            {},
            30000);
        if (res.status == 200) {
            const QJsonObject obj = QJsonDocument::fromJson(res.body).object();
            const QString status = obj.value(QStringLiteral("status")).toString();
            if (finalStatusOut) *finalStatusOut = status;
            if (status == QLatin1String("completed")) return true;
            if (status == QLatin1String("failed") || status == QLatin1String("cancelled")) {
                if (errorOut) *errorOut = obj.value(QStringLiteral("lastError")).toString(QStringLiteral("Scan job failed"));
                return false;
            }
        }
        QThread::msleep(500);
    }
    if (errorOut) *errorOut = QStringLiteral("Timed out waiting for scan job #%1").arg(jobId);
    return false;
}

UploadResult IngestClient::uploadFile(
    const QString& filePath,
    const QString& seriesName,
    const UploadOptions& opts,
    const ProgressCallback& onProgress,
    const std::function<bool()>& isCancelled) {
    UploadResult result;
    result.libraryId = opts.libraryId;

    QFileInfo fi(filePath);
    if (!fi.exists() || !fi.isFile()) {
        result.exitCode = 2;
        result.status = QStringLiteral("error");
        result.errorMessage = QStringLiteral("File does not exist: %1").arg(filePath);
        return result;
    }

    const qint64 totalBytes = fi.size();
    if (totalBytes <= 0) {
        result.exitCode = 2;
        result.status = QStringLiteral("error");
        result.errorMessage = QStringLiteral("File is empty: %1").arg(filePath);
        return result;
    }

    if (onProgress) onProgress(QStringLiteral("hashing"), 0, totalBytes, 0, 0);
    QString hashErr;
    const QString digest = sha256FileHex(filePath, &hashErr);
    if (digest.isEmpty()) {
        result.exitCode = 1;
        result.status = QStringLiteral("error");
        result.errorMessage = hashErr;
        return result;
    }
    result.sha256 = digest;

    QString uploadId = opts.resumeSessionId.trimmed();
    qint64 chunkSize = static_cast<qint64>(qBound(1, opts.chunkSizeMb, 25)) * 1024LL * 1024LL;
    int totalChunks = static_cast<int>((totalBytes + chunkSize - 1) / chunkSize);
    QSet<int> uploaded;

    if (!uploadId.isEmpty()) {
        const HttpResponse st = sendRequest(QStringLiteral("GET"), QStringLiteral("/api/ingest/sessions/%1").arg(uploadId), {}, {});
        if (st.status != 200) {
            result.exitCode = classifyHttpExitCode(st.status);
            result.status = QStringLiteral("error");
            result.errorMessage = st.status > 0 ? extractServerMessage(st.body, QStringLiteral("HTTP %1").arg(st.status)) : st.networkError;
            return result;
        }
        const QJsonObject obj = QJsonDocument::fromJson(st.body).object();
        chunkSize = static_cast<qint64>(obj.value(QStringLiteral("chunkSize")).toDouble(chunkSize));
        totalChunks = obj.value(QStringLiteral("totalChunks")).toInt(totalChunks);
        result.libraryId = obj.value(QStringLiteral("libraryId")).toInt(opts.libraryId);
        for (const QJsonValue& v : obj.value(QStringLiteral("uploadedChunks")).toArray()) {
            uploaded.insert(v.toInt());
        }
    } else {
        QString capErr;
        int capHttp = 0;
        const ServerCapabilities cap = fetchCapabilities(&capErr, &capHttp);
        if (capHttp != 200) {
            result.exitCode = classifyHttpExitCode(capHttp);
            result.status = QStringLiteral("error");
            result.errorMessage = QStringLiteral("Capabilities check failed: %1").arg(capErr);
            return result;
        }
        if (cap.maxChunkBytes > 0 && chunkSize > cap.maxChunkBytes) {
            chunkSize = cap.maxChunkBytes;
        }
        if (cap.maxFileBytes > 0 && totalBytes > cap.maxFileBytes) {
            result.exitCode = 4;
            result.status = QStringLiteral("rejected");
            result.errorMessage = QStringLiteral("File exceeds server maxFileBytes (%1)").arg(cap.maxFileBytes);
            return result;
        }

        QJsonObject payload;
        payload.insert(QStringLiteral("libraryId"), opts.libraryId);
        payload.insert(QStringLiteral("seriesName"), seriesName);
        payload.insert(QStringLiteral("fileName"), fi.fileName());
        payload.insert(QStringLiteral("totalBytes"), totalBytes);
        payload.insert(QStringLiteral("chunkSize"), chunkSize);
        payload.insert(QStringLiteral("sha256"), digest);
        payload.insert(QStringLiteral("overwrite"), opts.overwrite);

        const HttpResponse init = sendRequest(
            QStringLiteral("POST"),
            QStringLiteral("/api/ingest/sessions"),
            QJsonDocument(payload).toJson(QJsonDocument::Compact));
        if (init.status != 200 && init.status != 201) {
            result.exitCode = classifyHttpExitCode(init.status);
            result.status = init.status == 409 ? QStringLiteral("conflict") : QStringLiteral("error");
            result.errorMessage = init.status > 0
                ? extractServerMessage(init.body, QStringLiteral("HTTP %1").arg(init.status))
                : init.networkError;
            return result;
        }
        const QJsonObject obj = QJsonDocument::fromJson(init.body).object();
        if (obj.value(QStringLiteral("duplicate")).toBool(false)) {
            result.ok = true;
            result.duplicate = true;
            result.exitCode = 5;
            result.status = QStringLiteral("duplicate");
            result.finalPath = obj.value(QStringLiteral("finalPath")).toString();
            return result;
        }
        uploadId = obj.value(QStringLiteral("uploadId")).toString();
        chunkSize = static_cast<qint64>(obj.value(QStringLiteral("chunkSize")).toDouble(chunkSize));
        totalChunks = obj.value(QStringLiteral("totalChunks")).toInt(1);
    }

    result.uploadId = uploadId;

    QFile file(filePath);
    if (!file.open(QIODevice::ReadOnly)) {
        result.exitCode = 1;
        result.status = QStringLiteral("error");
        result.errorMessage = QStringLiteral("Cannot open file: %1").arg(file.errorString());
        return result;
    }

    qint64 sentTotal = 0;
    for (int idx = 0; idx < totalChunks; ++idx) {
        if (isCancelled && isCancelled()) {
            sendRequest(QStringLiteral("DELETE"), QStringLiteral("/api/ingest/sessions/%1").arg(uploadId), {}, {});
            result.exitCode = 1;
            result.status = QStringLiteral("cancelled");
            result.errorMessage = QStringLiteral("Cancelled by user");
            return result;
        }

        const qint64 offset = static_cast<qint64>(idx) * chunkSize;
        const qint64 expected = qMin(chunkSize, totalBytes - offset);
        if (uploaded.contains(idx)) {
            sentTotal += expected;
            if (onProgress) onProgress(QStringLiteral("uploading"), sentTotal, totalBytes, idx + 1, totalChunks);
            continue;
        }

        if (!file.seek(offset)) {
            result.exitCode = 1;
            result.status = QStringLiteral("error");
            result.errorMessage = QStringLiteral("Seek failed at chunk %1").arg(idx);
            return result;
        }
        const QByteArray chunkData = file.read(expected);
        if (chunkData.size() != expected) {
            result.exitCode = 1;
            result.status = QStringLiteral("error");
            result.errorMessage = QStringLiteral("Short read at chunk %1").arg(idx);
            return result;
        }

        const QString chunkHash = sha256BytesHex(chunkData);
        const QList<QPair<QByteArray, QByteArray>> headers = {
            { "X-Chunk-Sha256", chunkHash.toLatin1() }
        };

        bool chunkOk = false;
        QString lastErr;
        int lastHttp = 0;
        for (int attempt = 0; attempt <= opts.maxRetries; ++attempt) {
            if (attempt > 0) {
                QThread::msleep(static_cast<unsigned long>(500 * (1 << qMin(attempt, 4))));
            }
            const HttpResponse putRes = sendRequest(
                QStringLiteral("PUT"),
                QStringLiteral("/api/ingest/sessions/%1/chunks/%2").arg(uploadId).arg(idx),
                chunkData,
                QStringLiteral("application/octet-stream"),
                headers,
                180000);
            lastHttp = putRes.status;
            if (putRes.status == 200) {
                chunkOk = true;
                break;
            }
            lastErr = putRes.status > 0
                ? extractServerMessage(putRes.body, QStringLiteral("HTTP %1").arg(putRes.status))
                : putRes.networkError;
            if (putRes.status == 400 || putRes.status == 401 || putRes.status == 403 || putRes.status == 404 || putRes.status == 413) {
                break;
            }
        }

        if (!chunkOk) {
            result.exitCode = classifyHttpExitCode(lastHttp);
            result.status = QStringLiteral("error");
            result.errorMessage = QStringLiteral("Chunk %1/%2 failed: %3").arg(idx + 1).arg(totalChunks).arg(lastErr);
            return result;
        }

        sentTotal += expected;
        if (onProgress) onProgress(QStringLiteral("uploading"), sentTotal, totalBytes, idx + 1, totalChunks);
    }
    file.close();

    if (onProgress) onProgress(QStringLiteral("validating"), totalBytes, totalBytes, totalChunks, totalChunks);
    const HttpResponse completeRes = sendRequest(
        QStringLiteral("POST"),
        QStringLiteral("/api/ingest/sessions/%1/complete").arg(uploadId),
        QByteArray("{}"),
        QStringLiteral("application/json"),
        {},
        300000);

    if (completeRes.status != 200) {
        result.exitCode = classifyHttpExitCode(completeRes.status);
        result.status = completeRes.status == 409 ? QStringLiteral("conflict") : QStringLiteral("error");
        result.errorMessage = completeRes.status > 0
            ? extractServerMessage(completeRes.body, QStringLiteral("HTTP %1").arg(completeRes.status))
            : completeRes.networkError;
        return result;
    }

    const QJsonObject done = QJsonDocument::fromJson(completeRes.body).object();
    result.ok = true;
    result.duplicate = done.value(QStringLiteral("duplicate")).toBool(false);
    result.status = done.value(QStringLiteral("status")).toString(QStringLiteral("accepted"));
    result.finalPath = done.value(QStringLiteral("finalPath")).toString();
    result.libraryId = done.value(QStringLiteral("libraryId")).toInt(opts.libraryId);
    result.jobId = done.value(QStringLiteral("jobId")).toInt(0);
    result.exitCode = result.duplicate ? 5 : 0;

    if (!result.duplicate && opts.waitForScan && result.jobId > 0) {
        if (onProgress) onProgress(QStringLiteral("scanning"), totalBytes, totalBytes, totalChunks, totalChunks);
        QString jobErr;
        if (!pollJobUntilDone(result.jobId, &result.jobStatus, &jobErr)) {
            result.errorMessage = jobErr;
            if (result.jobStatus == QLatin1String("failed")) {
                result.ok = false;
                result.exitCode = 1;
                result.status = QStringLiteral("scan_failed");
            }
        }
    }
    return result;
}

UploadResult IngestClient::uploadPreparedChapter(
    const PreparedChapter& chapter,
    const UploadOptions& opts,
    const ProgressCallback& onProgress,
    const std::function<bool()>& isCancelled) {
    if (!chapter.needsPacking()) {
        return uploadFile(chapter.directFilePath, chapter.seriesName, opts, onProgress, isCancelled);
    }

    QTemporaryDir tmpDir;
    if (!tmpDir.isValid()) {
        UploadResult err;
        err.exitCode = 1;
        err.status = QStringLiteral("error");
        err.errorMessage = QStringLiteral("Failed creating temporary directory for CBZ packing");
        return err;
    }

    const QString outDir = opts.tempDir.isEmpty() ? tmpDir.path() : opts.tempDir;
    const QString packedPath = QDir(outDir).filePath(chapter.outputFileName);
    if (onProgress) onProgress(QStringLiteral("packing"), 0, chapter.pages.size(), 0, 0);

    QString packErr;
    if (!packPreparedChapterToCbz(chapter, packedPath, &packErr)) {
        UploadResult err;
        err.exitCode = 2;
        err.status = QStringLiteral("error");
        err.errorMessage = packErr;
        return err;
    }

    UploadResult res = uploadFile(packedPath, chapter.seriesName, opts, onProgress, isCancelled);
    if (opts.tempDir.isEmpty()) {
        QFile::remove(packedPath);
    }
    return res;
}

} // namespace comiread
