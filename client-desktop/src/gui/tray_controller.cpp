#include "gui/tray_controller.hpp"

#include <QAction>
#include <QMenu>

namespace comiread {

TrayController::TrayController(const QIcon& icon, QObject* parent)
    : QObject(parent) {
    if (!QSystemTrayIcon::isSystemTrayAvailable()) {
        return;
    }

    m_menu = new QMenu();
    auto* openAct = m_menu->addAction(QStringLiteral("Mở Comi Read Client"));
    connect(openAct, &QAction::triggered, this, &TrayController::openWindowRequested);

    m_watchAction = m_menu->addAction(QStringLiteral("Bật Auto-Watch Folder"));
    m_watchAction->setCheckable(true);
    connect(m_watchAction, &QAction::triggered, this, &TrayController::toggleWatchRequested);

    m_menu->addSeparator();
    auto* quitAct = m_menu->addAction(QStringLiteral("Thoát hẳn"));
    connect(quitAct, &QAction::triggered, this, &TrayController::quitRequested);

    m_tray = new QSystemTrayIcon(icon, this);
    m_tray->setToolTip(QStringLiteral("Comi Read Client"));
    m_tray->setContextMenu(m_menu);
    connect(m_tray, &QSystemTrayIcon::activated, this, [this](QSystemTrayIcon::ActivationReason reason) {
        if (reason == QSystemTrayIcon::DoubleClick || reason == QSystemTrayIcon::Trigger) {
            emit openWindowRequested();
        }
    });
    m_tray->show();
}

TrayController::~TrayController() {
    hide();
    delete m_menu;
    m_menu = nullptr;
}

bool TrayController::isAvailable() const {
    return m_tray != nullptr;
}

void TrayController::hide() {
    if (m_tray) {
        m_tray->hide();
    }
}

void TrayController::showMessage(const QString& title, const QString& body, bool isError) {
    if (!m_tray) return;
    m_tray->showMessage(title, body, isError ? QSystemTrayIcon::Warning : QSystemTrayIcon::Information, 4000);
}

void TrayController::setWatchChecked(bool enabled) {
    if (m_watchAction) {
        m_watchAction->setChecked(enabled);
    }
}

} // namespace comiread
