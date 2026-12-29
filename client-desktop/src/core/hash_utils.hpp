#pragma once

#include <QByteArray>
#include <QString>

namespace comiread {

QString sha256FileHex(const QString& filePath, QString* errorOut = nullptr);
QString sha256BytesHex(const QByteArray& bytes);

} // namespace comiread
