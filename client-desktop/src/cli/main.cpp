#include <QCommandLineOption>
#include <QCommandLineParser>
#include <QCoreApplication>
#include <QDir>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTextStream>

#include "core/browser_auth.hpp"
#include "core/cbz_packer.hpp"
#include "core/config_store.hpp"
#include "core/hash_utils.hpp"
#include "core/ingest_client.hpp"
#include "core/input_adapter.hpp"
#include "core/models.hpp"

using namespace comiread;

namespace {

void writeOut(const QString& line) {
    QTextStream out(stdout);
    out << line << Qt::endl;
}

void writeErr(const QString& line) {
    QTextStream err(stderr);
    err << line << Qt::endl;
}

void writeJson(const QJsonObject& obj) {
    writeOut(QString::fromUtf8(QJsonDocument(obj).toJson(QJsonDocument::Compact)));
}

QString buildHelpText(const QCommandLineParser& parser) {
    return parser.helpText() + QStringLiteral(
        "\nEnvironment Variables:\n"
        "  COMI_INGEST_KEY        Optional static key for headless automation (sent as\n"
        "                         X-Ingest-Key, matching server INGEST_API_KEY). Takes\n"
        "                         precedence over saved OIDC credentials.\n"
        "\nInput Formats & Modes (--mode):\n"
        "  Archives (upload)      .cbz, .zip, .epub, .pdf\n"
        "  auto (default)         Auto-detect archive, kannimy folder, or images folder\n"
        "  cbz                    Single archive file (.cbz, .zip, .epub, .pdf)\n"
        "  images                 Chapter folder of images, or series folder with 1\n"
        "                         subfolder per chapter (natural sort + ComicInfo.xml)\n"
        "  kannimy                Folder with series.json (schema_version starting with\n"
        "                         kannimy-series/) and output/<chapter>/[variant/]translated/\n"
        "\nSecurity & Runtime Notes:\n"
        "  - HTTPS is required for non-localhost servers (http:// allowed only for\n"
        "    localhost, 127.0.0.1, ::1).\n"
        "  - auth login uses RFC 8252 + OIDC/PKCE (S256) and requires the Upload role.\n"
        "    Secrets are stored in Windows Credential Manager (never plaintext INI).\n"
        "  - pack works offline without --server or login.\n"
        "  - upload --dry-run skips auth, but still requires --server or a saved profile.\n"
        "  - With --json, structured output goes to stdout; progress goes to stderr.\n"
        "  - Full agent & workflow guide: README.md in the install directory.\n"
        "\nExit Codes:\n"
        "  0  Success\n"
        "  1  Runtime, network, packing, server 5xx, or scan failure\n"
        "  2  Invalid arguments, URL policy violation, or unsupported/missing input\n"
        "  3  Authentication or permission error (not logged in, 401, 403)\n"
        "  4  Upload rejected or conflict (400, 409, 413, 422, 503, 507, maxFileBytes)\n"
        "  5  Duplicate SHA-256 already on server (ok: true, duplicate: true in --json)\n"
    );
}

int emitError(const QString& msg, int exitCode, bool jsonMode) {
    if (jsonMode) {
        QJsonObject obj;
        obj.insert(QStringLiteral("ok"), false);
        obj.insert(QStringLiteral("exitCode"), exitCode);
        obj.insert(QStringLiteral("error"), msg);
        writeJson(obj);
    } else {
        writeErr(QStringLiteral("Error: %1").arg(msg));
    }
    return exitCode;
}

} // namespace

int main(int argc, char* argv[]) {
    QCoreApplication app(argc, argv);
    QCoreApplication::setApplicationName(QStringLiteral("comiread-cli"));
    QCoreApplication::setApplicationVersion(QStringLiteral(COMIREAD_CLIENT_VERSION));

    QCommandLineParser parser;
    parser.setApplicationDescription(QStringLiteral("Comi Read CLI uploader & CBZ packer (Qt 6 + miniz)"));

    QCommandLineOption helpOpt(QStringList{QStringLiteral("h"), QStringLiteral("help")}, QStringLiteral("Displays help on commandline options."));
    QCommandLineOption versionOpt(QStringList{QStringLiteral("v"), QStringLiteral("version")}, QStringLiteral("Displays version information."));
    parser.addOption(helpOpt);
    parser.addOption(versionOpt);

    parser.addPositionalArgument(QStringLiteral("command"),
        QStringLiteral("Command: auth | capabilities | libraries | pack | upload | resume | config"));
    parser.addPositionalArgument(QStringLiteral("action"),
        QStringLiteral("Sub-action (auth: login | status | logout; config: set | show | clear)"),
        QStringLiteral("[action]"));

    QCommandLineOption profileOpt(QStringLiteral("profile"), QStringLiteral("Config profile name"), QStringLiteral("name"), QStringLiteral("default"));
    QCommandLineOption serverOpt(QStringLiteral("server"), QStringLiteral("Comi Read server URL"), QStringLiteral("url"));
    QCommandLineOption libraryOpt(QStringLiteral("library"), QStringLiteral("Target Library ID"), QStringLiteral("id"));
    QCommandLineOption inputOpt(QStringLiteral("input"), QStringLiteral("Input file or folder path"), QStringLiteral("path"));
    QCommandLineOption outOpt(QStringLiteral("out"), QStringLiteral("Output directory (for pack)"), QStringLiteral("dir"));
    QCommandLineOption modeOpt(QStringLiteral("mode"), QStringLiteral("Input mode: auto | cbz | images | kannimy"), QStringLiteral("mode"), QStringLiteral("auto"));
    QCommandLineOption seriesOpt(QStringLiteral("series"), QStringLiteral("Override series name"), QStringLiteral("name"));
    QCommandLineOption chapterOpt(QStringLiteral("chapter"), QStringLiteral("Override chapter number"), QStringLiteral("num"));
    QCommandLineOption variantOpt(QStringLiteral("variant"), QStringLiteral("Variant folder name (kannimy mode)"), QStringLiteral("name"));
    QCommandLineOption sessionOpt(QStringLiteral("session"), QStringLiteral("Upload session ID (for resume)"), QStringLiteral("uuid"));
    QCommandLineOption chunkMbOpt(QStringLiteral("chunk-mb"), QStringLiteral("Chunk size in MiB (1..25)"), QStringLiteral("mb"));
    QCommandLineOption overwriteOpt(QStringLiteral("overwrite"), QStringLiteral("Overwrite existing chapter file if SHA-256 differs"));
    QCommandLineOption waitScanOpt(QStringLiteral("wait-scan"), QStringLiteral("Wait until server scan job finishes"));
    QCommandLineOption noBrowserOpt(QStringLiteral("no-browser"), QStringLiteral("Do not auto-open the web browser (print URL instead)"));
    QCommandLineOption dryRunOpt(QStringLiteral("dry-run"), QStringLiteral("Inspect and plan without uploading"));
    QCommandLineOption jsonOpt(QStringLiteral("json"), QStringLiteral("Emit machine-readable JSON on stdout"));

    parser.addOptions({
        profileOpt, serverOpt, libraryOpt, inputOpt, outOpt, modeOpt,
        seriesOpt, chapterOpt, variantOpt, sessionOpt, chunkMbOpt,
        overwriteOpt, waitScanOpt, noBrowserOpt, dryRunOpt, jsonOpt
    });

    if (!parser.parse(app.arguments())) {
        writeErr(parser.errorText());
        writeErr(buildHelpText(parser));
        return 2;
    }
    if (parser.isSet(versionOpt)) {
        writeOut(QStringLiteral("%1 %2").arg(QCoreApplication::applicationName(), QCoreApplication::applicationVersion()));
        return 0;
    }
    if (parser.isSet(helpOpt)) {
        writeOut(buildHelpText(parser));
        return 0;
    }

    const QStringList args = parser.positionalArguments();
    const bool jsonMode = parser.isSet(jsonOpt);

    if (args.isEmpty()) {
        writeOut(buildHelpText(parser));
        return 2;
    }

    const QString cmd = args[0].trimmed().toLower();
    const QString profileName = parser.value(profileOpt);
    ClientProfile profile = ConfigStore::load(profileName);

    const QString serverUrl = parser.isSet(serverOpt) ? parser.value(serverOpt).trimmed() : profile.serverUrl;
    const ResolvedAuth auth = ConfigStore::resolveAuth(profile);
    const int libraryId = parser.isSet(libraryOpt) ? parser.value(libraryOpt).toInt() : profile.defaultLibraryId;
    const int chunkMb = parser.isSet(chunkMbOpt) ? qBound(1, parser.value(chunkMbOpt).toInt(), 25) : profile.chunkSizeMb;

    auto persistRefresh = [&profile](const TokenRefreshUpdate& upd) {
        profile.accessToken = upd.accessToken;
        profile.refreshToken = upd.refreshToken;
        profile.accessTokenExpiresAt = upd.accessTokenExpiresAt;
        if (!upd.expiresAtUtc.isEmpty()) profile.expiresAtUtc = upd.expiresAtUtc;
        ConfigStore::save(profile);
    };

    if (cmd == QLatin1String("auth")) {
        const QString action = args.size() > 1 ? args[1].trimmed().toLower() : QStringLiteral("status");
        if (action == QLatin1String("login")) {
            QString urlErr;
            if (serverUrl.isEmpty()) {
                return emitError(QStringLiteral("auth login requires --server URL (e.g. comiread-cli auth login --server https://your-server.example)"), 2, jsonMode);
            }
            if (!isSecureServerUrl(serverUrl, &urlErr)) {
                return emitError(urlErr, 2, jsonMode);
            }
            BrowserAuthOptions bOpts;
            bOpts.serverUrl = serverUrl;
            bOpts.clientName = QStringLiteral("comiread-cli");
            bOpts.openBrowser = !parser.isSet(noBrowserOpt);
            bOpts.timeoutSec = 180;

            const BrowserAuthResult res = performBrowserLoopbackAuth(bOpts, [&bOpts](const QString& authUrl) {
                if (bOpts.openBrowser) {
                    writeErr(QStringLiteral("Opening browser to sign in. If it does not open automatically, visit:\n%1").arg(authUrl));
                } else {
                    writeErr(QStringLiteral("Open this URL in your browser to authorize comiread-cli:\n%1").arg(authUrl));
                }
            });

            if (!res.ok) {
                return emitError(res.errorMessage, res.exitCode != 0 ? res.exitCode : 1, jsonMode);
            }

            profile.serverUrl = serverUrl;
            profile.accessToken = res.accessToken;
            profile.refreshToken = res.refreshToken;
            profile.apiKey.clear();
            profile.authMode = QStringLiteral("oidc");
            profile.clientId = res.clientId;
            profile.username = res.username;
            profile.email = res.email;
            profile.accessTokenExpiresAt = res.accessTokenExpiresAt;
            profile.expiresAtUtc = res.expiresAtUtc;
            ConfigStore::save(profile);

            if (jsonMode) {
                writeJson({
                    {QStringLiteral("ok"), true},
                    {QStringLiteral("profile"), profile.name},
                    {QStringLiteral("serverUrl"), profile.serverUrl},
                    {QStringLiteral("username"), profile.username},
                    {QStringLiteral("email"), profile.email},
                    {QStringLiteral("authMode"), profile.authMode},
                    {QStringLiteral("credentialStore"), ConfigStore::credentialStoreName()},
                    {QStringLiteral("expiresAtUtc"), profile.expiresAtUtc},
                });
            } else {
                writeOut(QStringLiteral("Logged in as %1 on %2 (OIDC + %3, expires %4)")
                    .arg(profile.username, profile.serverUrl, ConfigStore::credentialStoreName(), profile.expiresAtUtc));
            }
            return 0;
        }

        if (action == QLatin1String("logout")) {
            if (!serverUrl.isEmpty() && !auth.isEmpty() && (auth.scheme == AuthScheme::BearerJwt || auth.scheme == AuthScheme::ApiKey)) {
                IngestClient client(serverUrl, auth);
                QString err;
                client.logout(&err);
            }
            profile.accessToken.clear();
            profile.refreshToken.clear();
            profile.apiKey.clear();
            profile.username.clear();
            profile.email.clear();
            profile.expiresAtUtc.clear();
            profile.accessTokenExpiresAt = 0;
            profile.authMode = QStringLiteral("oidc");
            ConfigStore::save(profile);
            if (jsonMode) {
                writeJson({{QStringLiteral("ok"), true}, {QStringLiteral("profile"), profile.name}, {QStringLiteral("loggedOut"), true}});
            } else {
                writeOut(QStringLiteral("Logged out profile '%1' and cleared credentials from %2.").arg(profile.name, ConfigStore::credentialStoreName()));
            }
            return 0;
        }

        if (action == QLatin1String("status")) {
            if (serverUrl.isEmpty() || auth.isEmpty()) {
                return emitError(QStringLiteral("Not logged in. Run: comiread-cli auth login --server https://your-server.example"), 3, jsonMode);
            }
            QString urlErr;
            if (!isSecureServerUrl(serverUrl, &urlErr)) {
                return emitError(urlErr, 2, jsonMode);
            }
            IngestClient client(serverUrl, auth);
            client.setTokenRefreshCallback(persistRefresh);
            QString err;
            int http = 0;
            const WhoAmIInfo info = client.fetchWhoAmI(&err, &http);
            if (http != 200) {
                return emitError(QStringLiteral("Session invalid (%1). Run: comiread-cli auth login --server %2").arg(err, serverUrl), 3, jsonMode);
            }
            QJsonObject obj{
                {QStringLiteral("ok"), true},
                {QStringLiteral("authenticated"), info.authenticated},
                {QStringLiteral("serverUrl"), serverUrl},
                {QStringLiteral("username"), info.username},
                {QStringLiteral("email"), info.email},
                {QStringLiteral("authType"), info.authType},
                {QStringLiteral("credentialStore"), ConfigStore::credentialStoreName()},
                {QStringLiteral("isAdmin"), info.isAdmin},
                {QStringLiteral("keyName"), info.keyName},
                {QStringLiteral("expiresAtUtc"), info.expiresAtUtc},
            };
            if (jsonMode) writeJson(obj);
            else writeOut(QStringLiteral("Authenticated as %1 (%2) on %3 [%4]").arg(info.username, info.authType, serverUrl, ConfigStore::credentialStoreName()));
            return 0;
        }

        return emitError(QStringLiteral("Unknown auth action: %1 (expected: login | status | logout)").arg(action), 2, jsonMode);
    }

    if (cmd == QLatin1String("config")) {
        const QString action = args.size() > 1 ? args[1].trimmed().toLower() : QStringLiteral("show");
        if (action == QLatin1String("clear")) {
            ConfigStore::clear(profileName);
            if (jsonMode) {
                writeJson({{QStringLiteral("ok"), true}, {QStringLiteral("profile"), profileName}, {QStringLiteral("action"), QStringLiteral("clear")}});
            } else {
                writeOut(QStringLiteral("Cleared profile '%1'").arg(profileName));
            }
            return 0;
        }
        if (action == QLatin1String("set")) {
            if (parser.isSet(serverOpt)) profile.serverUrl = parser.value(serverOpt).trimmed();
            if (parser.isSet(libraryOpt)) profile.defaultLibraryId = parser.value(libraryOpt).toInt();
            if (parser.isSet(chunkMbOpt)) profile.chunkSizeMb = chunkMb;
            const QString envKey = qEnvironmentVariable("COMI_INGEST_KEY").trimmed();
            if (!envKey.isEmpty()) {
                profile.apiKey = envKey;
                profile.authMode = QStringLiteral("key");
            }
            ConfigStore::save(profile);
            QJsonObject obj{
                {QStringLiteral("ok"), true},
                {QStringLiteral("profile"), profile.name},
                {QStringLiteral("configFile"), ConfigStore::configFilePath()},
                {QStringLiteral("credentialStore"), ConfigStore::credentialStoreName()},
                {QStringLiteral("serverUrl"), profile.serverUrl},
                {QStringLiteral("username"), profile.username},
                {QStringLiteral("authMode"), profile.authMode},
                {QStringLiteral("defaultLibraryId"), profile.defaultLibraryId},
                {QStringLiteral("chunkSizeMb"), profile.chunkSizeMb},
                {QStringLiteral("hasCredentials"), !ConfigStore::resolveAuth(profile).isEmpty()},
            };
            if (jsonMode) writeJson(obj);
            else writeOut(QStringLiteral("Saved profile '%1' to %2 (secrets in %3)").arg(profile.name, ConfigStore::configFilePath(), ConfigStore::credentialStoreName()));
            return 0;
        }
        QJsonObject show{
            {QStringLiteral("ok"), true},
            {QStringLiteral("profile"), profile.name},
            {QStringLiteral("configFile"), ConfigStore::configFilePath()},
            {QStringLiteral("credentialStore"), ConfigStore::credentialStoreName()},
            {QStringLiteral("serverUrl"), profile.serverUrl},
            {QStringLiteral("username"), profile.username},
            {QStringLiteral("authMode"), profile.authMode},
            {QStringLiteral("defaultLibraryId"), profile.defaultLibraryId},
            {QStringLiteral("chunkSizeMb"), profile.chunkSizeMb},
            {QStringLiteral("hasCredentials"), !auth.isEmpty()},
        };
        if (jsonMode) writeJson(show);
        else writeOut(QString::fromUtf8(QJsonDocument(show).toJson(QJsonDocument::Indented)));
        return 0;
    }

    if (cmd == QLatin1String("pack")) {
        const QString inputPath = parser.value(inputOpt);
        const QString outDir = parser.value(outOpt);
        if (inputPath.isEmpty() || outDir.isEmpty()) {
            return emitError(QStringLiteral("pack requires --input and --out"), 2, jsonMode);
        }
        bool modeOk = false;
        InspectOptions iOpts;
        iOpts.mode = parseInputMode(parser.value(modeOpt), &modeOk);
        if (!modeOk) return emitError(QStringLiteral("Invalid --mode"), 2, jsonMode);
        iOpts.seriesOverride = parser.value(seriesOpt);
        iOpts.chapterOverride = parser.value(chapterOpt);
        iOpts.variantOverride = parser.value(variantOpt);

        QString err;
        const QList<PreparedChapter> chapters = inspectInputPath(inputPath, iOpts, &err);
        if (chapters.isEmpty()) {
            return emitError(err, 2, jsonMode);
        }

        QJsonArray packed;
        for (const PreparedChapter& ch : chapters) {
            if (!ch.needsPacking()) {
                return emitError(QStringLiteral("Input is already an archive: %1").arg(ch.directFilePath), 2, jsonMode);
            }
            const QString dest = QDir(outDir).filePath(ch.outputFileName);
            if (!packPreparedChapterToCbz(ch, dest, &err)) {
                return emitError(err, 1, jsonMode);
            }
            const QString sha = sha256FileHex(dest);
            QJsonObject entry;
            entry.insert(QStringLiteral("mode"), inputModeToString(ch.detectedMode));
            entry.insert(QStringLiteral("series"), ch.seriesName);
            entry.insert(QStringLiteral("chapter"), ch.chapterLabel);
            entry.insert(QStringLiteral("outputPath"), dest);
            entry.insert(QStringLiteral("pages"), ch.pages.size());
            entry.insert(QStringLiteral("hasCover"), !ch.coverSourcePath.isEmpty());
            entry.insert(QStringLiteral("bytes"), QFileInfo(dest).size());
            entry.insert(QStringLiteral("sha256"), sha);
            packed.append(entry);
        }
        if (jsonMode) {
            writeJson({{QStringLiteral("ok"), true}, {QStringLiteral("packed"), packed}});
        } else {
            for (const QJsonValue& v : packed) {
                const QJsonObject o = v.toObject();
                writeOut(QStringLiteral("Packed: %1 (%2 entries, %3 bytes)")
                    .arg(o.value(QStringLiteral("outputPath")).toString())
                    .arg(o.value(QStringLiteral("pages")).toInt())
                    .arg(o.value(QStringLiteral("bytes")).toInteger()));
            }
        }
        return 0;
    }

    if (serverUrl.isEmpty()) {
        return emitError(QStringLiteral("Missing --server URL. Run: comiread-cli auth login --server https://your-server.example"), 2, jsonMode);
    }
    QString urlErr;
    if (!isSecureServerUrl(serverUrl, &urlErr)) {
        return emitError(urlErr, 2, jsonMode);
    }
    if (auth.isEmpty() && !parser.isSet(dryRunOpt)) {
        return emitError(QStringLiteral("Not logged in. Run: comiread-cli auth login --server %1").arg(serverUrl), 3, jsonMode);
    }

    IngestClient client(serverUrl, auth);
    client.setTokenRefreshCallback(persistRefresh);

    if (cmd == QLatin1String("capabilities")) {
        QString err;
        int http = 0;
        const ServerCapabilities cap = client.fetchCapabilities(&err, &http);
        if (http != 200) {
            return emitError(err, (http == 401 || http == 403) ? 3 : 1, jsonMode);
        }
        QJsonObject obj{
            {QStringLiteral("ok"), true},
            {QStringLiteral("version"), cap.version},
            {QStringLiteral("supportedExtensions"), QJsonArray::fromStringList(cap.supportedExtensions)},
            {QStringLiteral("maxChunkBytes"), cap.maxChunkBytes},
            {QStringLiteral("maxFileBytes"), cap.maxFileBytes},
            {QStringLiteral("minFreeBytes"), cap.minFreeBytes},
            {QStringLiteral("diskFreeBytes"), cap.diskFreeBytes},
            {QStringLiteral("librariesRoot"), cap.librariesRoot},
        };
        if (jsonMode) writeJson(obj);
        else writeOut(QString::fromUtf8(QJsonDocument(obj).toJson(QJsonDocument::Indented)));
        return 0;
    }

    if (cmd == QLatin1String("libraries")) {
        QString err;
        int http = 0;
        const QList<RemoteLibrary> libs = client.fetchLibraries(&err, &http);
        if (http != 200) {
            return emitError(err, (http == 401 || http == 403) ? 3 : 1, jsonMode);
        }
        QJsonArray arr;
        for (const RemoteLibrary& l : libs) {
            arr.append(QJsonObject{
                {QStringLiteral("id"), l.id},
                {QStringLiteral("name"), l.name},
                {QStringLiteral("type"), l.type},
                {QStringLiteral("defaultFolder"), l.defaultFolder},
                {QStringLiteral("folderCount"), l.folderCount},
            });
        }
        if (jsonMode) writeJson({{QStringLiteral("ok"), true}, {QStringLiteral("libraries"), arr}});
        else {
            if (libs.isEmpty()) writeOut(QStringLiteral("(no libraries configured on server)"));
            for (const RemoteLibrary& l : libs) {
                writeOut(QStringLiteral("[%1] %2 (type=%3) -> %4").arg(l.id).arg(l.name).arg(l.type).arg(l.defaultFolder));
            }
        }
        return 0;
    }

    if (cmd == QLatin1String("resume")) {
        const QString sessionId = parser.value(sessionOpt).trimmed();
        const QString inputPath = parser.value(inputOpt).trimmed();
        if (sessionId.isEmpty() || inputPath.isEmpty()) {
            return emitError(QStringLiteral("resume requires --session and --input"), 2, jsonMode);
        }
        UploadOptions uOpts;
        uOpts.libraryId = libraryId;
        uOpts.chunkSizeMb = chunkMb;
        uOpts.resumeSessionId = sessionId;
        uOpts.waitForScan = parser.isSet(waitScanOpt);
        const UploadResult r = client.uploadFile(inputPath, parser.value(seriesOpt), uOpts,
            [](const QString& stage, qint64 sent, qint64 total, int cIdx, int cTotal) {
                writeErr(QStringLiteral("[%1] %2/%3 bytes (chunk %4/%5)").arg(stage).arg(sent).arg(total).arg(cIdx).arg(cTotal));
            });
        if (jsonMode) writeJson(r.toJson());
        else if (r.ok) writeOut(QStringLiteral("OK (%1): %2").arg(r.status, r.finalPath));
        else writeErr(QStringLiteral("FAILED: %1").arg(r.errorMessage));
        return r.exitCode;
    }

    if (cmd == QLatin1String("upload")) {
        const QString inputPath = parser.value(inputOpt).trimmed();
        if (inputPath.isEmpty()) {
            return emitError(QStringLiteral("upload requires --input"), 2, jsonMode);
        }
        bool modeOk = false;
        InspectOptions iOpts;
        iOpts.mode = parseInputMode(parser.value(modeOpt), &modeOk);
        if (!modeOk) return emitError(QStringLiteral("Invalid --mode"), 2, jsonMode);
        iOpts.seriesOverride = parser.value(seriesOpt);
        iOpts.chapterOverride = parser.value(chapterOpt);
        iOpts.variantOverride = parser.value(variantOpt);

        QString err;
        const QList<PreparedChapter> chapters = inspectInputPath(inputPath, iOpts, &err);
        if (chapters.isEmpty()) {
            return emitError(err, 2, jsonMode);
        }

        if (parser.isSet(dryRunOpt)) {
            QJsonArray items;
            for (const PreparedChapter& ch : chapters) {
                items.append(QJsonObject{
                    {QStringLiteral("mode"), inputModeToString(ch.detectedMode)},
                    {QStringLiteral("series"), ch.seriesName},
                    {QStringLiteral("chapter"), ch.chapterLabel},
                    {QStringLiteral("outputFileName"), ch.outputFileName},
                    {QStringLiteral("needsPacking"), ch.needsPacking()},
                    {QStringLiteral("pages"), ch.pages.size()},
                    {QStringLiteral("hasCover"), !ch.coverSourcePath.isEmpty()},
                });
            }
            if (jsonMode) writeJson({{QStringLiteral("ok"), true}, {QStringLiteral("dryRun"), true}, {QStringLiteral("chapters"), items}});
            else writeOut(QString::fromUtf8(QJsonDocument(items).toJson(QJsonDocument::Indented)));
            return 0;
        }

        if (libraryId <= 0) {
            return emitError(QStringLiteral("upload requires --library ID (check available IDs with: comiread-cli libraries)"), 2, jsonMode);
        }

        UploadOptions uOpts;
        uOpts.libraryId = libraryId;
        uOpts.chunkSizeMb = chunkMb;
        uOpts.overwrite = parser.isSet(overwriteOpt);
        uOpts.waitForScan = parser.isSet(waitScanOpt);

        QJsonArray results;
        int finalExit = 0;
        for (const PreparedChapter& ch : chapters) {
            const UploadResult r = client.uploadPreparedChapter(ch, uOpts,
                [&ch](const QString& stage, qint64 sent, qint64 total, int cIdx, int cTotal) {
                    writeErr(QStringLiteral("[%1] %2: %3/%4 (chunk %5/%6)")
                        .arg(stage, ch.outputFileName).arg(sent).arg(total).arg(cIdx).arg(cTotal));
                });
            results.append(r.toJson());
            if (!r.ok) {
                finalExit = r.exitCode != 0 ? r.exitCode : 1;
                break;
            }
            if (r.exitCode == 5 && chapters.size() == 1) {
                finalExit = 5;
            }
        }

        if (jsonMode) {
            if (results.size() == 1) {
                writeJson(results[0].toObject());
            } else {
                writeJson({{QStringLiteral("ok"), finalExit == 0 || finalExit == 5}, {QStringLiteral("exitCode"), finalExit}, {QStringLiteral("results"), results}});
            }
        } else {
            for (const QJsonValue& v : results) {
                const QJsonObject o = v.toObject();
                if (o.value(QStringLiteral("ok")).toBool()) {
                    writeOut(QStringLiteral("OK [%1]: %2 (job=%3)")
                        .arg(o.value(QStringLiteral("status")).toString(),
                             o.value(QStringLiteral("finalPath")).toString())
                        .arg(o.value(QStringLiteral("jobId")).toInt()));
                } else {
                    writeErr(QStringLiteral("FAILED: %1").arg(o.value(QStringLiteral("error")).toString()));
                }
            }
        }
        return finalExit;
    }

    return emitError(QStringLiteral("Unknown command: %1").arg(cmd), 2, jsonMode);
}
