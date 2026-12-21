@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist "venv\Scripts\python.exe" (
    "venv\Scripts\python.exe" run_local.py
) else if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" run_local.py
) else if exist "backend\.venv\Scripts\python.exe" (
    "backend\.venv\Scripts\python.exe" run_local.py
) else (
    python run_local.py
)
pause
