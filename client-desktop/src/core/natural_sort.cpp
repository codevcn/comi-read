#include "core/natural_sort.hpp"

#include <QCollator>

namespace comiread {

int naturalCompare(const QString& a, const QString& b) {
    static const QCollator collator = []() {
        QCollator c;
        c.setNumericMode(true);
        c.setCaseSensitivity(Qt::CaseInsensitive);
        return c;
    }();
    return collator.compare(a, b);
}

} // namespace comiread
