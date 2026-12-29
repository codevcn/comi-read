#pragma once

#include <QByteArray>
#include "core/models.hpp"

namespace comiread {

QByteArray buildComicInfoXml(const ComicMetadata& meta, int pageCount, int frontCoverIndex = -1);

} // namespace comiread
