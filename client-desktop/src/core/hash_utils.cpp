#include "core/hash_utils.hpp"

#include <QCryptographicHash>
#include <QFile>

namespace comiread {

QString sha256FileHex(const QString& filePath, QString* errorOut) {
    QFile file(filePath);
    if (!file.open(QIODevice::ReadOnly)) {
        if (errorOut) {
            *errorOut = QStringLiteral("Cannot open file for hashing: %1 (%2)").arg(filePath, file.errorString());
        }
        return {};
    }
    QCryptographicHash hasher(QCryptographicHash::Sha256);
    if (!hasher.addData(&file)) {
        if (errorOut) {
            *errorOut = QStringLiteral("Failed reading file for SHA-256: %1").arg(filePath);
        }
        return {};
    }
    return QString::fromLatin1(hasher.result().toHex());
}

QString sha256BytesHex(const QByteArray& bytes) {
    return QString::fromLatin1(QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex());
}

} // namespace comiread
