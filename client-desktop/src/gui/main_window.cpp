#include "gui/main_window.hpp"

#include <QApplication>
#include <QCheckBox>
#include <QCloseEvent>
#include <QComboBox>
#include <QDateTime>
#include <QDir>
#include <QDragEnterEvent>
#include <QDropEvent>
#include <QFileDialog>
#include <QFrame>
#include <QHBoxLayout>
#include <QHeaderView>
#include <QLabel>
#include <QLineEdit>
#include <QMessageBox>
#include <QMimeData>
#include <QPlainTextEdit>
#include <QProgressBar>
#include <QPushButton>
#include <QStackedWidget>
#include <QStatusBar>
#include <QStyle>
#include <QTableWidget>
#include <QThread>
#include <QVBoxLayout>

#include "core/browser_auth.hpp"
#include "core/config_store.hpp"
#include "core/ingest_client.hpp"
#include "core/input_adapter.hpp"
#include "gui/settings_dialog.hpp"
#include "gui/tray_controller.hpp"

namespace comiread {

MainWindow::MainWindow(QWidget* parent)
    : QMainWindow(parent) {
    m_profile = ConfigStore::load();
    setWindowTitle(QStringLiteral("Comi Read Client"));
    setWindowIcon(QIcon(QStringLiteral(":/resources/app-icon.png")));
    resize(920, 620);
    setAcceptDrops(true);

    setupUi();

    m_tray = new TrayController(windowIcon(), this);
    connect(m_tray, &TrayController::openWindowRequested, this, [this]() {
        showNormal();
        raise();
        activateWindow();
    });
    connect(m_tray, &TrayController::toggleWatchRequested, this, [this]() {
        if (!m_authenticated) return;
        m_profile.watchEnabled = !m_profile.watchEnabled;
        ConfigStore::save(m_profile);
        applyWatcherConfig();
    });
    connect(m_tray, &TrayController::quitRequested, this, &MainWindow::forceQuit);

    m_watchDebounce.setSingleShot(true);
    m_watchDebounce.setInterval(5000);
    connect(&m_watchDebounce, &QTimer::timeout, this, &MainWindow::onWatchTriggered);
    connect(&m_watcher, &QFileSystemWatcher::directoryChanged, this, [this](const QString&) {
        if (m_authenticated) m_watchDebounce.start();
    });

    verifySavedSession();
}

MainWindow::~MainWindow() {
    m_cancelFlag.store(true);
    m_loginCancelFlag.store(true);
}

void MainWindow::forceQuit() {
    m_forceQuit = true;
    m_cancelFlag.store(true);
    m_loginCancelFlag.store(true);
    if (m_tray) {
        m_tray->hide();
    }
    close();
    QApplication::quit();
}

void MainWindow::setupUi() {
    m_stack = new QStackedWidget(this);
    m_stack->addWidget(buildLoginPage());     // index 0
    m_stack->addWidget(buildWorkspacePage()); // index 1
    setCentralWidget(m_stack);
    statusBar()->showMessage(QStringLiteral("Chưa đăng nhập"));
}

QWidget* MainWindow::buildLoginPage() {
    auto* page = new QWidget(this);
    auto* outer = new QVBoxLayout(page);
    outer->setAlignment(Qt::AlignCenter);

    auto* card = new QFrame(page);
    card->setFixedWidth(440);
    card->setStyleSheet(QStringLiteral(
        "QFrame { background-color: #1d1d1d; border: 1px solid rgba(239,239,239,0.125); border-radius: 12px; }"
        "QLabel { border: none; background: transparent; }"
        "QLineEdit { background-color: #343a40; }"));

    auto* layout = new QVBoxLayout(card);
    layout->setContentsMargins(28, 28, 28, 28);
    layout->setSpacing(14);

    auto* brandRow = new QHBoxLayout();
    brandRow->setAlignment(Qt::AlignCenter);
    auto* logo = new QLabel(card);
    logo->setPixmap(QPixmap(QStringLiteral(":/resources/app-icon.png")).scaled(36, 36, Qt::KeepAspectRatio, Qt::SmoothTransformation));
    auto* title = new QLabel(QStringLiteral("Comi Read Client"), card);
    title->setObjectName(QStringLiteral("brandTitle"));
    brandRow->addWidget(logo);
    brandRow->addSpacing(8);
    brandRow->addWidget(title);
    layout->addLayout(brandRow);

    auto* subtitle = new QLabel(
        QStringLiteral("Đăng nhập qua trình duyệt bằng tài khoản Comi Read trên web để bắt đầu tải truyện lên."),
        card);
    subtitle->setObjectName(QStringLiteral("subtleText"));
    subtitle->setWordWrap(true);
    subtitle->setAlignment(Qt::AlignCenter);
    layout->addWidget(subtitle);

    auto* urlLabel = new QLabel(QStringLiteral("Server URL:"), card);
    layout->addWidget(urlLabel);

    m_loginServerEdit = new QLineEdit(m_profile.serverUrl.isEmpty() ? QStringLiteral("https://comiread.yangyry.site") : m_profile.serverUrl, card);
    m_loginServerEdit->setPlaceholderText(QStringLiteral("https://comiread.yangyry.site"));
    layout->addWidget(m_loginServerEdit);

    m_loginBtn = new QPushButton(QStringLiteral("Đăng nhập qua trình duyệt"), card);
    m_loginBtn->setObjectName(QStringLiteral("primaryButton"));
    m_loginBtn->setMinimumHeight(38);
    connect(m_loginBtn, &QPushButton::clicked, this, &MainWindow::startBrowserLogin);
    layout->addWidget(m_loginBtn);

    m_loginCancelBtn = new QPushButton(QStringLiteral("Hủy chờ"), card);
    m_loginCancelBtn->setVisible(false);
    connect(m_loginCancelBtn, &QPushButton::clicked, this, &MainWindow::cancelBrowserLogin);
    layout->addWidget(m_loginCancelBtn);

    m_loginStatusLabel = new QLabel(QString(), card);
    m_loginStatusLabel->setObjectName(QStringLiteral("subtleText"));
    m_loginStatusLabel->setWordWrap(true);
    m_loginStatusLabel->setTextInteractionFlags(Qt::TextSelectableByMouse | Qt::LinksAccessibleByMouse);
    m_loginStatusLabel->setOpenExternalLinks(true);
    m_loginStatusLabel->setAlignment(Qt::AlignCenter);
    layout->addWidget(m_loginStatusLabel);

    outer->addWidget(card);
    return page;
}

QWidget* MainWindow::buildWorkspacePage() {
    auto* central = new QWidget(this);
    auto* root = new QVBoxLayout(central);
    root->setContentsMargins(0, 0, 0, 0);
    root->setSpacing(0);

    // Header bar
    auto* header = new QFrame(central);
    header->setObjectName(QStringLiteral("headerBar"));
    auto* hLayout = new QHBoxLayout(header);
    hLayout->setContentsMargins(16, 10, 16, 10);

    auto* logo = new QLabel(header);
    logo->setPixmap(QPixmap(QStringLiteral(":/resources/app-icon.png")).scaled(28, 28, Qt::KeepAspectRatio, Qt::SmoothTransformation));
    auto* brand = new QLabel(QStringLiteral("Comi Read Client"), header);
    brand->setObjectName(QStringLiteral("brandTitle"));

    m_serverBadge = new QLabel(m_profile.serverUrl, header);
    m_serverBadge->setObjectName(QStringLiteral("subtleText"));

    m_userBadge = new QLabel(QString(), header);
    m_userBadge->setStyleSheet(QStringLiteral("color: #4ac694; font-weight: 600; background: transparent;"));

    auto* settingsBtn = new QPushButton(QStringLiteral("Cài đặt"), header);
    connect(settingsBtn, &QPushButton::clicked, this, &MainWindow::openSettings);

    auto* logoutBtn = new QPushButton(QStringLiteral("Đăng xuất"), header);
    connect(logoutBtn, &QPushButton::clicked, this, &MainWindow::performLogout);

    hLayout->addWidget(logo);
    hLayout->addSpacing(8);
    hLayout->addWidget(brand);
    hLayout->addSpacing(12);
    hLayout->addWidget(m_serverBadge, 1);
    hLayout->addWidget(m_userBadge);
    hLayout->addSpacing(8);
    hLayout->addWidget(settingsBtn);
    hLayout->addWidget(logoutBtn);
    root->addWidget(header);

    // Body
    auto* body = new QWidget(central);
    auto* bLayout = new QVBoxLayout(body);
    bLayout->setContentsMargins(16, 14, 16, 12);
    bLayout->setSpacing(12);

    // Drop zone
    m_dropZone = new QFrame(body);
    m_dropZone->setObjectName(QStringLiteral("dropZone"));
    m_dropZone->setMinimumHeight(96);
    auto* dLayout = new QVBoxLayout(m_dropZone);
    auto* dropLabel = new QLabel(QStringLiteral("Kéo-thả file (.cbz/.zip/.epub/.pdf) hoặc thư mục truyện (ảnh / kannimy-series/1.0) vào đây"), m_dropZone);
    dropLabel->setAlignment(Qt::AlignCenter);
    auto* dropBtns = new QHBoxLayout();
    dropBtns->setAlignment(Qt::AlignCenter);
    auto* addFilesBtn = new QPushButton(QStringLiteral("Chọn file..."), m_dropZone);
    auto* addFolderBtn = new QPushButton(QStringLiteral("Chọn thư mục..."), m_dropZone);
    connect(addFilesBtn, &QPushButton::clicked, this, &MainWindow::addFilesDialog);
    connect(addFolderBtn, &QPushButton::clicked, this, &MainWindow::addFolderDialog);
    dropBtns->addWidget(addFilesBtn);
    dropBtns->addWidget(addFolderBtn);
    dLayout->addWidget(dropLabel);
    dLayout->addLayout(dropBtns);
    bLayout->addWidget(m_dropZone);

    // Controls row
    auto* ctrl = new QHBoxLayout();
    ctrl->addWidget(new QLabel(QStringLiteral("Library đích:"), body));
    m_libraryCombo = new QComboBox(body);
    m_libraryCombo->setMinimumWidth(220);
    auto* refreshBtn = new QPushButton(QStringLiteral("Làm mới"), body);
    connect(refreshBtn, &QPushButton::clicked, this, &MainWindow::refreshLibraries);

    m_overwriteCheck = new QCheckBox(QStringLiteral("Ghi đè nếu khác hash"), body);

    auto* startBtn = new QPushButton(QStringLiteral("Bắt đầu Upload"), body);
    startBtn->setObjectName(QStringLiteral("primaryButton"));
    connect(startBtn, &QPushButton::clicked, this, &MainWindow::startQueue);

    auto* retryBtn = new QPushButton(QStringLiteral("Thử lại lỗi"), body);
    connect(retryBtn, &QPushButton::clicked, this, &MainWindow::retryFailed);

    auto* cancelBtn = new QPushButton(QStringLiteral("Hủy"), body);
    cancelBtn->setObjectName(QStringLiteral("dangerButton"));
    connect(cancelBtn, &QPushButton::clicked, this, &MainWindow::cancelCurrent);

    auto* clearBtn = new QPushButton(QStringLiteral("Xóa xong"), body);
    connect(clearBtn, &QPushButton::clicked, this, &MainWindow::clearCompleted);

    ctrl->addWidget(m_libraryCombo);
    ctrl->addWidget(refreshBtn);
    ctrl->addSpacing(8);
    ctrl->addWidget(m_overwriteCheck);
    ctrl->addStretch(1);
    ctrl->addWidget(retryBtn);
    ctrl->addWidget(clearBtn);
    ctrl->addWidget(cancelBtn);
    ctrl->addWidget(startBtn);
    bLayout->addLayout(ctrl);

    // Queue table
    m_table = new QTableWidget(0, 5, body);
    m_table->setHorizontalHeaderLabels({
        QStringLiteral("Bộ truyện"),
        QStringLiteral("File đích"),
        QStringLiteral("Nguồn / Trang"),
        QStringLiteral("Tiến độ"),
        QStringLiteral("Trạng thái"),
    });
    m_table->horizontalHeader()->setSectionResizeMode(0, QHeaderView::Interactive);
    m_table->horizontalHeader()->setSectionResizeMode(1, QHeaderView::Stretch);
    m_table->horizontalHeader()->setSectionResizeMode(2, QHeaderView::ResizeToContents);
    m_table->horizontalHeader()->setSectionResizeMode(3, QHeaderView::Fixed);
    m_table->setColumnWidth(3, 150);
    m_table->horizontalHeader()->setSectionResizeMode(4, QHeaderView::ResizeToContents);
    m_table->setAlternatingRowColors(true);
    m_table->setSelectionBehavior(QAbstractItemView::SelectRows);
    m_table->setEditTriggers(QAbstractItemView::NoEditTriggers);
    bLayout->addWidget(m_table, 1);

    // Log view
    m_logView = new QPlainTextEdit(body);
    m_logView->setReadOnly(true);
    m_logView->setMaximumHeight(110);
    m_logView->setPlaceholderText(QStringLiteral("Nhật ký hoạt động..."));
    bLayout->addWidget(m_logView);

    root->addWidget(body, 1);
    return central;
}

void MainWindow::showLoginGate(const QString& message) {
    m_authenticated = false;
    m_loginBtn->setEnabled(true);
    m_loginServerEdit->setEnabled(true);
    m_loginCancelBtn->setVisible(false);
    m_loginServerEdit->setText(m_profile.serverUrl);
    m_loginStatusLabel->setText(message);
    m_stack->setCurrentIndex(0);
    statusBar()->showMessage(QStringLiteral("Yêu cầu đăng nhập qua trình duyệt"));
    const QStringList dirs = m_watcher.directories();
    if (!dirs.isEmpty()) m_watcher.removePaths(dirs);
}

void MainWindow::showWorkspace() {
    m_authenticated = true;
    m_serverBadge->setText(m_profile.serverUrl);
    m_userBadge->setText(m_profile.username.isEmpty() ? QStringLiteral("Đã đăng nhập") : m_profile.username);
    m_stack->setCurrentIndex(1);
    applyWatcherConfig();
    refreshLibraries();
}

void MainWindow::verifySavedSession() {
    const ResolvedAuth auth = ConfigStore::resolveAuth(m_profile);
    if (m_profile.serverUrl.isEmpty() || auth.isEmpty()) {
        showLoginGate();
        return;
    }

    showLoginGate(QStringLiteral("Đang kiểm tra phiên đăng nhập..."));
    m_loginBtn->setEnabled(false);

    const QString url = m_profile.serverUrl;
    QThread* t = QThread::create([this, url, auth]() {
        IngestClient client(url, auth);
        TokenRefreshUpdate refreshed;
        bool didRefresh = false;
        client.setTokenRefreshCallback([&](const TokenRefreshUpdate& upd) {
            refreshed = upd;
            didRefresh = true;
        });
        QString err;
        int http = 0;
        const WhoAmIInfo info = client.fetchWhoAmI(&err, &http);
        QMetaObject::invokeMethod(this, [this, info, http, err, didRefresh, refreshed]() {
            if (didRefresh) {
                m_profile.accessToken = refreshed.accessToken;
                m_profile.refreshToken = refreshed.refreshToken;
                m_profile.accessTokenExpiresAt = refreshed.accessTokenExpiresAt;
                if (!refreshed.expiresAtUtc.isEmpty()) m_profile.expiresAtUtc = refreshed.expiresAtUtc;
                ConfigStore::save(m_profile);
            }
            if (http == 200 && info.authenticated) {
                if (!info.username.isEmpty()) {
                    m_profile.username = info.username;
                    m_profile.email = info.email;
                    if (!info.expiresAtUtc.isEmpty()) m_profile.expiresAtUtc = info.expiresAtUtc;
                    ConfigStore::save(m_profile);
                }
                showWorkspace();
            } else if (http == 401 || http == 403) {
                showLoginGate(QStringLiteral("Phiên đăng nhập đã hết hạn hoặc bị thu hồi. Vui lòng đăng nhập lại."));
            } else {
                showLoginGate(QStringLiteral("Không kết nối được server (%1). Kiểm tra URL rồi đăng nhập lại.").arg(err));
            }
        }, Qt::QueuedConnection);
    });
    connect(t, &QThread::finished, t, &QObject::deleteLater);
    t->start();
}

void MainWindow::startBrowserLogin() {
    const QString serverUrl = m_loginServerEdit->text().trimmed();
    QString urlErr;
    if (!isSecureServerUrl(serverUrl, &urlErr)) {
        m_loginStatusLabel->setText(QStringLiteral("Server URL phải dùng HTTPS (chỉ cho phép HTTP với localhost/127.0.0.1)."));
        return;
    }

    m_loginCancelFlag.store(false);
    m_loginBtn->setEnabled(false);
    m_loginServerEdit->setEnabled(false);
    m_loginCancelBtn->setVisible(true);
    m_loginStatusLabel->setText(QStringLiteral("Đang mở trình duyệt..."));

    QThread* t = QThread::create([this, serverUrl]() {
        BrowserAuthOptions bOpts;
        bOpts.serverUrl = serverUrl;
        bOpts.clientName = QStringLiteral("comiread-gui");
        bOpts.openBrowser = true;
        bOpts.timeoutSec = 180;

        const BrowserAuthResult res = performBrowserLoopbackAuth(
            bOpts,
            [this](const QString& authUrl) {
                QMetaObject::invokeMethod(this, [this, authUrl]() {
                    m_loginStatusLabel->setText(
                        QStringLiteral("Đang chờ xác nhận trên trình duyệt...<br><a style='color:#4ac694' href='%1'>Mở lại trang cấp quyền</a>")
                            .arg(authUrl.toHtmlEscaped()));
                }, Qt::QueuedConnection);
            },
            &m_loginCancelFlag);

        QMetaObject::invokeMethod(this, [this, serverUrl, res]() {
            m_loginBtn->setEnabled(true);
            m_loginServerEdit->setEnabled(true);
            m_loginCancelBtn->setVisible(false);

            if (!res.ok) {
                m_loginStatusLabel->setText(res.errorMessage);
                return;
            }

            m_profile.serverUrl = serverUrl;
            m_profile.accessToken = res.accessToken;
            m_profile.refreshToken = res.refreshToken;
            m_profile.apiKey.clear();
            m_profile.authMode = QStringLiteral("oidc");
            m_profile.clientId = res.clientId;
            m_profile.username = res.username;
            m_profile.email = res.email;
            m_profile.accessTokenExpiresAt = res.accessTokenExpiresAt;
            m_profile.expiresAtUtc = res.expiresAtUtc;
            ConfigStore::save(m_profile);

            showNormal();
            raise();
            activateWindow();
            showWorkspace();
            appendLog(QStringLiteral("Đã đăng nhập tài khoản '%1' (OIDC + %2).").arg(m_profile.username, ConfigStore::credentialStoreName()));
        }, Qt::QueuedConnection);
    });
    connect(t, &QThread::finished, t, &QObject::deleteLater);
    t->start();
}

void MainWindow::cancelBrowserLogin() {
    m_loginCancelFlag.store(true);
    m_loginStatusLabel->setText(QStringLiteral("Đang hủy..."));
}

void MainWindow::performLogout() {
    if (m_uploading) {
        m_cancelFlag.store(true);
    }
    const ResolvedAuth auth = ConfigStore::resolveAuth(m_profile);
    if (!m_profile.serverUrl.isEmpty() && !auth.isEmpty() && (auth.scheme == AuthScheme::BearerJwt || auth.scheme == AuthScheme::ApiKey)) {
        IngestClient client(m_profile.serverUrl, auth, this);
        client.logout();
    }
    m_profile.accessToken.clear();
    m_profile.refreshToken.clear();
    m_profile.apiKey.clear();
    m_profile.username.clear();
    m_profile.email.clear();
    m_profile.expiresAtUtc.clear();
    m_profile.accessTokenExpiresAt = 0;
    m_profile.authMode = QStringLiteral("oidc");
    ConfigStore::save(m_profile);
    showLoginGate(QStringLiteral("Đã đăng xuất và xóa token khỏi %1.").arg(ConfigStore::credentialStoreName()));
}

void MainWindow::appendLog(const QString& line) {
    const QString ts = QDateTime::currentDateTime().toString(QStringLiteral("HH:mm:ss"));
    m_logView->appendPlainText(QStringLiteral("[%1] %2").arg(ts, line));
}

void MainWindow::openSettings() {
    SettingsDialog dlg(m_profile, this);
    if (dlg.exec() == QDialog::Accepted) {
        m_profile = dlg.updatedProfile();
        ConfigStore::save(m_profile);
        m_serverBadge->setText(m_profile.serverUrl);
        applyWatcherConfig();
        if (!m_profile.serverUrl.isEmpty()) {
            refreshLibraries();
        }
        appendLog(QStringLiteral("Đã lưu cấu hình profile '%1'.").arg(m_profile.name));
    }
}

void MainWindow::refreshLibraries() {
    if (!m_authenticated || m_profile.serverUrl.isEmpty()) return;
    const ResolvedAuth auth = ConfigStore::resolveAuth(m_profile);
    IngestClient client(m_profile.serverUrl, auth, this);
    client.setTokenRefreshCallback([this](const TokenRefreshUpdate& upd) {
        m_profile.accessToken = upd.accessToken;
        m_profile.refreshToken = upd.refreshToken;
        m_profile.accessTokenExpiresAt = upd.accessTokenExpiresAt;
        if (!upd.expiresAtUtc.isEmpty()) m_profile.expiresAtUtc = upd.expiresAtUtc;
        ConfigStore::save(m_profile);
    });
    QString err;
    int http = 0;
    const QList<RemoteLibrary> libs = client.fetchLibraries(&err, &http);
    if (http == 401 || http == 403) {
        showLoginGate(QStringLiteral("Phiên đăng nhập không còn hợp lệ. Vui lòng đăng nhập lại."));
        return;
    }
    if (http != 200) {
        appendLog(QStringLiteral("Không tải được Libraries (%1): %2").arg(http).arg(err));
        statusBar()->showMessage(QStringLiteral("Lỗi tải Libraries: %1").arg(err));
        return;
    }
    const int keepId = m_libraryCombo->currentData().toInt() > 0
        ? m_libraryCombo->currentData().toInt()
        : m_profile.defaultLibraryId;
    m_libraryCombo->clear();
    for (const RemoteLibrary& l : libs) {
        m_libraryCombo->addItem(QStringLiteral("[%1] %2").arg(l.id).arg(l.name), l.id);
    }
    const int idx = m_libraryCombo->findData(keepId);
    if (idx >= 0) m_libraryCombo->setCurrentIndex(idx);
    statusBar()->showMessage(QStringLiteral("Đã tải %1 thư viện từ %2").arg(libs.size()).arg(m_profile.serverUrl));
}

void MainWindow::applyWatcherConfig() {
    const QStringList current = m_watcher.directories();
    if (!current.isEmpty()) {
        m_watcher.removePaths(current);
    }
    if (m_authenticated && m_profile.watchEnabled && !m_profile.watchFolder.isEmpty() && QDir(m_profile.watchFolder).exists()) {
        m_watcher.addPath(m_profile.watchFolder);
        appendLog(QStringLiteral("Đang theo dõi thư mục: %1").arg(m_profile.watchFolder));
    }
    if (m_tray) {
        m_tray->setWatchChecked(m_profile.watchEnabled);
    }
}

void MainWindow::onWatchTriggered() {
    if (!m_authenticated || !m_profile.watchEnabled || m_profile.watchFolder.isEmpty()) return;
    QDir root(m_profile.watchFolder);
    const QFileInfoList entries = root.entryInfoList(QDir::Dirs | QDir::Files | QDir::NoDotAndDotDot);
    for (const QFileInfo& fi : entries) {
        enqueuePath(fi.absoluteFilePath());
    }
    if (!m_uploading && m_libraryCombo->currentData().toInt() > 0) {
        startQueue();
    }
}

void MainWindow::dragEnterEvent(QDragEnterEvent* event) {
    if (!m_authenticated) return;
    if (event->mimeData()->hasUrls()) {
        event->acceptProposedAction();
        m_dropZone->setProperty("dragActive", true);
        m_dropZone->style()->unpolish(m_dropZone);
        m_dropZone->style()->polish(m_dropZone);
    }
}

void MainWindow::dragLeaveEvent(QDragLeaveEvent*) {
    m_dropZone->setProperty("dragActive", false);
    m_dropZone->style()->unpolish(m_dropZone);
    m_dropZone->style()->polish(m_dropZone);
}

void MainWindow::dropEvent(QDropEvent* event) {
    m_dropZone->setProperty("dragActive", false);
    m_dropZone->style()->unpolish(m_dropZone);
    m_dropZone->style()->polish(m_dropZone);
    if (!m_authenticated) return;

    for (const QUrl& url : event->mimeData()->urls()) {
        if (url.isLocalFile()) {
            enqueuePath(url.toLocalFile());
        }
    }
    event->acceptProposedAction();
}

void MainWindow::closeEvent(QCloseEvent* event) {
    if (!m_forceQuit && m_authenticated && m_tray && m_tray->isAvailable()) {
        hide();
        m_tray->showMessage(QStringLiteral("Comi Read Client"), QStringLiteral("Đang chạy nền trong khay hệ thống."));
        event->ignore();
        return;
    }
    QMainWindow::closeEvent(event);
}

void MainWindow::addFilesDialog() {
    const QStringList files = QFileDialog::getOpenFileNames(
        this,
        QStringLiteral("Chọn file truyện"),
        QString(),
        QStringLiteral("Truyện (*.cbz *.zip *.epub *.pdf)"));
    for (const QString& f : files) enqueuePath(f);
}

void MainWindow::addFolderDialog() {
    const QString dir = QFileDialog::getExistingDirectory(this, QStringLiteral("Chọn thư mục truyện"));
    if (!dir.isEmpty()) enqueuePath(dir);
}

void MainWindow::enqueuePath(const QString& inputPath) {
    QString err;
    const QList<PreparedChapter> chapters = inspectInputPath(inputPath, {}, &err);
    if (chapters.isEmpty()) {
        appendLog(QStringLiteral("Bỏ qua '%1': %2").arg(inputPath, err));
        return;
    }

    const int libId = m_libraryCombo->currentData().toInt();
    for (const PreparedChapter& ch : chapters) {
        bool exists = false;
        for (const QueueItem& qi : m_queue) {
            if (!qi.done && qi.chapter.outputFileName == ch.outputFileName && qi.chapter.seriesName == ch.seriesName) {
                exists = true;
                break;
            }
        }
        if (exists) continue;

        const int row = m_table->rowCount();
        m_table->insertRow(row);
        m_table->setItem(row, 0, new QTableWidgetItem(ch.seriesName));
        m_table->setItem(row, 1, new QTableWidgetItem(ch.outputFileName));
        m_table->setItem(row, 2, new QTableWidgetItem(
            ch.needsPacking()
                ? QStringLiteral("%1 (%2 trang)").arg(inputModeToString(ch.detectedMode)).arg(ch.pages.size())
                : QStringLiteral("archive")));
        auto* bar = new QProgressBar(m_table);
        bar->setRange(0, 100);
        bar->setValue(0);
        m_table->setCellWidget(row, 3, bar);
        m_table->setItem(row, 4, new QTableWidgetItem(QStringLiteral("Chờ")));

        QueueItem item;
        item.chapter = ch;
        item.libraryId = libId;
        item.overwrite = m_overwriteCheck->isChecked();
        item.row = row;
        m_queue.append(item);
    }
    appendLog(QStringLiteral("Đã thêm %1 mục từ %2").arg(chapters.size()).arg(inputPath));
}

void MainWindow::setRowStatus(int row, const QString& text, int pct) {
    if (row < 0 || row >= m_table->rowCount()) return;
    if (auto* it = m_table->item(row, 4)) it->setText(text);
    if (auto* bar = qobject_cast<QProgressBar*>(m_table->cellWidget(row, 3))) {
        if (pct >= 0) bar->setValue(qBound(0, pct, 100));
    }
}

void MainWindow::startQueue() {
    if (!m_authenticated || m_uploading) return;
    if (m_libraryCombo->currentData().toInt() <= 0) {
        QMessageBox::warning(this, QStringLiteral("Thiếu Library"), QStringLiteral("Vui lòng bấm Làm mới và chọn Library đích trước khi upload."));
        return;
    }
    const int libId = m_libraryCombo->currentData().toInt();
    for (QueueItem& qi : m_queue) {
        if (!qi.done && !qi.failed) {
            qi.libraryId = libId;
            qi.overwrite = m_overwriteCheck->isChecked();
        }
    }
    m_cancelFlag.store(false);
    runNextQueueItem();
}

void MainWindow::retryFailed() {
    for (QueueItem& qi : m_queue) {
        if (qi.failed) {
            qi.failed = false;
            qi.done = false;
            setRowStatus(qi.row, QStringLiteral("Chờ"), 0);
        }
    }
    startQueue();
}

void MainWindow::cancelCurrent() {
    m_cancelFlag.store(true);
    appendLog(QStringLiteral("Đã gửi yêu cầu hủy..."));
}

void MainWindow::clearCompleted() {
    for (int i = m_queue.size() - 1; i >= 0; --i) {
        if (m_queue[i].done) {
            m_table->removeRow(m_queue[i].row);
            m_queue.removeAt(i);
        }
    }
    for (int i = 0; i < m_queue.size(); ++i) {
        m_queue[i].row = i;
    }
}

void MainWindow::runNextQueueItem() {
    int idx = -1;
    for (int i = 0; i < m_queue.size(); ++i) {
        if (!m_queue[i].done && !m_queue[i].failed) {
            idx = i;
            break;
        }
    }
    if (idx < 0) {
        m_uploading = false;
        statusBar()->showMessage(QStringLiteral("Hoàn tất hàng đợi."));
        return;
    }

    m_uploading = true;
    const PreparedChapter ch = m_queue[idx].chapter;
    const int row = m_queue[idx].row;
    const int libId = m_queue[idx].libraryId;
    const bool overwrite = m_queue[idx].overwrite;
    const QString serverUrl = m_profile.serverUrl;
    const ResolvedAuth auth = ConfigStore::resolveAuth(m_profile);
    const int chunkMb = m_profile.chunkSizeMb;

    setRowStatus(row, QStringLiteral("Đang chuẩn bị..."), 2);
    statusBar()->showMessage(QStringLiteral("Đang upload %1...").arg(ch.outputFileName));

    QThread* worker = QThread::create([this, idx, row, ch, libId, overwrite, serverUrl, auth, chunkMb]() {
        IngestClient client(serverUrl, auth);
        client.setTokenRefreshCallback([this](const TokenRefreshUpdate& upd) {
            QMetaObject::invokeMethod(this, [this, upd]() {
                m_profile.accessToken = upd.accessToken;
                m_profile.refreshToken = upd.refreshToken;
                m_profile.accessTokenExpiresAt = upd.accessTokenExpiresAt;
                if (!upd.expiresAtUtc.isEmpty()) m_profile.expiresAtUtc = upd.expiresAtUtc;
                ConfigStore::save(m_profile);
            }, Qt::QueuedConnection);
        });
        UploadOptions uOpts;
        uOpts.libraryId = libId;
        uOpts.overwrite = overwrite;
        uOpts.chunkSizeMb = chunkMb;
        uOpts.waitForScan = true;

        const UploadResult res = client.uploadPreparedChapter(
            ch,
            uOpts,
            [this, row](const QString& stage, qint64 sent, qint64 total, int cIdx, int cTotal) {
                int pct = total > 0 ? static_cast<int>((sent * 95) / total) : 5;
                QString label = stage;
                if (stage == QLatin1String("uploading") && cTotal > 0) {
                    label = QStringLiteral("Chunk %1/%2").arg(cIdx).arg(cTotal);
                } else if (stage == QLatin1String("packing")) {
                    label = QStringLiteral("Đang đóng gói CBZ");
                    pct = 10;
                } else if (stage == QLatin1String("validating")) {
                    label = QStringLiteral("Đang kiểm tra");
                    pct = 96;
                } else if (stage == QLatin1String("scanning")) {
                    label = QStringLiteral("Đang quét thư viện");
                    pct = 98;
                }
                QMetaObject::invokeMethod(this, [this, row, label, pct]() {
                    setRowStatus(row, label, pct);
                }, Qt::QueuedConnection);
            },
            [this]() { return m_cancelFlag.load(); });

        QMetaObject::invokeMethod(this, [this, idx, row, ch, res]() {
            if (idx < m_queue.size()) {
                if (res.ok) {
                    m_queue[idx].done = true;
                    setRowStatus(row, res.duplicate ? QStringLiteral("Trùng (bỏ qua)") : QStringLiteral("Hoàn tất"), 100);
                    appendLog(QStringLiteral("OK [%1] %2 -> %3").arg(res.status, ch.outputFileName, res.finalPath));
                    if (m_tray) m_tray->showMessage(QStringLiteral("Upload hoàn tất"), ch.outputFileName);
                } else {
                    m_queue[idx].failed = true;
                    setRowStatus(row, QStringLiteral("Lỗi: %1").arg(res.errorMessage.left(40)), 0);
                    appendLog(QStringLiteral("LỖI %1: %2").arg(ch.outputFileName, res.errorMessage));
                    if (m_tray) m_tray->showMessage(QStringLiteral("Upload lỗi"), ch.outputFileName + QStringLiteral(": ") + res.errorMessage, true);
                }
            }
            if (!m_cancelFlag.load()) {
                runNextQueueItem();
            } else {
                m_uploading = false;
                statusBar()->showMessage(QStringLiteral("Đã dừng hàng đợi."));
            }
        }, Qt::QueuedConnection);
    });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    worker->start();
}

} // namespace comiread
