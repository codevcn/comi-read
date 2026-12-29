#pragma once

#include <QObject>
#include <QSystemTrayIcon>

class QAction;
class QMenu;

namespace comiread {

class TrayController : public QObject {
    Q_OBJECT
public:
    explicit TrayController(const QIcon& icon, QObject* parent = nullptr);
    ~TrayController() override;

    void showMessage(const QString& title, const QString& body, bool isError = false);
    void hide();
    bool isAvailable() const;

signals:
    void openWindowRequested();
    void toggleWatchRequested();
    void quitRequested();

public slots:
    void setWatchChecked(bool enabled);

private:
    QSystemTrayIcon* m_tray = nullptr;
    QMenu* m_menu = nullptr;
    QAction* m_watchAction = nullptr;
};

} // namespace comiread
