#pragma once

#include <QString>
#include <QStringList>
#include "core/models.hpp"

namespace comiread {

bool packPreparedChapterToCbz(const PreparedChapter& chapter, const QString& destCbzPath, QString* errorOut = nullptr);
QStringList listZipEntries(const QString& zipPath, QString* errorOut = nullptr);

} // namespace comiread
