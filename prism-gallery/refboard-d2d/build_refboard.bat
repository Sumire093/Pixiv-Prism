@echo off
node "%~dp0..\..\scripts\build-refboard.cjs"
exit /b %errorlevel%
