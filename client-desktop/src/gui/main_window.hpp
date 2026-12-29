#pragma once

#include <QFileSystemWatcher>
#include <QList>
#include <QMainWindow>
#include <QTimer>
#include <atomic>

#include "core/models.hpp"

class QCheckBox;
class QComboBox;
class QFrame;
class QLabel;
class QLineEdit;
class QPlainTextEdit;
class QProgressBar;
class QPushButton;
class QStackedWidget;
class QTableWidget;

namespace comiread {

class TrayController;

struct QueueItem {
    PreparedChapter chapter;
    int libraryId = 0;
    bool overwrite = false;
    int row = -1;
    QString state = QStringLiteral("Chờ");
    bool done = false;
    bool failed = false;
};

class MainWindow : public QMainWindow {
    Q_OBJECT
public:
    explicit MainWindow(QWidget* parent = nullptr);
    ~MainWindow() override;

    void forceQuit();

protected:
    void dragEnterEvent(QDragEnterEvent* event) override;
    void dragLeaveEvent(QDragLeaveEvent* event) override;
    void dropEvent(QDropEvent* event) override;
    void closeEvent(QCloseEvent* event) override;

private slots:
    void startBrowserLogin();
    void cancelBrowserLogin();
    void performLogout();
    void openSettings();
    void refreshLibraries();
    void addFilesDialog();
    void addFolderDialog();
    void startQueue();
    void cancelCurrent();
    void clearCompleted();
    void retryFailed();
    void onWatchTriggered();

private:
    void setupUi();
    QWidget* buildLoginPage();
    QWidget* buildWorkspacePage();
    void showLoginGate(const QString& message = {});
    void showWorkspace();
    void verifySavedSession();
    void applyWatcherConfig();
    void enqueuePath(const QString& inputPath);
    void runNextQueueItem();
    void appendLog(const QString& line);
    void setRowStatus(int row, const QString& text, int pct);

    ClientProfile m_profile;
    QList<QueueItem> m_queue;
    bool m_uploading = false;
    bool m_forceQuit = false;
    bool m_authenticated = false;
    std::atomic_bool m_cancelFlag{false};
    std::atomic_bool m_loginCancelFlag{false};

    QStackedWidget* m_stack = nullptr;
    // Login Gate widgets
    QLineEdit* m_loginServerEdit = nullptr;
    QPushButton* m_loginBtn = nullptr;
    QPushButton* m_loginCancelBtn = nullptr;
    QLabel* m_loginStatusLabel = nullptr;

    // Workspace widgets
    QFrame* m_dropZone = nullptr;
    QComboBox* m_libraryCombo = nullptr;
    QCheckBox* m_overwriteCheck = nullptr;
    QTableWidget* m_table = nullptr;
    QPlainTextEdit* m_logView = nullptr;
    QLabel* m_serverBadge = nullptr;
    QLabel* m_userBadge = nullptr;
    TrayController* m_tray = nullptr;
    QFileSystemWatcher m_watcher;
    QTimer m_watchDebounce;
};

} // namespace comiread
