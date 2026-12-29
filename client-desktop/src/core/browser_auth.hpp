#pragma once

#include <QJsonObject>
#include <QString>
#include <QStringList>
#include <atomic>
#include <functional>

#include "core/models.hpp"

namespace comiread {

struct OidcDiscoveryDoc {
    QString issuer;
    QString authorizationEndpoint;
    QString tokenEndpoint;
    QString userinfoEndpoint;
    QString jwksUri;
    QString revocationEndpoint;
    QStringList codeChallengeMethods;
    QStringList idTokenSigningAlgs;
};

struct BrowserAuthOptions {
    QString serverUrl;
    QString clientName = QStringLiteral("comiread-cli"); // also used as OIDC client_id
    QString scope = QStringLiteral("openid profile email offline_access ingest");
    QString deviceName;
    bool openBrowser = true;
    int timeoutSec = 180;
};

QString generateRandomBase64Url(int numBytes = 32);
QString computePkceChallenge(const QString& verifier);
bool constantTimeEqualStrings(const QString& a, const QString& b);
bool openUrlInDefaultBrowser(const QString& url);

/**
 * Cryptographically verifies an OIDC RS256 ID token against a JWKS JSON object
 * using Win32 CNG (BCrypt) without OpenSSL. Also validates iss, aud, nonce, exp, iat, and sub.
 */
bool verifyRs256IdToken(
    const QString& idToken,
    const QJsonObject& jwks,
    const QString& expectedIssuer,
    const QString& expectedClientId,
    const QString& expectedNonce,
    qint64 nowEpochSec,
    QJsonObject* claimsOut = nullptr,
    QString* errorOut = nullptr);

BrowserAuthResult performBrowserLoopbackAuth(
    const BrowserAuthOptions& opts,
    const std::function<void(const QString& authUrl)>& onAuthUrlReady = {},
    const std::atomic_bool* cancelFlag = nullptr);

} // namespace comiread
