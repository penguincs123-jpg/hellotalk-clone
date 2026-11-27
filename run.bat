@echo off
title HelloTalk Clone Server
cd /d "%~dp0"
echo Starting HelloTalk Clone on http://localhost:8080 ...
python server.py
pause
