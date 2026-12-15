#!/usr/bin/env python3
"""
AKSHARA - PDF Reader with Text-to-Speech
Main application entry point.
"""

import sys
import os

# Add src to path for imports
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def _log_without_console():
    """Started without a console (pythonw, a shortcut, a windowed build),
    sys.stdout and sys.stderr are None and Kokoro crashes on import when it
    adds a log sink on sys.stderr. Send both to akshara.log next to the database."""
    if sys.stdout is not None and sys.stderr is not None:
        return
    from src.db import default_db_path

    log_path = default_db_path().parent / "akshara.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log = open(log_path, "a", encoding="utf-8", buffering=1)  # line-buffered; open until exit
    sys.stdout = sys.stdout or log
    sys.stderr = sys.stderr or log


_log_without_console()

# Must match APP_ID in install-windows.ps1: Windows then groups the running
# window with the Start menu or taskbar shortcut, rather than with Python.
APP_ID = "Akshara.Reader"
if sys.platform == "win32":
    import ctypes

    ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_ID)

from PyQt6.QtWidgets import QApplication
from PyQt6.QtCore import Qt
from PyQt6.QtGui import QFont, QIcon

from src.main_window import MainWindow
from src.splash_screen import SplashController


def main():
    """Main application entry point."""
    # Enable high DPI scaling
    QApplication.setHighDpiScaleFactorRoundingPolicy(
        Qt.HighDpiScaleFactorRoundingPolicy.PassThrough
    )
    
    # Create application
    app = QApplication(sys.argv)
    app.setApplicationName("AKSHARA")
    app.setApplicationDisplayName("AKSHARA - PDF Reader")
    app.setOrganizationName("AKSHARA")
    app.setWindowIcon(QIcon(os.path.join(os.path.dirname(os.path.abspath(__file__)), "resources", "icons", "akshara.ico")))

    # Set default font - classical serif
    font = QFont("Georgia", 10)
    font.setStyleHint(QFont.StyleHint.Serif)
    app.setFont(font)
    
    # Create main window (hidden initially)
    window = MainWindow()
    
    # Handle command line arguments (open PDF directly)
    if len(sys.argv) > 1:
        pdf_path = sys.argv[1]
        if os.path.isfile(pdf_path) and pdf_path.lower().endswith('.pdf'):
            window._load_pdf(pdf_path)
    
    # Show splash screen with matching theme, then reveal main window
    splash_controller = SplashController(window, dark_mode=window._dark_mode)
    splash_controller.start()
    
    # Run application
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
