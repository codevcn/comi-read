#include "gui/main_window.hpp"

#include <QApplication>
#include <QCheckBox>
#include <QCloseEvent>
#include <QComboBox>
#include <QDateTime>
#include <QDesktopServices>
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
#include <QUrl>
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

    // Silent background update check (respects 24h cache)
    QTimer::singleShot(1500, this, [this]() {
        startUpdateCheck(false);
    });
}

MainWindow::~MainWindow() {
    m_cancelFlag.store(true);
    m_loginCancelFlag.store(true);
    m_updateCancelFlag.store(true);
}

void MainWindow::forceQuit() {
    m_forceQuit = true;
    m_cancelFlag.store(true);
    m_loginCancelFlag.store(true);
    m_updateCancelFlag.store(true);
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

    m_checkUpdateBtn = new QPushButton(QStringLiteral("Kiểm tra cập nhật"), this);
    m_checkUpdateBtn->setObjectName(QStringLiteral("statusActionBtn"));
    m_checkUpdateBtn->setFlat(true);
    m_checkUpdateBtn->setCursor(Qt::PointingHandCursor);
    connect(m_checkUpdateBtn, &QPushButton::clicked, this, &MainWindow::checkForUpdatesManual);
    statusBar()->addPermanentWidget(m_checkUpdateBtn);

    m_statusUpdateBadge = new QPushButton(QString(), this);
    m_statusUpdateBadge->setObjectName(QStringLiteral("statusUpdateBadge"));
    m_statusUpdateBadge->setFlat(true);
    m_statusUpdateBadge->setCursor(Qt::PointingHandCursor);
    m_statusUpdateBadge->setVisible(false);
    connect(m_statusUpdateBadge, &QPushButton::clicked, this, &MainWindow::showUpdateDetails);
    statusBar()->addPermanentWidget(m_statusUpdateBadge);

    auto* versionLabel = new QLabel(QStringLiteral("v%1").arg(QApplication::applicationVersion()), this);
    versionLabel->setObjectName(QStringLiteral("versionLabel"));
    versionLabel->setToolTip(QStringLiteral("Phiên bản Comi Read Client đang chạy"));
    statusBar()->addPermanentWidget(versionLabel);
    statusBar()->showMessage(QStringLiteral("Chưa đăng nhập"));
}

QFrame* MainWindow::buildUpdateBanner(
    QWidget* parent,
    int fixedWidth,
    QLabel*& outLabel,
    QPushButton*& outDetailsBtn,
    QPushButton*& outInstallBtn,
    QProgressBar*& outProgress,
    QPushButton*& outCancelBtn) {
    auto* banner = new QFrame(parent);
    banner->setObjectName(QStringLiteral("updateBanner"));
    if (fixedWidth > 0) {
        banner->setFixedWidth(fixedWidth);
    }
    banner->setVisible(false);

    auto* vLayout = new QVBoxLayout(banner);
    vLayout->setContentsMargins(14, 10, 14, 10);
    vLayout->setSpacing(8);

    auto* topRow = new QHBoxLayout();
    topRow->setSpacing(8);
    outLabel = new QLabel(QString(), banner);
    outLabel->setWordWrap(true);
    outLabel->setStyleSheet(QStringLiteral("background: transparent; color: #efefef; font-weight: 500;"));
    outDetailsBtn = new QPushButton(QStringLiteral("Chi tiết"), banner);
    outInstallBtn = new QPushButton(QStringLiteral("Cập nhật ngay"), banner);
    outInstallBtn->setObjectName(QStringLiteral("primaryButton"));
    connect(outDetailsBtn, &QPushButton::clicked, this, &MainWindow::showUpdateDetails);
    connect(outInstallBtn, &QPushButton::clicked, this, &MainWindow::startUpdateInstall);
    topRow->addWidget(outLabel, 1);
    topRow->addWidget(outDetailsBtn);
    topRow->addWidget(outInstallBtn);
    vLayout->addLayout(topRow);

    auto* progressRow = new QHBoxLayout();
    progressRow->setSpacing(8);
    outProgress = new QProgressBar(banner);
    outProgress->setRange(0, 100);
    outProgress->setValue(0);
    outProgress->setVisible(false);
    outCancelBtn = new QPushButton(QStringLiteral("Hủy tải"), banner);
    outCancelBtn->setVisible(false);
    connect(outCancelBtn, &QPushButton::clicked, this, &MainWindow::cancelUpdateDownload);
    progressRow->addWidget(outProgress, 1);
    progressRow->addWidget(outCancelBtn);
    vLayout->addLayout(progressRow);

    return banner;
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
    m_loginUpdateBanner = buildUpdateBanner(
        page,
        440,
        m_loginUpdateLabel,
        m_loginUpdateDetailsBtn,
        m_loginUpdateInstallBtn,
        m_loginUpdateProgress,
        m_loginUpdateCancelBtn);
    outer->addSpacing(12);
    outer->addWidget(m_loginUpdateBanner, 0, Qt::AlignHCenter);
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

    m_wsUpdateBanner = buildUpdateBanner(
        central,
        0,
        m_wsUpdateLabel,
        m_wsUpdateDetailsBtn,
        m_wsUpdateInstallBtn,
        m_wsUpdateProgress,
        m_wsUpdateCancelBtn);
    root->addWidget(m_wsUpdateBanner);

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

void MainWindow::checkForUpdatesManual() {
    startUpdateCheck(true);
}

void MainWindow::startUpdateCheck(bool manual) {
    if (m_checkingUpdate || m_downloadingUpdate) return;
    m_checkingUpdate = true;
    if (m_checkUpdateBtn) {
        m_checkUpdateBtn->setEnabled(false);
        m_checkUpdateBtn->setText(QStringLiteral("Đang kiểm tra..."));
    }
    if (manual) {
        statusBar()->showMessage(QStringLiteral("Đang kiểm tra bản cập nhật mới từ GitHub..."));
    }

    const QString curVersion = QApplication::applicationVersion();
    QThread* worker = QThread::create([this, manual, curVersion]() {
        UpdateCheckOptions opts;
        opts.currentVersion = curVersion;
        opts.noCache = manual;
        opts.cacheTtlSec = 86400; // 24h for silent background check
        const UpdateCheckResult res = AppUpdater::checkForUpdate(opts);

        QMetaObject::invokeMethod(this, [this, manual, res]() {
            m_checkingUpdate = false;
            if (m_checkUpdateBtn) {
                m_checkUpdateBtn->setEnabled(true);
                m_checkUpdateBtn->setText(QStringLiteral("Kiểm tra cập nhật"));
            }

            if (!res.ok) {
                if (manual) {
                    statusBar()->showMessage(QStringLiteral("Không kiểm tra được bản cập nhật."));
                    QMessageBox::warning(
                        this,
                        QStringLiteral("Kiểm tra cập nhật"),
                        QStringLiteral("%1\n\nBạn có thể kiểm tra thủ công tại:\nhttps://github.com/%2/releases")
                            .arg(res.errorMessage, AppUpdater::defaultRepo()));
                }
                return;
            }

            m_latestUpdate = res;
            updateUpdateUi();

            if (res.updateAvailable) {
                statusBar()->showMessage(
                    QStringLiteral("Phát hiện bản cập nhật mới: v%1").arg(res.release.version));
            } else if (manual) {
                statusBar()->showMessage(
                    QStringLiteral("Bạn đang dùng phiên bản mới nhất (v%1).").arg(res.currentVersion));
            }
        }, Qt::QueuedConnection);
    });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    worker->start();
}

void MainWindow::updateUpdateUi() {
    const bool hasUpdate = m_latestUpdate.ok && m_latestUpdate.updateAvailable && m_latestUpdate.release.valid;
    const bool showBanner = hasUpdate || m_downloadingUpdate;
    const QString sizeMb = QString::number(
        static_cast<double>(m_latestUpdate.release.asset.sizeBytes) / (1024.0 * 1024.0), 'f', 1);
    const QString text = hasUpdate
        ? QStringLiteral("Có bản mới v%1 (%2 MB)").arg(m_latestUpdate.release.version, sizeMb)
        : QString();

    if (m_statusUpdateBadge) {
        m_statusUpdateBadge->setVisible(hasUpdate);
        if (hasUpdate) {
            m_statusUpdateBadge->setText(QStringLiteral("• Có v%1").arg(m_latestUpdate.release.version));
            m_statusUpdateBadge->setToolTip(QStringLiteral("Nhấn để xem chi tiết và cập nhật"));
        }
    }

    auto syncBanner = [&](QFrame* banner, QLabel* label, QPushButton* detailsBtn, QPushButton* installBtn, QProgressBar* progress, QPushButton* cancelBtn) {
        if (!banner) return;
        banner->setVisible(showBanner);
        if (label && !m_downloadingUpdate) label->setText(text);
        if (detailsBtn) detailsBtn->setVisible(hasUpdate && !m_downloadingUpdate);
        if (installBtn) {
            installBtn->setVisible(hasUpdate);
            installBtn->setEnabled(!m_downloadingUpdate);
            installBtn->setText(m_downloadingUpdate ? QStringLiteral("Đang tải...") : QStringLiteral("Cập nhật ngay"));
        }
        if (progress) progress->setVisible(m_downloadingUpdate);
        if (cancelBtn) cancelBtn->setVisible(m_downloadingUpdate);
    };

    syncBanner(
        m_loginUpdateBanner,
        m_loginUpdateLabel,
        m_loginUpdateDetailsBtn,
        m_loginUpdateInstallBtn,
        m_loginUpdateProgress,
        m_loginUpdateCancelBtn);
    syncBanner(
        m_wsUpdateBanner,
        m_wsUpdateLabel,
        m_wsUpdateDetailsBtn,
        m_wsUpdateInstallBtn,
        m_wsUpdateProgress,
        m_wsUpdateCancelBtn);
}

void MainWindow::showUpdateDetails() {
    if (!m_latestUpdate.ok || !m_latestUpdate.updateAvailable || !m_latestUpdate.release.valid) {
        checkForUpdatesManual();
        return;
    }

    const UpdateReleaseInfo& rel = m_latestUpdate.release;
    const QString sizeMb = QString::number(
        static_cast<double>(rel.asset.sizeBytes) / (1024.0 * 1024.0), 'f', 2);
    const QString shortSha = rel.asset.sha256.left(16) + QStringLiteral("...");
    const QString notes = rel.body.trimmed().isEmpty()
        ? QStringLiteral("(Không có ghi chú phát hành)")
        : rel.body.left(900);

    QMessageBox box(this);
    box.setWindowTitle(QStringLiteral("Cập nhật Comi Read Client"));
    box.setIcon(QMessageBox::Information);
    box.setText(QStringLiteral("Phiên bản mới: v%1 (hiện tại: v%2)").arg(rel.version, m_latestUpdate.currentVersion));
    box.setInformativeText(
        QStringLiteral("Tệp cài: %1 (%2 MB)\nSHA-256: %3\nChế độ cài: %4\n\n%5")
            .arg(rel.asset.name, sizeMb, shortSha, m_latestUpdate.env.installMode, notes));

    QPushButton* updateBtn = box.addButton(QStringLiteral("Cập nhật ngay"), QMessageBox::AcceptRole);
    QPushButton* openWebBtn = box.addButton(QStringLiteral("Mở GitHub Releases"), QMessageBox::ActionRole);
    box.addButton(QStringLiteral("Để sau"), QMessageBox::RejectRole);
    box.exec();

    if (box.clickedButton() == updateBtn) {
        startUpdateInstall();
    } else if (box.clickedButton() == openWebBtn && !rel.releaseUrl.isEmpty()) {
        QDesktopServices::openUrl(QUrl(rel.releaseUrl));
    }
}

void MainWindow::cancelUpdateDownload() {
    m_updateCancelFlag.store(true);
    statusBar()->showMessage(QStringLiteral("Đang hủy tải bản cập nhật..."));
}

void MainWindow::startUpdateInstall() {
    if (m_downloadingUpdate) return;
    if (!m_latestUpdate.ok || !m_latestUpdate.updateAvailable || !m_latestUpdate.release.valid) {
        checkForUpdatesManual();
        return;
    }

    if (m_uploading) {
        const auto ans = QMessageBox::question(
            this,
            QStringLiteral("Đang có tác vụ upload"),
            QStringLiteral("Quá trình cập nhật sẽ đóng ứng dụng và dừng các tác vụ upload đang chạy. Bạn vẫn muốn tiếp tục?"),
            QMessageBox::Yes | QMessageBox::No,
            QMessageBox::No);
        if (ans != QMessageBox::Yes) return;
    }

    const UpdateReleaseInfo rel = m_latestUpdate.release;
    const InstallEnvInfo env = AppUpdater::detectInstallEnv();
    m_latestUpdate.env = env;

    m_downloadingUpdate = true;
    m_updateCancelFlag.store(false);
    if (m_checkUpdateBtn) m_checkUpdateBtn->setEnabled(false);
    updateUpdateUi();
    if (m_loginUpdateProgress) m_loginUpdateProgress->setValue(0);
    if (m_wsUpdateProgress) m_wsUpdateProgress->setValue(0);
    if (m_loginUpdateLabel) m_loginUpdateLabel->setText(QStringLiteral("Đang tải v%1...").arg(rel.version));
    if (m_wsUpdateLabel) m_wsUpdateLabel->setText(QStringLiteral("Đang tải v%1...").arg(rel.version));
    statusBar()->showMessage(QStringLiteral("Đang tải bộ cài v%1...").arg(rel.version));

    QThread* worker = QThread::create([this, rel, env]() {
        const QString dlDir = AppUpdater::defaultDownloadDir();
        const UpdateDownloadResult dl = AppUpdater::downloadAndVerify(
            rel,
            dlDir,
            [this, rel](qint64 received, qint64 total) {
                const int pct = total > 0 ? static_cast<int>((received * 100) / total) : 0;
                const QString mbRecv = QString::number(static_cast<double>(received) / (1024.0 * 1024.0), 'f', 1);
                const QString mbTot = QString::number(static_cast<double>(total) / (1024.0 * 1024.0), 'f', 1);
                QMetaObject::invokeMethod(this, [this, pct, mbRecv, mbTot, rel]() {
                    if (m_loginUpdateProgress) m_loginUpdateProgress->setValue(pct);
                    if (m_wsUpdateProgress) m_wsUpdateProgress->setValue(pct);
                    const QString txt = (pct >= 100)
                        ? QStringLiteral("Đang xác minh SHA-256 cho v%1...").arg(rel.version)
                        : QStringLiteral("Đang tải v%1 (%2 / %3 MB)...").arg(rel.version, mbRecv, mbTot);
                    if (m_loginUpdateLabel) m_loginUpdateLabel->setText(txt);
                    if (m_wsUpdateLabel) m_wsUpdateLabel->setText(txt);
                }, Qt::QueuedConnection);
            },
            [this]() { return m_updateCancelFlag.load(); });

        if (dl.ok) {
            AppUpdater::cleanupOldInstallers(dlDir, rel.asset.name);
        }

        QMetaObject::invokeMethod(this, [this, rel, env, dl]() {
            m_downloadingUpdate = false;
            if (m_checkUpdateBtn) m_checkUpdateBtn->setEnabled(true);
            updateUpdateUi();

            if (dl.cancelled) {
                statusBar()->showMessage(QStringLiteral("Đã hủy tải bản cập nhật."));
                return;
            }
            if (!dl.ok) {
                statusBar()->showMessage(QStringLiteral("Tải bản cập nhật thất bại."));
                QMessageBox::warning(
                    this,
                    QStringLiteral("Cập nhật thất bại"),
                    QStringLiteral("%1\n\nBạn có thể tải thủ công tại:\n%2").arg(dl.errorMessage, rel.releaseUrl));
                return;
            }

            if (env.installMode != QLatin1String("installed")) {
                statusBar()->showMessage(QStringLiteral("Đã tải xong bộ cài v%1.").arg(rel.version));
                QMessageBox::information(
                    this,
                    QStringLiteral("Đã tải bộ cài v%1").arg(rel.version),
                    QStringLiteral("Bản đang chạy thuộc chế độ '%1' nên không tự cài đè.\n\nĐã tải và xác minh SHA-256 tại:\n%2")
                        .arg(env.installMode, QDir::toNativeSeparators(dl.filePath)));
                return;
            }

            const QStringList args = AppUpdater::buildInstallerArgs(
                env.appDir,
                AppUpdater::updateLogPath(),
                /*silent=*/true,
                /*verySilent=*/false,
                /*relaunchGui=*/true,
                /*closeApps=*/true);
            QString launchErr;
            if (!AppUpdater::launchInstallerDetached(dl.filePath, args, env.needsElevation, nullptr, &launchErr)) {
                statusBar()->showMessage(QStringLiteral("Không khởi chạy được bộ cài cập nhật."));
                QMessageBox::warning(
                    this,
                    QStringLiteral("Cập nhật thất bại"),
                    QStringLiteral("%1\n\nBạn có thể chạy thủ công:\n%2").arg(launchErr, QDir::toNativeSeparators(dl.filePath)));
                return;
            }

            // Must forceQuit (not close) so tray doesn't keep executable/DLL locks alive
            forceQuit();
        }, Qt::QueuedConnection);
    });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    worker->start();
}

} // namespace comiread
