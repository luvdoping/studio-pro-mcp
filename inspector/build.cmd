@echo off
setlocal
cd /d "%~dp0"
if not defined VST3_SDK exit /b 2
if not defined VSCMD_VER call "%ProgramFiles(x86)%\Microsoft Visual Studio\2022\BuildTools\Common7\Tools\VsDevCmd.bat" -arch=x64 -host_arch=x64 || exit /b 1
cmake -S . "-DVST3_SDK=%VST3_SDK%" -B build/x64 -G Ninja -DCMAKE_TRY_COMPILE_CONFIGURATION=Release -DCMAKE_BUILD_TYPE=Release || exit /b 1
cmake --build build/x64 --parallel 6 --target validator inspector McpAudioAnalyzer InspectorTests AnalyzerFixture || exit /b 1
ctest --test-dir build/x64 --output-on-failure || exit /b 1
build\x64\bin\validator.exe "build\x64\VST3\Release\MCP Audio Inspector.vst3"
