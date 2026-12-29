#pragma once

#include <QList>
#include <QNetworkAccessManager>
#include <QObject>
#include <QString>
#include <functional>

#include "core/config_store.hpp"
#include "core/models.hpp"

namespace comiread {

struct UploadOptions {
    int libraryId = 0;
    int chunkSizeMb = 16;
    bool overwrite = false;
    bool waitForScan = true;
    int maxRetries = 3;
    QString resumeSessionId;
    QString tempDir;
};

using ProgressCallback = std::function<void(const QString& stage, qint64 sentBytes, qint64 totalBytes, int chunkIndex, int totalChunks)>;
using TokenRefreshCallback = std::function<void(const TokenRefreshUpdate& update)>;

class IngestClient : public QObject {
    Q_OBJECT
public:
    explicit IngestClient(QString serverUrl, ResolvedAuth auth, QObject* parent = nullptr);

    void setCredentials(const QString& serverUrl, const ResolvedAuth& auth);
    void setTokenRefreshCallback(TokenRefreshCallback cb);
    QString serverUrl() const { return m_serverUrl; }

    BrowserAuthResult exchangeOidcCode(
        const QString& tokenPath,
        const QString& code,
        const QString& codeVerifier,
        const QString& redirectUri,
        const QString& clientId,
        QString* errorOut = nullptr);

    bool refreshAccessToken(QString* errorOut = nullptr);

    WhoAmIInfo fetchWhoAmI(QString* errorOut = nullptr, int* httpStatusOut = nullptr);
    bool logout(QString* errorOut = nullptr);

    ServerCapabilities fetchCapabilities(QString* errorOut = nullptr, int* httpStatusOut = nullptr);
    QList<RemoteLibrary> fetchLibraries(QString* errorOut = nullptr, int* httpStatusOut = nullptr);

    UploadResult uploadFile(
        const QString& filePath,
        const QString& seriesName,
        const UploadOptions& opts,
        const ProgressCallback& onProgress = {},
        const std::function<bool()>& isCancelled = {});

    UploadResult uploadPreparedChapter(
        const PreparedChapter& chapter,
        const UploadOptions& opts,
        const ProgressCallback& onProgress = {},
        const std::function<bool()>& isCancelled = {});

    bool pollJobUntilDone(int jobId, QString* finalStatusOut, QString* errorOut = nullptr, int timeoutSec = 180);

private:
    struct HttpResponse {
        int status = 0;
        QByteArray body;
        QString networkError;
        bool timedOut = false;
    };

    HttpResponse sendRequest(
        const QString& method,
        const QString& apiPath,
        const QByteArray& body = {},
        const QString& contentType = QStringLiteral("application/json"),
        const QList<QPair<QByteArray, QByteArray>>& extraHeaders = {},
        int timeoutMs = 120000,
        bool allowAuthRefresh = true);

    static QString normalizeBaseUrl(const QString& url);
    static int classifyHttpExitCode(int httpStatus);

    QString m_serverUrl;
    ResolvedAuth m_auth;
    TokenRefreshCallback m_onTokenRefreshed;
    QNetworkAccessManager m_nam;
};

} // namespace comiread
