#include "core/config_store.hpp"

#include <QJsonDocument>
#include <QJsonObject>
#include <QProcessEnvironment>
#include <QSettings>

#ifdef _WIN32
#include <windows.h>
#include <wincred.h>
#endif

namespace comiread {

namespace {

QSettings makeSettings() {
    return QSettings(QSettings::IniFormat, QSettings::UserScope, QStringLiteral("ComiRead"), QStringLiteral("ComiReadClient"));
}

QString normalizeProfileName(const QString& name) {
    const QString trimmed = name.trimmed();
    return trimmed.isEmpty() ? QStringLiteral("default") : trimmed;
}

#ifdef _WIN32
constexpr DWORD kMinModernCredBlobBytes = 5 * 512; // MinGW-w64 wincred.h defines legacy 512 instead of WinSDK 2560

bool writeOsSecret(const QString& target, const QString& username, const QByteArray& utf8Blob, QString* errorOut = nullptr) {
    if (utf8Blob.isEmpty()) {
        CredDeleteW(reinterpret_cast<const wchar_t*>(target.utf16()), CRED_TYPE_GENERIC, 0);
        return true;
    }
    const DWORD maxBlobBytes = qMax<DWORD>(static_cast<DWORD>(CRED_MAX_CREDENTIAL_BLOB_SIZE), kMinModernCredBlobBytes);
    if (static_cast<DWORD>(utf8Blob.size()) > maxBlobBytes) {
        if (errorOut) {
            *errorOut = QStringLiteral("Credential blob exceeds Windows Credential Manager limit (%1 > %2 bytes)")
                .arg(utf8Blob.size())
                .arg(maxBlobBytes);
        }
        return false;
    }
    QString mutableTarget = target;
    QString mutableUser = username.isEmpty() ? QStringLiteral("comiread") : username;

    CREDENTIALW cred{};
    cred.Type = CRED_TYPE_GENERIC;
    cred.TargetName = reinterpret_cast<LPWSTR>(const_cast<ushort*>(mutableTarget.utf16()));
    cred.CredentialBlobSize = static_cast<DWORD>(utf8Blob.size());
    cred.CredentialBlob = reinterpret_cast<LPBYTE>(const_cast<char*>(utf8Blob.data()));
    cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
    cred.UserName = reinterpret_cast<LPWSTR>(const_cast<ushort*>(mutableUser.utf16()));
    if (!CredWriteW(&cred, 0)) {
        if (errorOut) {
            *errorOut = QStringLiteral("CredWriteW failed (Win32 error %1)").arg(GetLastError());
        }
        return false;
    }
    return true;
}

QByteArray readOsSecret(const QString& target) {
    PCREDENTIALW cred = nullptr;
    if (!CredReadW(reinterpret_cast<const wchar_t*>(target.utf16()), CRED_TYPE_GENERIC, 0, &cred) || !cred) {
        return {};
    }
    QByteArray out(reinterpret_cast<const char*>(cred->CredentialBlob), static_cast<int>(cred->CredentialBlobSize));
    CredFree(cred);
    return out;
}

void deleteOsSecret(const QString& target) {
    CredDeleteW(reinterpret_cast<const wchar_t*>(target.utf16()), CRED_TYPE_GENERIC, 0);
}
#endif

} // namespace

QString ConfigStore::credentialTargetName(const QString& profileName) {
    return QStringLiteral("ComiRead/Client/%1").arg(normalizeProfileName(profileName));
}

QString ConfigStore::credentialStoreName() {
#ifdef _WIN32
    return QStringLiteral("Windows Credential Manager");
#else
    return QStringLiteral("QSettings (non-Windows fallback)");
#endif
}

bool ConfigStore::isUsingOsCredentialStore() {
#ifdef _WIN32
    return true;
#else
    return false;
#endif
}

ClientProfile ConfigStore::load(const QString& profileName) {
    const QString norm = normalizeProfileName(profileName);
    QSettings s = makeSettings();
    s.beginGroup(QStringLiteral("profile_%1").arg(norm));

    ClientProfile p;
    p.name = norm;
    p.serverUrl = s.value(QStringLiteral("serverUrl")).toString().trimmed();
    p.authMode = s.value(QStringLiteral("authMode"), QStringLiteral("oidc")).toString().trimmed();
    p.clientId = s.value(QStringLiteral("clientId"), QStringLiteral("comiread-cli")).toString().trimmed();
    p.username = s.value(QStringLiteral("username")).toString().trimmed();
    p.email = s.value(QStringLiteral("email")).toString().trimmed();
    p.expiresAtUtc = s.value(QStringLiteral("expiresAtUtc")).toString().trimmed();
    p.accessTokenExpiresAt = s.value(QStringLiteral("accessTokenExpiresAt"), 0).toLongLong();
    p.defaultLibraryId = s.value(QStringLiteral("defaultLibraryId"), 0).toInt();
    p.chunkSizeMb = qBound(1, s.value(QStringLiteral("chunkSizeMb"), 16).toInt(), 25);
    p.watchFolder = s.value(QStringLiteral("watchFolder")).toString().trimmed();
    p.watchEnabled = s.value(QStringLiteral("watchEnabled"), false).toBool();

    const QString legacyPlainKey = s.value(QStringLiteral("apiKey")).toString().trimmed();
    s.endGroup();

#ifdef _WIN32
    const QByteArray blob = readOsSecret(credentialTargetName(norm));
    if (!blob.isEmpty()) {
        const QJsonObject obj = QJsonDocument::fromJson(blob).object();
        p.accessToken = obj.value(QStringLiteral("accessToken")).toString().trimmed();
        p.refreshToken = obj.value(QStringLiteral("refreshToken")).toString().trimmed();
        p.apiKey = obj.value(QStringLiteral("apiKey")).toString().trimmed();
        const QString secretMode = obj.value(QStringLiteral("authMode")).toString().trimmed();
        if (!secretMode.isEmpty()) p.authMode = secretMode;
        const QString secretClient = obj.value(QStringLiteral("clientId")).toString().trimmed();
        if (!secretClient.isEmpty()) p.clientId = secretClient;
    }
#else
    p.apiKey = legacyPlainKey;
#endif

    // Auto-migrate any legacy plaintext secret from INI into OS credential store and wipe it from INI
    if (!legacyPlainKey.isEmpty() && isUsingOsCredentialStore()) {
        if (p.apiKey.isEmpty() && p.accessToken.isEmpty()) {
            p.apiKey = legacyPlainKey;
        }
        save(p);
    }

    return p;
}

bool ConfigStore::save(const ClientProfile& profile, QString* errorOut) {
    const QString norm = normalizeProfileName(profile.name);
    QSettings s = makeSettings();
    s.beginGroup(QStringLiteral("profile_%1").arg(norm));
    s.setValue(QStringLiteral("serverUrl"), profile.serverUrl.trimmed());
    s.setValue(QStringLiteral("authMode"), profile.authMode.isEmpty() ? QStringLiteral("oidc") : profile.authMode.trimmed());
    s.setValue(QStringLiteral("clientId"), profile.clientId.isEmpty() ? QStringLiteral("comiread-cli") : profile.clientId.trimmed());
    s.setValue(QStringLiteral("username"), profile.username.trimmed());
    s.setValue(QStringLiteral("email"), profile.email.trimmed());
    s.setValue(QStringLiteral("expiresAtUtc"), profile.expiresAtUtc.trimmed());
    s.setValue(QStringLiteral("accessTokenExpiresAt"), profile.accessTokenExpiresAt);
    s.setValue(QStringLiteral("defaultLibraryId"), profile.defaultLibraryId);
    s.setValue(QStringLiteral("chunkSizeMb"), qBound(1, profile.chunkSizeMb, 25));
    s.setValue(QStringLiteral("watchFolder"), profile.watchFolder.trimmed());
    s.setValue(QStringLiteral("watchEnabled"), profile.watchEnabled);
    // Ensure zero secrets remain in plaintext INI
    s.remove(QStringLiteral("apiKey"));
    s.remove(QStringLiteral("accessToken"));
    s.remove(QStringLiteral("refreshToken"));
    s.endGroup();
    s.sync();

#ifdef _WIN32
    const QString target = credentialTargetName(norm);
    const bool hasSecret = !profile.accessToken.trimmed().isEmpty()
        || !profile.refreshToken.trimmed().isEmpty()
        || !profile.apiKey.trimmed().isEmpty();
    if (!hasSecret) {
        deleteOsSecret(target);
        return true;
    }
    QJsonObject secret{
        {QStringLiteral("authMode"), profile.authMode.isEmpty() ? QStringLiteral("oidc") : profile.authMode.trimmed()},
        {QStringLiteral("clientId"), profile.clientId.isEmpty() ? QStringLiteral("comiread-cli") : profile.clientId.trimmed()},
        {QStringLiteral("accessToken"), profile.accessToken.trimmed()},
        {QStringLiteral("refreshToken"), profile.refreshToken.trimmed()},
        {QStringLiteral("apiKey"), profile.apiKey.trimmed()},
    };
    return writeOsSecret(target, profile.username.trimmed(), QJsonDocument(secret).toJson(QJsonDocument::Compact), errorOut);
#else
    Q_UNUSED(errorOut);
    return true;
#endif
}

void ConfigStore::clear(const QString& profileName) {
    const QString norm = normalizeProfileName(profileName);
    QSettings s = makeSettings();
    s.remove(QStringLiteral("profile_%1").arg(norm));
    s.sync();
#ifdef _WIN32
    deleteOsSecret(credentialTargetName(norm));
#endif
}

QString ConfigStore::resolveApiKey(const ClientProfile& profile) {
    return resolveAuth(profile).credential;
}

ResolvedAuth ConfigStore::resolveAuth(const ClientProfile& profile) {
    const QString envKey = QProcessEnvironment::systemEnvironment().value(QStringLiteral("COMI_INGEST_KEY")).trimmed();
    if (!envKey.isEmpty()) {
        return { envKey, QString(), profile.clientId, AuthScheme::IngestKey };
    }
    if (!profile.accessToken.trimmed().isEmpty() || !profile.refreshToken.trimmed().isEmpty()) {
        return { profile.accessToken.trimmed(), profile.refreshToken.trimmed(), profile.clientId, AuthScheme::BearerJwt };
    }
    if (!profile.apiKey.trimmed().isEmpty()) {
        const AuthScheme scheme = profile.authMode.compare(QStringLiteral("key"), Qt::CaseInsensitive) == 0
            ? AuthScheme::IngestKey
            : AuthScheme::ApiKey;
        return { profile.apiKey.trimmed(), QString(), profile.clientId, scheme };
    }
    return { QString(), QString(), profile.clientId, AuthScheme::None };
}

QString ConfigStore::configFilePath() {
    return makeSettings().fileName();
}

UpdateCacheData ConfigStore::loadUpdateCache() {
    QSettings s = makeSettings();
    s.beginGroup(QStringLiteral("updates"));
    UpdateCacheData d;
    d.lastCheckedAt = s.value(QStringLiteral("lastCheckedAt"), 0).toLongLong();
    d.etag = s.value(QStringLiteral("etag")).toString().trimmed();
    d.cachedJson = s.value(QStringLiteral("cachedJson")).toString();
    d.includePrerelease = s.value(QStringLiteral("includePrerelease"), false).toBool();
    s.endGroup();
    return d;
}

void ConfigStore::saveUpdateCache(const UpdateCacheData& data) {
    QSettings s = makeSettings();
    s.beginGroup(QStringLiteral("updates"));
    s.setValue(QStringLiteral("lastCheckedAt"), data.lastCheckedAt);
    s.setValue(QStringLiteral("etag"), data.etag.trimmed());
    s.setValue(QStringLiteral("cachedJson"), data.cachedJson);
    s.setValue(QStringLiteral("includePrerelease"), data.includePrerelease);
    s.endGroup();
    s.sync();
}

} // namespace comiread
