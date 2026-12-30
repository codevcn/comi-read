#pragma once

#include <QList>
#include <QString>
#include "core/models.hpp"

namespace comiread {

struct InspectOptions {
    InputMode mode = InputMode::Auto;
    QString seriesOverride;
    QString chapterOverride;
    QString variantOverride;
    QString chapterDirFilter;
};

QList<PreparedChapter> inspectInputPath(
    const QString& inputPath,
    const InspectOptions& opts = {},
    QString* errorOut = nullptr);

} // namespace comiread
