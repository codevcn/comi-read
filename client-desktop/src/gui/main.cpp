#include <QApplication>
#include <QFile>
#include <QIcon>

#include "gui/main_window.hpp"

int main(int argc, char* argv[]) {
    QApplication app(argc, argv);
    QApplication::setApplicationName(QStringLiteral("Comi Read Client"));
    QApplication::setApplicationVersion(QStringLiteral(COMIREAD_CLIENT_VERSION));
    QApplication::setQuitOnLastWindowClosed(false);
    app.setWindowIcon(QIcon(QStringLiteral(":/resources/app-icon.png")));

    QFile qss(QStringLiteral(":/resources/comi-read-dark.qss"));
    if (qss.open(QIODevice::ReadOnly)) {
        app.setStyleSheet(QString::fromUtf8(qss.readAll()));
    }

    comiread::MainWindow win;
    win.show();
    return app.exec();
}
