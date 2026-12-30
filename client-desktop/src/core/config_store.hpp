#pragma once

#include <QString>
#include "core/models.hpp"

namespace comiread {

struct ResolvedAuth {
    QString credential;
    QString refreshToken;
    QString clientId;
    AuthScheme scheme = AuthScheme::None;

    bool isEmpty() const { return credential.isEmpty() && refreshToken.isEmpty(); }
};

class ConfigStore {
public:
    static ClientProfile load(const QString& profileName = QStringLiteral("default"));
    static bool save(const ClientProfile& profile, QString* errorOut = nullptr);
    static void clear(const QString& profileName = QStringLiteral("default"));
    static QString resolveApiKey(const ClientProfile& profile);
    static ResolvedAuth resolveAuth(const ClientProfile& profile);
    static QString configFilePath();
    static QString credentialTargetName(const QString& profileName);
    static QString credentialStoreName();
    static bool isUsingOsCredentialStore();
    static UpdateCacheData loadUpdateCache();
    static void saveUpdateCache(const UpdateCacheData& data);
};

} // namespace comiread
