#include "core/comic_info_builder.hpp"

#include <QXmlStreamWriter>

namespace comiread {

QByteArray buildComicInfoXml(const ComicMetadata& meta, int pageCount, int frontCoverIndex) {
    QByteArray out;
    QXmlStreamWriter w(&out);
    w.setAutoFormatting(true);
    w.writeStartDocument(QStringLiteral("1.0"));
    w.writeStartElement(QStringLiteral("ComicInfo"));
    w.writeAttribute(QStringLiteral("xmlns:xsi"), QStringLiteral("http://www.w3.org/2001/XMLSchema-instance"));
    w.writeAttribute(QStringLiteral("xmlns:xsd"), QStringLiteral("http://www.w3.org/2001/XMLSchema"));

    auto writeText = [&w](const QString& tag, const QString& val) {
        const QString trimmed = val.trimmed();
        if (!trimmed.isEmpty()) {
            w.writeTextElement(tag, trimmed);
        }
    };

    writeText(QStringLiteral("Title"), meta.title);
    writeText(QStringLiteral("Series"), meta.series);
    writeText(QStringLiteral("LocalizedSeries"), meta.originalTitle);
    writeText(QStringLiteral("Number"), meta.chapterNumber);
    writeText(QStringLiteral("Summary"), meta.summary);
    if (!meta.writers.isEmpty()) {
        writeText(QStringLiteral("Writer"), meta.writers.join(QStringLiteral(", ")));
    }
    if (!meta.artists.isEmpty()) {
        writeText(QStringLiteral("Penciller"), meta.artists.join(QStringLiteral(", ")));
    }
    if (!meta.tags.isEmpty()) {
        writeText(QStringLiteral("Genre"), meta.tags.join(QStringLiteral(", ")));
        writeText(QStringLiteral("Tags"), meta.tags.join(QStringLiteral(", ")));
    }
    writeText(QStringLiteral("LanguageISO"), meta.languageIso);
    writeText(QStringLiteral("Web"), meta.seriesUrl);
    if (meta.readingDirection.compare(QStringLiteral("rtl"), Qt::CaseInsensitive) == 0) {
        w.writeTextElement(QStringLiteral("Manga"), QStringLiteral("YesAndRightToLeft"));
    }
    if (pageCount > 0) {
        w.writeTextElement(QStringLiteral("PageCount"), QString::number(pageCount));
    }
    if (frontCoverIndex >= 0 && frontCoverIndex < pageCount) {
        w.writeStartElement(QStringLiteral("Pages"));
        w.writeStartElement(QStringLiteral("Page"));
        w.writeAttribute(QStringLiteral("Image"), QString::number(frontCoverIndex));
        w.writeAttribute(QStringLiteral("Type"), QStringLiteral("FrontCover"));
        w.writeEndElement();
        w.writeEndElement();
    }

    w.writeEndElement(); // ComicInfo
    w.writeEndDocument();
    return out;
}

} // namespace comiread
