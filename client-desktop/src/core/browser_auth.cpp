#include "core/browser_auth.hpp"

#include <QCoreApplication>
#include <QCryptographicHash>
#include <QDateTime>
#include <QEventLoop>
#include <QHostAddress>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QProcess>
#include <QRandomGenerator>
#include <QSysInfo>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTimer>
#include <QUrl>
#include <QUrlQuery>

#ifdef _WIN32
#include <windows.h>
#include <shellapi.h>
#include <bcrypt.h>
#endif

#include "core/ingest_client.hpp"

namespace comiread {

namespace {

QByteArray makeHtmlResponse(int statusCode, const QString& statusText, const QString& title, const QString& body, const QString& accentColor) {
    const QString html = QStringLiteral(
        "<!doctype html><html lang='vi'><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1'>"
        "<title>%1 — Comi Read</title>"
        "<style>"
        "body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;"
        "background:#1f2020;color:#efefef;font-family:'Segoe UI',system-ui,sans-serif;}"
        ".card{background:#1d1d1d;border:1px solid rgba(239,239,239,.125);border-radius:12px;"
        "padding:32px;max-width:440px;width:90%;text-align:center;}"
        ".badge{display:inline-block;padding:6px 12px;border-radius:999px;font-weight:700;"
        "font-size:13px;background:%4;color:#121212;margin-bottom:16px;}"
        "h1{margin:0 0 12px;font-size:20px;}"
        "p{margin:0;color:#8b95a5;line-height:1.5;font-size:14px;}"
        "</style></head><body><div class='card'>"
        "<div class='badge'>Comi Read</div>"
        "<h1>%2</h1><p>%3</p>"
        "</div></body></html>")
        .arg(title, title, body, accentColor);

    const QByteArray payload = html.toUtf8();
    return QStringLiteral(
        "HTTP/1.1 %1 %2\r\n"
        "Content-Type: text/html; charset=utf-8\r\n"
        "Content-Length: %3\r\n"
        "Connection: close\r\n"
        "Cache-Control: no-store\r\n\r\n")
        .arg(statusCode)
        .arg(statusText)
        .arg(payload.size())
        .toLatin1() + payload;
}

QString normalizeServer(const QString& url) {
    QString out = url.trimmed();
    while (out.endsWith(QLatin1Char('/'))) out.chop(1);
    return out;
}

QByteArray decodeBase64Url(const QString& raw) {
    return QByteArray::fromBase64(raw.toLatin1(), QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals);
}

QByteArray stripLeadingZero(QByteArray bytes) {
    while (bytes.size() > 1 && bytes.at(0) == 0) {
        bytes.remove(0, 1);
    }
    return bytes;
}

bool httpGetJsonSync(const QString& urlStr, QJsonObject* outObj, QString* errOut, int timeoutMs = 20000) {
    QString urlErr;
    if (!isSecureServerUrl(urlStr, &urlErr)) {
        if (errOut) *errOut = urlErr;
        return false;
    }

    QNetworkAccessManager nam;
    const QUrl targetUrl(urlStr);
    QNetworkRequest req(targetUrl);
    req.setRawHeader("Accept", "application/json");
    QNetworkReply* reply = nam.get(req);

    QEventLoop loop;
    QTimer timer;
    timer.setSingleShot(true);
    bool timedOut = false;
    QObject::connect(&timer, &QTimer::timeout, &loop, [&]() {
        timedOut = true;
        reply->abort();
    });
    QObject::connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);
    timer.start(timeoutMs);
    loop.exec();
    timer.stop();

    const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const QByteArray body = reply->readAll();
    const QString netErr = reply->errorString();
    reply->deleteLater();

    if (status != 200) {
        if (errOut) {
            *errOut = timedOut
                ? QStringLiteral("Timed out fetching %1").arg(urlStr)
                : (status > 0 ? QStringLiteral("HTTP %1 fetching %2").arg(status).arg(urlStr) : netErr);
        }
        return false;
    }

    const QJsonDocument doc = QJsonDocument::fromJson(body);
    if (!doc.isObject()) {
        if (errOut) *errOut = QStringLiteral("Invalid JSON response from %1").arg(urlStr);
        return false;
    }
    if (outObj) *outObj = doc.object();
    return true;
}

bool parseDiscovery(const QJsonObject& obj, OidcDiscoveryDoc* docOut, QString* errOut) {
    OidcDiscoveryDoc doc;
    doc.issuer = normalizeServer(obj.value(QStringLiteral("issuer")).toString());
    doc.authorizationEndpoint = obj.value(QStringLiteral("authorization_endpoint")).toString().trimmed();
    doc.tokenEndpoint = obj.value(QStringLiteral("token_endpoint")).toString().trimmed();
    doc.userinfoEndpoint = obj.value(QStringLiteral("userinfo_endpoint")).toString().trimmed();
    doc.jwksUri = obj.value(QStringLiteral("jwks_uri")).toString().trimmed();
    doc.revocationEndpoint = obj.value(QStringLiteral("revocation_endpoint")).toString().trimmed();

    for (const QJsonValue& v : obj.value(QStringLiteral("code_challenge_methods_supported")).toArray()) {
        doc.codeChallengeMethods.append(v.toString());
    }
    for (const QJsonValue& v : obj.value(QStringLiteral("id_token_signing_alg_values_supported")).toArray()) {
        doc.idTokenSigningAlgs.append(v.toString());
    }

    if (doc.issuer.isEmpty() || doc.authorizationEndpoint.isEmpty() || doc.tokenEndpoint.isEmpty() || doc.jwksUri.isEmpty()) {
        if (errOut) *errOut = QStringLiteral("OIDC discovery document is missing required endpoints");
        return false;
    }
    for (const QString& ep : { doc.issuer, doc.authorizationEndpoint, doc.tokenEndpoint, doc.jwksUri }) {
        if (!isSecureServerUrl(ep, errOut)) {
            return false;
        }
    }
    if (!doc.codeChallengeMethods.contains(QStringLiteral("S256"))) {
        if (errOut) *errOut = QStringLiteral("Server OIDC discovery does not advertise PKCE S256 support");
        return false;
    }
    if (!doc.idTokenSigningAlgs.contains(QStringLiteral("RS256"))) {
        if (errOut) *errOut = QStringLiteral("Server OIDC discovery does not advertise RS256 ID token signing");
        return false;
    }
    if (docOut) *docOut = doc;
    return true;
}

bool verifyRsaSha256Signature(
    const QByteArray& signingInput,
    const QByteArray& signatureBytes,
    const QByteArray& modulusRaw,
    const QByteArray& exponentRaw,
    QString* errOut) {
#ifdef _WIN32
    const QByteArray mod = stripLeadingZero(modulusRaw);
    const QByteArray exp = stripLeadingZero(exponentRaw);
    if (mod.size() < 128 || exp.isEmpty()) {
        if (errOut) *errOut = QStringLiteral("Invalid RSA public key parameters in JWKS");
        return false;
    }

    BCRYPT_RSAKEY_BLOB header{};
    header.Magic = BCRYPT_RSAPUBLIC_MAGIC;
    header.BitLength = static_cast<ULONG>(mod.size() * 8);
    header.cbPublicExp = static_cast<ULONG>(exp.size());
    header.cbModulus = static_cast<ULONG>(mod.size());
    header.cbPrime1 = 0;
    header.cbPrime2 = 0;

    QByteArray keyBlob;
    keyBlob.reserve(static_cast<int>(sizeof(header)) + exp.size() + mod.size());
    keyBlob.append(reinterpret_cast<const char*>(&header), static_cast<int>(sizeof(header)));
    keyBlob.append(exp);
    keyBlob.append(mod);

    BCRYPT_ALG_HANDLE hAlg = nullptr;
    BCRYPT_KEY_HANDLE hKey = nullptr;

    LONG st = BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_RSA_ALGORITHM, nullptr, 0);
    if (st != 0) {
        if (errOut) *errOut = QStringLiteral("BCryptOpenAlgorithmProvider failed (0x%1)").arg(static_cast<quint32>(st), 0, 16);
        return false;
    }

    st = BCryptImportKeyPair(
        hAlg,
        nullptr,
        BCRYPT_RSAPUBLIC_BLOB,
        &hKey,
        reinterpret_cast<PUCHAR>(keyBlob.data()),
        static_cast<ULONG>(keyBlob.size()),
        0);
    if (st != 0) {
        BCryptCloseAlgorithmProvider(hAlg, 0);
        if (errOut) *errOut = QStringLiteral("BCryptImportKeyPair failed (0x%1)").arg(static_cast<quint32>(st), 0, 16);
        return false;
    }

    QByteArray digest = QCryptographicHash::hash(signingInput, QCryptographicHash::Sha256);
    QByteArray sigCopy = signatureBytes;
    BCRYPT_PKCS1_PADDING_INFO pad{};
    pad.pszAlgId = BCRYPT_SHA256_ALGORITHM;

    st = BCryptVerifySignature(
        hKey,
        &pad,
        reinterpret_cast<PUCHAR>(digest.data()),
        static_cast<ULONG>(digest.size()),
        reinterpret_cast<PUCHAR>(sigCopy.data()),
        static_cast<ULONG>(sigCopy.size()),
        BCRYPT_PAD_PKCS1);

    BCryptDestroyKey(hKey);
    BCryptCloseAlgorithmProvider(hAlg, 0);

    if (st != 0) {
        if (errOut) *errOut = QStringLiteral("ID token RS256 signature verification failed (0x%1)").arg(static_cast<quint32>(st), 0, 16);
        return false;
    }
    return true;
#else
    Q_UNUSED(signingInput);
    Q_UNUSED(signatureBytes);
    Q_UNUSED(modulusRaw);
    Q_UNUSED(exponentRaw);
    if (errOut) *errOut = QStringLiteral("RS256 ID token verification requires Windows CNG on this build");
    return false;
#endif
}

} // namespace

QString generateRandomBase64Url(int numBytes) {
    QByteArray raw(numBytes, Qt::Uninitialized);
#ifdef _WIN32
    if (BCryptGenRandom(nullptr, reinterpret_cast<PUCHAR>(raw.data()), static_cast<ULONG>(numBytes), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) {
        auto* rng = QRandomGenerator::system();
        for (int i = 0; i < numBytes; ++i) {
            raw[i] = static_cast<char>(rng->generate() & 0xFF);
        }
    }
#else
    auto* rng = QRandomGenerator::system();
    for (int i = 0; i < numBytes; ++i) {
        raw[i] = static_cast<char>(rng->generate() & 0xFF);
    }
#endif
    return QString::fromLatin1(raw.toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals));
}

QString computePkceChallenge(const QString& verifier) {
    const QByteArray digest = QCryptographicHash::hash(verifier.toUtf8(), QCryptographicHash::Sha256);
    return QString::fromLatin1(digest.toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals));
}

bool constantTimeEqualStrings(const QString& a, const QString& b) {
    const QByteArray ba = a.toUtf8();
    const QByteArray bb = b.toUtf8();
    if (ba.size() != bb.size()) return false;
    unsigned char diff = 0;
    for (int i = 0; i < ba.size(); ++i) {
        diff |= static_cast<unsigned char>(ba[i] ^ bb[i]);
    }
    return diff == 0;
}

bool openUrlInDefaultBrowser(const QString& url) {
#ifdef _WIN32
    const HINSTANCE res = ShellExecuteW(
        nullptr,
        L"open",
        reinterpret_cast<const wchar_t*>(url.utf16()),
        nullptr,
        nullptr,
        SW_SHOWNORMAL);
    return reinterpret_cast<intptr_t>(res) > 32;
#elif defined(__APPLE__)
    return QProcess::startDetached(QStringLiteral("open"), { url });
#else
    return QProcess::startDetached(QStringLiteral("xdg-open"), { url });
#endif
}

bool verifyRs256IdToken(
    const QString& idToken,
    const QJsonObject& jwks,
    const QString& expectedIssuer,
    const QString& expectedClientId,
    const QString& expectedNonce,
    qint64 nowEpochSec,
    QJsonObject* claimsOut,
    QString* errorOut) {
    const QStringList parts = idToken.trimmed().split(QLatin1Char('.'));
    if (parts.size() != 3) {
        if (errorOut) *errorOut = QStringLiteral("ID token must have 3 JWT segments");
        return false;
    }

    const QJsonDocument headerDoc = QJsonDocument::fromJson(decodeBase64Url(parts[0]));
    const QJsonDocument payloadDoc = QJsonDocument::fromJson(decodeBase64Url(parts[1]));
    if (!headerDoc.isObject() || !payloadDoc.isObject()) {
        if (errorOut) *errorOut = QStringLiteral("ID token header/payload is not valid JSON");
        return false;
    }

    const QJsonObject header = headerDoc.object();
    if (header.value(QStringLiteral("alg")).toString() != QLatin1String("RS256")) {
        if (errorOut) *errorOut = QStringLiteral("Unsupported ID token alg (expected RS256)");
        return false;
    }
    const QString kid = header.value(QStringLiteral("kid")).toString();

    const QJsonArray keys = jwks.value(QStringLiteral("keys")).toArray();
    QJsonObject matchedJwk;
    for (const QJsonValue& kv : keys) {
        const QJsonObject k = kv.toObject();
        if (k.value(QStringLiteral("kty")).toString() != QLatin1String("RSA")) continue;
        const QString use = k.value(QStringLiteral("use")).toString();
        if (!use.isEmpty() && use != QLatin1String("sig")) continue;
        if (!kid.isEmpty() && k.value(QStringLiteral("kid")).toString() != kid) continue;
        matchedJwk = k;
        break;
    }
    if (matchedJwk.isEmpty()) {
        if (errorOut) *errorOut = QStringLiteral("No matching RSA signing key found in JWKS (kid=%1)").arg(kid);
        return false;
    }

    const QByteArray mod = decodeBase64Url(matchedJwk.value(QStringLiteral("n")).toString());
    const QByteArray exp = decodeBase64Url(matchedJwk.value(QStringLiteral("e")).toString());
    const QByteArray sig = decodeBase64Url(parts[2]);
    const QByteArray signingInput = (parts[0] + QLatin1Char('.') + parts[1]).toLatin1();
    if (!verifyRsaSha256Signature(signingInput, sig, mod, exp, errorOut)) {
        return false;
    }

    const QJsonObject claims = payloadDoc.object();
    const QString iss = normalizeServer(claims.value(QStringLiteral("iss")).toString());
    if (iss != normalizeServer(expectedIssuer)) {
        if (errorOut) *errorOut = QStringLiteral("ID token issuer mismatch (%1 != %2)").arg(iss, expectedIssuer);
        return false;
    }

    bool audOk = false;
    const QJsonValue audVal = claims.value(QStringLiteral("aud"));
    if (audVal.isString()) {
        audOk = (audVal.toString() == expectedClientId);
    } else if (audVal.isArray()) {
        for (const QJsonValue& av : audVal.toArray()) {
            if (av.toString() == expectedClientId) {
                audOk = true;
                break;
            }
        }
    }
    if (!audOk) {
        if (errorOut) *errorOut = QStringLiteral("ID token audience mismatch (expected %1)").arg(expectedClientId);
        return false;
    }

    if (!expectedNonce.isEmpty()) {
        const QString gotNonce = claims.value(QStringLiteral("nonce")).toString();
        if (!constantTimeEqualStrings(gotNonce, expectedNonce)) {
            if (errorOut) *errorOut = QStringLiteral("ID token nonce mismatch");
            return false;
        }
    }

    if (claims.value(QStringLiteral("sub")).toString().isEmpty()) {
        if (errorOut) *errorOut = QStringLiteral("ID token missing sub claim");
        return false;
    }

    const qint64 expClaim = static_cast<qint64>(claims.value(QStringLiteral("exp")).toDouble(0));
    const qint64 iatClaim = static_cast<qint64>(claims.value(QStringLiteral("iat")).toDouble(0));
    constexpr qint64 kClockSkewSec = 60;
    if (expClaim <= 0 || expClaim <= nowEpochSec - kClockSkewSec) {
        if (errorOut) *errorOut = QStringLiteral("ID token is expired");
        return false;
    }
    if (iatClaim <= 0 || iatClaim > nowEpochSec + kClockSkewSec) {
        if (errorOut) *errorOut = QStringLiteral("ID token issued-at (iat) is invalid");
        return false;
    }

    if (claimsOut) *claimsOut = claims;
    return true;
}

BrowserAuthResult performBrowserLoopbackAuth(
    const BrowserAuthOptions& opts,
    const std::function<void(const QString& authUrl)>& onAuthUrlReady,
    const std::atomic_bool* cancelFlag) {
    BrowserAuthResult result;
    const QString serverUrl = normalizeServer(opts.serverUrl);
    QString urlErr;
    if (!isSecureServerUrl(serverUrl, &urlErr)) {
        result.exitCode = 2;
        result.errorMessage = urlErr;
        return result;
    }

    // 1. Fetch and validate OIDC discovery document
    QJsonObject discoJson;
    QString discoErr;
    if (!httpGetJsonSync(serverUrl + QStringLiteral("/.well-known/openid-configuration"), &discoJson, &discoErr)) {
        result.exitCode = 1;
        result.errorMessage = QStringLiteral("OIDC discovery failed: %1").arg(discoErr);
        return result;
    }
    OidcDiscoveryDoc disco;
    if (!parseDiscovery(discoJson, &disco, &discoErr)) {
        result.exitCode = 1;
        result.errorMessage = discoErr;
        return result;
    }

    // Verify issuer matches the configured server origin
    const QUrl serverParsed(serverUrl);
    const QUrl issuerParsed(disco.issuer);
    if (serverParsed.scheme().toLower() != issuerParsed.scheme().toLower()
        || serverParsed.host().toLower() != issuerParsed.host().toLower()
        || serverParsed.port() != issuerParsed.port()) {
        result.exitCode = 3;
        result.errorMessage = QStringLiteral("OIDC issuer origin (%1) does not match server URL (%2)").arg(disco.issuer, serverUrl);
        return result;
    }

    // 2. Bind ephemeral loopback HTTP listener strictly on 127.0.0.1:0 (RFC 8252 §7.3)
    QTcpServer server;
    if (!server.listen(QHostAddress::LocalHost, 0)) {
        result.exitCode = 1;
        result.errorMessage = QStringLiteral("Failed to start local loopback listener: %1").arg(server.errorString());
        return result;
    }

    const quint16 port = server.serverPort();
    const QString redirectUri = QStringLiteral("http://127.0.0.1:%1/callback").arg(port);
    const QString state = generateRandomBase64Url(32);
    const QString nonce = generateRandomBase64Url(32);
    const QString verifier = generateRandomBase64Url(32);
    const QString challenge = computePkceChallenge(verifier);
    const QString device = opts.deviceName.trimmed().isEmpty() ? QSysInfo::machineHostName() : opts.deviceName.trimmed();

    QUrl authUrl(disco.authorizationEndpoint);
    QUrlQuery query;
    query.addQueryItem(QStringLiteral("response_type"), QStringLiteral("code"));
    query.addQueryItem(QStringLiteral("client_id"), opts.clientName);
    query.addQueryItem(QStringLiteral("redirect_uri"), redirectUri);
    query.addQueryItem(QStringLiteral("scope"), opts.scope);
    query.addQueryItem(QStringLiteral("state"), state);
    query.addQueryItem(QStringLiteral("nonce"), nonce);
    query.addQueryItem(QStringLiteral("code_challenge"), challenge);
    query.addQueryItem(QStringLiteral("code_challenge_method"), QStringLiteral("S256"));
    query.addQueryItem(QStringLiteral("device"), device);
    authUrl.setQuery(query);

    const QString authUrlStr = authUrl.toString(QUrl::FullyEncoded);
    if (onAuthUrlReady) {
        onAuthUrlReady(authUrlStr);
    }
    if (opts.openBrowser) {
        openUrlInDefaultBrowser(authUrlStr);
    }

    QString receivedCode;
    QString receivedError;
    bool callbackDone = false;

    QEventLoop loop;
    QObject::connect(&server, &QTcpServer::newConnection, &loop, [&]() {
        while (server.hasPendingConnections()) {
            QTcpSocket* sock = server.nextPendingConnection();
            QObject::connect(sock, &QTcpSocket::readyRead, &loop, [&, sock]() {
                if (sock->property("handled").toBool()) return;
                const QByteArray raw = sock->readAll();
                const int lineEnd = raw.indexOf("\r\n");
                if (lineEnd <= 0) return;

                sock->setProperty("handled", true);
                const QList<QByteArray> reqParts = raw.left(lineEnd).split(' ');
                if (reqParts.size() < 2) {
                    sock->write(makeHtmlResponse(400, QStringLiteral("Bad Request"),
                        QStringLiteral("Yêu cầu không hợp lệ"),
                        QStringLiteral("Không thể đọc tham số callback."),
                        QStringLiteral("#bd362f")));
                    sock->disconnectFromHost();
                    return;
                }

                const QUrl cbUrl(QStringLiteral("http://127.0.0.1") + QString::fromUtf8(reqParts[1]));
                if (cbUrl.path() != QLatin1String("/callback")) {
                    sock->write(QByteArray("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"));
                    sock->disconnectFromHost();
                    return;
                }

                const QUrlQuery cbQuery(cbUrl);
                const QString cbState = cbQuery.queryItemValue(QStringLiteral("state"));
                const QString cbError = cbQuery.queryItemValue(QStringLiteral("error"));
                const QString cbCode = cbQuery.queryItemValue(QStringLiteral("code"));

                if (!constantTimeEqualStrings(cbState, state)) {
                    sock->write(makeHtmlResponse(400, QStringLiteral("Bad Request"),
                        QStringLiteral("Lỗi bảo mật (state mismatch)"),
                        QStringLiteral("Phiên đăng nhập không khớp. Vui lòng thử lại từ ứng dụng."),
                        QStringLiteral("#bd362f")));
                    sock->disconnectFromHost();
                    return;
                }

                if (!cbError.isEmpty() || cbCode.isEmpty()) {
                    receivedError = cbError.isEmpty() ? QStringLiteral("Authorization cancelled") : cbError;
                    sock->write(makeHtmlResponse(200, QStringLiteral("OK"),
                        QStringLiteral("Đã hủy đăng nhập"),
                        QStringLiteral("Bạn đã từ chối cấp quyền. Có thể đóng tab này."),
                        QStringLiteral("#dd9f50")));
                    sock->disconnectFromHost();
                    callbackDone = true;
                    loop.quit();
                    return;
                }

                receivedCode = cbCode;
                sock->write(makeHtmlResponse(200, QStringLiteral("OK"),
                    QStringLiteral("Đăng nhập thành công!"),
                    QStringLiteral("Bạn có thể đóng tab trình duyệt này và quay lại %1.").arg(opts.clientName.toHtmlEscaped()),
                    QStringLiteral("#4ac694")));
                sock->flush();
                sock->disconnectFromHost();
                callbackDone = true;
                loop.quit();
            });
            QObject::connect(sock, &QTcpSocket::disconnected, sock, &QObject::deleteLater);
        }
    });

    QTimer timeoutTimer;
    timeoutTimer.setSingleShot(true);
    QObject::connect(&timeoutTimer, &QTimer::timeout, &loop, &QEventLoop::quit);
    timeoutTimer.start(qMax(15, opts.timeoutSec) * 1000);

    QTimer cancelTimer;
    cancelTimer.setInterval(250);
    QObject::connect(&cancelTimer, &QTimer::timeout, &loop, [&]() {
        if (cancelFlag && cancelFlag->load()) {
            loop.quit();
        }
    });
    if (cancelFlag) {
        cancelTimer.start();
    }

    loop.exec();
    timeoutTimer.stop();
    cancelTimer.stop();
    server.close();

    if (cancelFlag && cancelFlag->load()) {
        result.cancelled = true;
        result.exitCode = 1;
        result.errorMessage = QStringLiteral("Login cancelled");
        return result;
    }

    if (!callbackDone) {
        result.exitCode = 1;
        result.errorMessage = QStringLiteral("Timed out waiting for browser authorization");
        return result;
    }

    if (!receivedError.isEmpty()) {
        result.cancelled = true;
        result.exitCode = 3;
        result.errorMessage = QStringLiteral("Authorization denied: %1").arg(receivedError);
        return result;
    }

    // 3. Exchange authorization code + PKCE S256 verifier at OIDC token endpoint
    IngestClient tokenClient(serverUrl, ResolvedAuth{});
    QString exErr;
    const QUrl tokenUrl(disco.tokenEndpoint);
    result = tokenClient.exchangeOidcCode(
        tokenUrl.path(QUrl::FullyEncoded),
        receivedCode,
        verifier,
        redirectUri,
        opts.clientName,
        &exErr);
    if (!result.ok) {
        result.errorMessage = exErr.isEmpty() ? result.errorMessage : exErr;
        return result;
    }

    // 4. Fetch JWKS and cryptographically verify RS256 ID token + claims
    if (result.idToken.isEmpty()) {
        result = BrowserAuthResult{};
        result.exitCode = 3;
        result.errorMessage = QStringLiteral("Server token response omitted required OIDC id_token");
        return result;
    }
    QJsonObject jwksJson;
    QString jwksErr;
    if (!httpGetJsonSync(disco.jwksUri, &jwksJson, &jwksErr)) {
        result = BrowserAuthResult{};
        result.exitCode = 3;
        result.errorMessage = QStringLiteral("Failed fetching JWKS: %1").arg(jwksErr);
        return result;
    }
    QJsonObject idClaims;
    QString verifyErr;
    const qint64 nowSec = QDateTime::currentSecsSinceEpoch();
    if (!verifyRs256IdToken(result.idToken, jwksJson, disco.issuer, opts.clientName, nonce, nowSec, &idClaims, &verifyErr)) {
        result = BrowserAuthResult{};
        result.exitCode = 3;
        result.errorMessage = QStringLiteral("ID token validation failed: %1").arg(verifyErr);
        return result;
    }

    result.sub = idClaims.value(QStringLiteral("sub")).toString();
    result.email = idClaims.value(QStringLiteral("email")).toString();
    if (result.username.isEmpty()) {
        result.username = idClaims.value(QStringLiteral("preferred_username")).toString();
    }
    result.clientId = opts.clientName;
    return result;
}

} // namespace comiread
