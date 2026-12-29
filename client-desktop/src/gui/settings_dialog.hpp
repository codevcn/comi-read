#pragma once

#include <QDialog>
#include "core/models.hpp"

class QCheckBox;
class QComboBox;
class QLabel;
class QLineEdit;
class QSpinBox;

namespace comiread {

class SettingsDialog : public QDialog {
    Q_OBJECT
public:
    explicit SettingsDialog(const ClientProfile& profile, QWidget* parent = nullptr);

    ClientProfile updatedProfile() const;

private slots:
    void browseWatchFolder();
    void testConnection();

private:
    ClientProfile m_profile;
    QLineEdit* m_serverEdit = nullptr;
    QComboBox* m_libraryCombo = nullptr;
    QSpinBox* m_chunkSpin = nullptr;
    QLineEdit* m_watchEdit = nullptr;
    QCheckBox* m_watchCheck = nullptr;
    QLabel* m_statusLabel = nullptr;
};

} // namespace comiread
