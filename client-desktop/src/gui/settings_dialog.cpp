#include "gui/settings_dialog.hpp"

#include <QCheckBox>
#include <QComboBox>
#include <QDialogButtonBox>
#include <QFileDialog>
#include <QFormLayout>
#include <QHBoxLayout>
#include <QLabel>
#include <QLineEdit>
#include <QPushButton>
#include <QSpinBox>
#include <QVBoxLayout>

#include "core/config_store.hpp"
#include "core/ingest_client.hpp"

namespace comiread {

SettingsDialog::SettingsDialog(const ClientProfile& profile, QWidget* parent)
    : QDialog(parent)
    , m_profile(profile) {
    setWindowTitle(QStringLiteral("Cài đặt — Comi Read Client"));
    setMinimumWidth(520);

    auto* root = new QVBoxLayout(this);
    auto* form = new QFormLayout();
    form->setSpacing(10);

    m_serverEdit = new QLineEdit(profile.serverUrl, this);
    m_serverEdit->setPlaceholderText(QStringLiteral("https://comiread.yangyry.site"));
    form->addRow(QStringLiteral("Server URL:"), m_serverEdit);

    auto* accountLabel = new QLabel(
        profile.username.isEmpty()
            ? (profile.apiKey.isEmpty() && profile.accessToken.isEmpty()
                ? QStringLiteral("Chưa đăng nhập")
                : QStringLiteral("Đang dùng khóa dịch vụ"))
            : QStringLiteral("%1 (%2, lưu trong %3)")
                .arg(profile.username, profile.authMode.toUpper(), ConfigStore::credentialStoreName()),
        this);
    accountLabel->setObjectName(QStringLiteral("subtleText"));
    form->addRow(QStringLiteral("Tài khoản hiện tại:"), accountLabel);

    m_libraryCombo = new QComboBox(this);
    if (profile.defaultLibraryId > 0) {
        m_libraryCombo->addItem(QStringLiteral("Library #%1 (chưa làm mới)").arg(profile.defaultLibraryId), profile.defaultLibraryId);
    } else {
        m_libraryCombo->addItem(QStringLiteral("— Bấm Kiểm tra kết nối để tải danh sách —"), 0);
    }
    form->addRow(QStringLiteral("Thư viện mặc định:"), m_libraryCombo);

    m_chunkSpin = new QSpinBox(this);
    m_chunkSpin->setRange(1, 25);
    m_chunkSpin->setValue(qBound(1, profile.chunkSizeMb, 25));
    m_chunkSpin->setSuffix(QStringLiteral(" MiB"));
    form->addRow(QStringLiteral("Kích thước chunk:"), m_chunkSpin);

    auto* watchRow = new QHBoxLayout();
    m_watchEdit = new QLineEdit(profile.watchFolder, this);
    auto* browseBtn = new QPushButton(QStringLiteral("Chọn..."), this);
    connect(browseBtn, &QPushButton::clicked, this, &SettingsDialog::browseWatchFolder);
    watchRow->addWidget(m_watchEdit);
    watchRow->addWidget(browseBtn);
    form->addRow(QStringLiteral("Thư mục auto-watch:"), watchRow);

    m_watchCheck = new QCheckBox(QStringLiteral("Tự động quét & upload khi phát hiện chapter mới trong thư mục trên"), this);
    m_watchCheck->setChecked(profile.watchEnabled);
    form->addRow(QString(), m_watchCheck);

    root->addLayout(form);

    auto* testRow = new QHBoxLayout();
    auto* testBtn = new QPushButton(QStringLiteral("Kiểm tra kết nối & Tải Libraries"), this);
    connect(testBtn, &QPushButton::clicked, this, &SettingsDialog::testConnection);
    m_statusLabel = new QLabel(QString(), this);
    m_statusLabel->setObjectName(QStringLiteral("subtleText"));
    m_statusLabel->setWordWrap(true);
    testRow->addWidget(testBtn);
    testRow->addWidget(m_statusLabel, 1);
    root->addLayout(testRow);

    auto* buttons = new QDialogButtonBox(QDialogButtonBox::Save | QDialogButtonBox::Cancel, this);
    connect(buttons, &QDialogButtonBox::accepted, this, &QDialog::accept);
    connect(buttons, &QDialogButtonBox::rejected, this, &QDialog::reject);
    root->addWidget(buttons);
}

void SettingsDialog::browseWatchFolder() {
    const QString dir = QFileDialog::getExistingDirectory(this, QStringLiteral("Chọn thư mục theo dõi"), m_watchEdit->text());
    if (!dir.isEmpty()) {
        m_watchEdit->setText(dir);
    }
}

void SettingsDialog::testConnection() {
    ClientProfile temp = updatedProfile();
    const ResolvedAuth auth = ConfigStore::resolveAuth(temp);
    QString urlErr;
    if (!isSecureServerUrl(temp.serverUrl, &urlErr)) {
        m_statusLabel->setText(QStringLiteral("Server URL không hợp lệ: %1").arg(urlErr));
        return;
    }

    m_statusLabel->setText(QStringLiteral("Đang kiểm tra..."));
    IngestClient client(temp.serverUrl, auth, this);
    client.setTokenRefreshCallback([this](const TokenRefreshUpdate& upd) {
        m_profile.accessToken = upd.accessToken;
        m_profile.refreshToken = upd.refreshToken;
        m_profile.accessTokenExpiresAt = upd.accessTokenExpiresAt;
        if (!upd.expiresAtUtc.isEmpty()) m_profile.expiresAtUtc = upd.expiresAtUtc;
        ConfigStore::save(m_profile);
    });

    QString err;
    int http = 0;
    const ServerCapabilities cap = client.fetchCapabilities(&err, &http);
    if (http != 200) {
        m_statusLabel->setText(QStringLiteral("Lỗi (%1): %2").arg(http).arg(err));
        return;
    }

    const QList<RemoteLibrary> libs = client.fetchLibraries(&err, &http);
    if (http != 200) {
        m_statusLabel->setText(QStringLiteral("Không tải được Libraries: %1").arg(err));
        return;
    }

    const int prevId = m_libraryCombo->currentData().toInt();
    m_libraryCombo->clear();
    for (const RemoteLibrary& l : libs) {
        m_libraryCombo->addItem(QStringLiteral("[%1] %2").arg(l.id).arg(l.name), l.id);
    }
    const int idx = m_libraryCombo->findData(prevId);
    if (idx >= 0) m_libraryCombo->setCurrentIndex(idx);

    const double freeGb = cap.diskFreeBytes >= 0 ? static_cast<double>(cap.diskFreeBytes) / (1024.0 * 1024.0 * 1024.0) : -1.0;
    m_statusLabel->setText(QStringLiteral("OK v%1 | %2 library | Trống ~%3 GB")
        .arg(cap.version)
        .arg(libs.size())
        .arg(freeGb >= 0 ? QString::number(freeGb, 'f', 1) : QStringLiteral("?")));
}

ClientProfile SettingsDialog::updatedProfile() const {
    ClientProfile p = m_profile;
    p.serverUrl = m_serverEdit->text().trimmed();
    p.defaultLibraryId = m_libraryCombo->currentData().toInt();
    p.chunkSizeMb = m_chunkSpin->value();
    p.watchFolder = m_watchEdit->text().trimmed();
    p.watchEnabled = m_watchCheck->isChecked();
    return p;
}

} // namespace comiread
