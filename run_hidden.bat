@echo off
cd /d "%~dp0"
if not exist data mkdir data
python -m uvicorn server:app --host 127.0.0.1 --port 8766 >> data\server.log 2>&1
