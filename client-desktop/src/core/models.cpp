#include "core/models.hpp"

#include <QRegularExpression>
#include <QUrl>

namespace comiread {

QString inputModeToString(InputMode mode) {
    switch (mode) {
    case InputMode::Auto:    return QStringLiteral("auto");
    case InputMode::Archive: return QStringLiteral("cbz");
    case InputMode::Images:  return QStringLiteral("images");
    case InputMode::Kannimy: return QStringLiteral("kannimy");
    }
    return QStringLiteral("auto");
}

InputMode parseInputMode(const QString& raw, bool* ok) {
    const QString norm = raw.trimmed().toLower();
    if (ok) *ok = true;
    if (norm.isEmpty() || norm == QLatin1String("auto")) return InputMode::Auto;
    if (norm == QLatin1String("cbz") || norm == QLatin1String("archive")) return InputMode::Archive;
    if (norm == QLatin1String("images") || norm == QLatin1String("image")) return InputMode::Images;
    if (norm == QLatin1String("kannimy")) return InputMode::Kannimy;
    if (ok) *ok = false;
    return InputMode::Auto;
}

bool isSecureServerUrl(const QString& rawUrl, QString* reasonOut) {
    const QUrl url(rawUrl.trimmed());
    if (!url.isValid() || url.scheme().isEmpty() || url.host().isEmpty()) {
        if (reasonOut) *reasonOut = QStringLiteral("Invalid server URL: %1").arg(rawUrl);
        return false;
    }
    const QString scheme = url.scheme().toLower();
    if (scheme == QLatin1String("https")) {
        return true;
    }
    if (scheme == QLatin1String("http")) {
        QString host = url.host().toLower();
        if (host.startsWith(QLatin1Char('[')) && host.endsWith(QLatin1Char(']'))) {
            host = host.mid(1, host.size() - 2);
        }
        if (host == QLatin1String("127.0.0.1") || host == QLatin1String("localhost") || host == QLatin1String("::1")) {
            return true;
        }
        if (reasonOut) {
            *reasonOut = QStringLiteral("HTTPS is required for non-localhost server URLs (%1)").arg(rawUrl);
        }
        return false;
    }
    if (reasonOut) {
        *reasonOut = QStringLiteral("Unsupported URL scheme '%1' (HTTPS required)").arg(scheme);
    }
    return false;
}

QJsonObject UploadResult::toJson() const {
    QJsonObject obj;
    obj.insert(QStringLiteral("ok"), ok);
    obj.insert(QStringLiteral("duplicate"), duplicate);
    obj.insert(QStringLiteral("exitCode"), exitCode);
    obj.insert(QStringLiteral("status"), status);
    if (!uploadId.isEmpty()) obj.insert(QStringLiteral("uploadId"), uploadId);
    if (!finalPath.isEmpty()) obj.insert(QStringLiteral("finalPath"), finalPath);
    if (!sha256.isEmpty()) obj.insert(QStringLiteral("sha256"), sha256);
    if (libraryId > 0) obj.insert(QStringLiteral("libraryId"), libraryId);
    if (jobId > 0) obj.insert(QStringLiteral("jobId"), jobId);
    if (!jobStatus.isEmpty()) obj.insert(QStringLiteral("jobStatus"), jobStatus);
    if (!errorMessage.isEmpty()) obj.insert(QStringLiteral("error"), errorMessage);
    return obj;
}

QString sanitizeFileSegment(const QString& raw, const QString& fallback) {
    static const QRegularExpression badChars(QStringLiteral("[<>:\"/\\\\|?*\\x00-\\x1f]+"));
    static const QRegularExpression trailingDots(QStringLiteral("\\.+$"));
    QString out = raw;
    out.replace(badChars, QStringLiteral("_"));
    out.remove(trailingDots);
    out = out.trimmed();
    if (out.isEmpty() || out == QLatin1String(".") || out == QLatin1String("..")) {
        return fallback;
    }
    if (out.size() > 160) {
        out = out.left(160).trimmed();
    }
    return out;
}

QString formatChapterLabel(const QString& raw) {
    static const QRegularExpression numRe(QStringLiteral("(\\d+(?:[._]\\d+)?)"));
    const QRegularExpressionMatch m = numRe.match(raw);
    if (!m.hasMatch()) {
        return raw.trimmed();
    }
    QString token = m.captured(1);
    token.replace(QLatin1Char('_'), QLatin1Char('.'));
    if (token.contains(QLatin1Char('.'))) {
        const QStringList parts = token.split(QLatin1Char('.'));
        bool intOk = false;
        const int whole = parts[0].toInt(&intOk);
        if (intOk) {
            return QStringLiteral("%1.%2").arg(whole, 2, 10, QLatin1Char('0')).arg(parts[1]);
        }
        return token;
    }
    bool intOk = false;
    const int num = token.toInt(&intOk);
    if (intOk) {
        return QStringLiteral("%1").arg(num, 2, 10, QLatin1Char('0'));
    }
    return token;
}

} // namespace comiread
