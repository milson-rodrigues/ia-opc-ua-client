@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
title IaOpcUaClient - Build
cls
cd /d "%~dp0"

:: ===============================================================
:: CORES ANSI
:: ===============================================================
for /f %%a in ('echo prompt $E ^| cmd') do set "ESC=%%a"
set "GREEN=%ESC%[92m"
set "YELLOW=%ESC%[93m"
set "RED=%ESC%[91m"
set "CYAN=%ESC%[96m"
set "RESET=%ESC%[0m"

:: ===============================================================
:: CONFIG
:: ===============================================================
set APP_NAME=IaOpcUaClient
set ROOT=%~dp0
if "%ROOT:~-1%"=="\" set ROOT=%ROOT:~0,-1%

set BUILDDIR=%ROOT%\_build
set PYDIR=%BUILDDIR%\python
set PYEXE=%PYDIR%\python.exe
set SRCDIR=%BUILDDIR%\src
set LOGDIR=%ROOT%\Logs

:: ===============================================================
:: LOG
:: ===============================================================
if not exist "%LOGDIR%" mkdir "%LOGDIR%"
for /f "tokens=2 delims==" %%I in ('wmic os get localdatetime /value 2^>nul') do (
    if not "%%I"=="" set DT=%%I
)
set LOGFILE=%LOGDIR%\%DT:~0,4%-%DT:~4,2%-%DT:~6,2% %DT:~8,2%%DT:~10,2%%DT:~12,2%_Build.txt
:: Macro de data ISO para logs (YYYY-MM-DD da data de inicio do build)
set LOGDATE=%DT:~0,4%-%DT:~4,2%-%DT:~6,2%
(
echo ============================================================
echo  %APP_NAME% - Build Log
echo  Data    : %date% %time%
echo  Maquina : %COMPUTERNAME%
echo  Usuario : %USERNAME%
echo  Raiz    : %ROOT%
echo ============================================================
) > "%LOGFILE%"

:: ===============================================================
:: HEADER
:: ===============================================================
echo.
echo %CYAN%  ============================================================%RESET%
echo %CYAN%    %APP_NAME% - Build%RESET%
echo %CYAN%  ============================================================%RESET%
echo   Log: %LOGFILE%
echo.

:: ===============================================================
:: ETAPA 1/7 - CURL
:: ===============================================================
call :step 1 6 "Verificando curl.exe..."
curl.exe --version >nul 2>&1
if errorlevel 1 ( call :fail "curl.exe nao encontrado. Instale ou atualize o Windows." )
call :ok "curl.exe disponivel"
echo %LOGDATE% %time:~0,8% [INFO ] curl disponivel >> "%LOGFILE%"

:: ===============================================================
:: ETAPA 2/7 - PYTHON (cache ou download)
:: ===============================================================
call :step 2 6 "Verificando Python portavel..."
if not exist "%BUILDDIR%" mkdir "%BUILDDIR%"

:: Se python.exe existe e executa corretamente → usar cache (offline OK)
if exist "%PYEXE%" (
    "%PYEXE%" --version >nul 2>&1
    if not errorlevel 1 (
        "%PYEXE%" -c "import pip" >nul 2>&1
        if not errorlevel 1 (
            call :ok "Python em cache — build offline possivel"
            echo %LOGDATE% %time:~0,8% [INFO ] Python em cache OK >> "%LOGFILE%"
            goto :PACOTES
        )
    )
)

:: Python nao existe em cache — verificar internet antes de tentar download
call :info "Verificando conexao (necessaria para download do Python)..."
curl.exe -s --max-time 8 --head "https://pypi.org" >nul 2>&1
if errorlevel 1 (
    echo.
    echo %RED%  [ERRO] Python nao encontrado em cache E sem conexao com a internet.%RESET%
    echo %RED%  Execute uma vez com internet para baixar o Python portavel.%RESET%
    echo %LOGDATE% %time:~0,8% [ERROR] offline sem cache — Python nao disponivel >> "%LOGFILE%"
    call :fail "Build impossivel: sem Python local e sem internet."
)
call :ok "Conexao disponivel — baixando Python"
echo %LOGDATE% %time:~0,8% [INFO ] conexao disponivel >> "%LOGFILE%"

:INSTALAR_PYTHON
call :info "Baixando Python 3.11.9 embed..."
echo %LOGDATE% %time:~0,8% [INFO ] baixando Python 3.11.9 embed >> "%LOGFILE%"
set PYURL=https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip
set PYDEST=%BUILDDIR%\python_embed.zip

if not exist "%PYDEST%" (
    curl.exe -L --progress-bar -o "%PYDEST%" "%PYURL%" 2>&1
    if errorlevel 1 ( call :fail "Falha ao baixar Python." )
)

:: ===============================================================
:: VALIDACAO SHA-256 DO PYTHON EMBED (T04)
:: ===============================================================
call :info "Validando integridade SHA-256 do Python..."
set PY_SHA256_EXPECTED=009D6BF7E3B2DDCA3D784FA09F90FE54336D5B60F0E0F305C37F400BF83CFD3B
set PY_SHA256_TEMP=%BUILDDIR%\python_sha256.tmp

certutil -hashfile "%PYDEST%" SHA256 > "%PY_SHA256_TEMP%" 2>&1
if errorlevel 1 ( call :fail "Falha ao calcular SHA-256 do Python." )

:: Parse the second line (the actual hash) from certutil output
for /f "skip=1" %%A in ('type "%PY_SHA256_TEMP%"') do (
    if not "%%A"=="" (
        set PY_SHA256_CALCULATED=%%A
        goto :END_SHA256_PARSE
    )
)
:END_SHA256_PARSE
del "%PY_SHA256_TEMP%"

if /i not "%PY_SHA256_CALCULATED%"=="%PY_SHA256_EXPECTED%" (
    echo %RED%  [ERRO] SHA-256 do Python nao corresponde!%RESET%
    echo %RED%  Esperado : %PY_SHA256_EXPECTED%%RESET%
    echo %RED%  Calculado: %PY_SHA256_CALCULATED%%RESET%
    del "%PYDEST%"
    echo %LOGDATE% %time:~0,8% [ERROR] SHA-256 validation failed >> "%LOGFILE%"
    call :fail "SHA-256 validation falhou. Arquivo deletado. Tente novamente."
)
call :ok "SHA-256 validado com sucesso"
echo %LOGDATE% %time:~0,8% [INFO ] SHA-256 validation OK >> "%LOGFILE%"

if not exist "%PYDIR%" mkdir "%PYDIR%"
call :info "Extraindo Python..."
powershell -Command "Expand-Archive -Path '%PYDEST%' -DestinationPath '%PYDIR%' -Force" >> "%LOGFILE%" 2>&1
if errorlevel 1 ( call :fail "Falha ao extrair Python." )
if not exist "%PYEXE%" ( call :fail "python.exe nao encontrado apos extracao — zip corrompido?" )

if not exist "%PYDIR%\Lib\site-packages" mkdir "%PYDIR%\Lib\site-packages"

set PTH_FILE=%PYDIR%\python311._pth
echo python311.zip>  "%PTH_FILE%"
echo .>>             "%PTH_FILE%"
echo import site>>   "%PTH_FILE%"
echo Lib\site-packages>> "%PTH_FILE%"

set GETPIP=%BUILDDIR%\get-pip.py
if not exist "%GETPIP%" (
    call :info "Baixando get-pip.py..."
    curl.exe -L -o "%GETPIP%" "https://bootstrap.pypa.io/get-pip.py" >> "%LOGFILE%" 2>&1
)
"%PYEXE%" "%GETPIP%" >> "%LOGFILE%" 2>&1
if errorlevel 1 ( call :fail "Falha ao instalar pip." )
"%PYEXE%" -c "import pip" >nul 2>&1
if errorlevel 1 ( call :fail "pip instalado mas nao importa — ambiente corrompido." )
call :ok "Python 3.11.9 pronto"
echo %LOGDATE% %time:~0,8% [INFO ] Python 3.11.9 instalado >> "%LOGFILE%"

:: ===============================================================
:: ETAPA 4/7 - PACOTES PYTHON (via requirements.txt)
:: ===============================================================
:PACOTES
call :step 3 6 "Instalando pacotes Python..."
echo %LOGDATE% %time:~0,8% [INFO ] instalando pacotes Python >> "%LOGFILE%"

if not exist "%ROOT%\requirements.txt" (
    echo %RED%  [ERRO] requirements.txt nao encontrado em: %ROOT%\requirements.txt%RESET%
    call :fail "requirements.txt ausente. Verifique a estrutura do projeto."
)

call :info "Instalando dependencias a partir de requirements.txt..."
echo %LOGDATE% %time:~0,8% [INFO ] iniciando pip install -r requirements.txt >> "%LOGFILE%"
"%PYEXE%" -m pip install -r "%ROOT%\requirements.txt" --quiet --disable-pip-version-check >> "%LOGFILE%" 2>&1
if errorlevel 1 (
    echo %RED%  [ERRO] Falha ao instalar dependencias%RESET%
    call :fail "pip install -r requirements.txt falhou. Veja o log acima."
)

call :ok "Todos os pacotes prontos (via requirements.txt)"
echo %LOGDATE% %time:~0,8% [INFO ] pip install -r requirements.txt concluido >> "%LOGFILE%"

:: ===============================================================
:: ETAPA 5/7 - EXE EXISTENTE?
:: ===============================================================
call :step 4 6 "Verificando EXE existente..."
if not exist "%ROOT%\dist\%APP_NAME%.exe" goto :PREP_FONTES

echo.
echo %YELLOW%  [?] EXE ja existe. O que deseja?%RESET%
echo      [1] Usar o existente
echo      [2] Recompilar
echo.
set /p CHOICE="  Escolha [1/2]: "
if "!CHOICE!"=="1" goto :SUCESSO

:: ===============================================================
:: ETAPA 6/7 - PREPARAR CODIGO FONTE
:: ===============================================================
:PREP_FONTES
call :step 5 6 "Preparando codigo fonte..."

taskkill /F /IM "%APP_NAME%.exe" >nul 2>&1
timeout /t 1 /nobreak >nul

if exist "%ROOT%\dist\%APP_NAME%.exe" (
    del /f "%ROOT%\dist\%APP_NAME%.exe" >nul 2>&1
)
if exist "%ROOT%\dist\%APP_NAME%.exe" (
    call :fail "EXE em uso. Feche o programa e tente novamente."
)

if exist "%ROOT%\build" rmdir /s /q "%ROOT%\build"
:: Fix: NÃO apagar dist/ inteiro — pki/ com certificados fica em dist/pki/
:: Apagar apenas o EXE anterior (já foi tentado acima)
:: dist/ é recriada pelo PyInstaller automaticamente

if not exist "%SRCDIR%\opcua_backend\core" mkdir "%SRCDIR%\opcua_backend\core"
if not exist "%SRCDIR%\opcua_backend\api"  mkdir "%SRCDIR%\opcua_backend\api"

:: Copiar arquivos principais — sem else, usar flag MISS
set MISS=0

if exist "%ROOT%\launcher.py" ( copy /Y "%ROOT%\launcher.py" "%SRCDIR%\launcher.py" >nul )
if not exist "%ROOT%\launcher.py" ( echo %RED%  [!] Falta: launcher.py%RESET% & set MISS=1 )

if exist "%ROOT%\app.py" ( copy /Y "%ROOT%\app.py" "%SRCDIR%\app.py" >nul )
if not exist "%ROOT%\app.py" ( echo %RED%  [!] Falta: app.py%RESET% & set MISS=1 )

if exist "%ROOT%\opcua.ico" ( copy /Y "%ROOT%\opcua.ico" "%SRCDIR%\opcua.ico" >nul )

if exist "%ROOT%\opcua_backend\__init__.py" (
    copy /Y "%ROOT%\opcua_backend\__init__.py" "%SRCDIR%\opcua_backend\__init__.py" >nul
)

:: Copiar core — arquivos opcionais (websocket_server pode nao existir)
if exist "%ROOT%\opcua_backend\core\__init__.py" (
    copy /Y "%ROOT%\opcua_backend\core\__init__.py" "%SRCDIR%\opcua_backend\core\__init__.py" >nul
)
if exist "%ROOT%\opcua_backend\core\manager.py" (
    copy /Y "%ROOT%\opcua_backend\core\manager.py" "%SRCDIR%\opcua_backend\core\manager.py" >nul
)
if not exist "%ROOT%\opcua_backend\core\manager.py" (
    echo %RED%  [!] Falta: opcua_backend\core\manager.py%RESET% & set MISS=1
)
if exist "%ROOT%\opcua_backend\core\websocket_server.py" (
    copy /Y "%ROOT%\opcua_backend\core\websocket_server.py" "%SRCDIR%\opcua_backend\core\websocket_server.py" >nul
)

:: Copiar api
if exist "%ROOT%\opcua_backend\api\__init__.py" (
    copy /Y "%ROOT%\opcua_backend\api\__init__.py" "%SRCDIR%\opcua_backend\api\__init__.py" >nul
)
if exist "%ROOT%\opcua_backend\api\routes.py" (
    copy /Y "%ROOT%\opcua_backend\api\routes.py" "%SRCDIR%\opcua_backend\api\routes.py" >nul
)
if not exist "%ROOT%\opcua_backend\api\routes.py" (
    echo %RED%  [!] Falta: opcua_backend\api\routes.py%RESET% & set MISS=1
)

if "%MISS%"=="1" ( call :fail "Arquivos fonte faltando. Veja acima." )
call :ok "Codigo fonte pronto"
echo %LOGDATE% %time:~0,8% [INFO ] codigo fonte copiado >> "%LOGFILE%"

:: ===============================================================
:: ETAPA 7/7 - PYINSTALLER
:: ===============================================================
:: CONFIGURAÇÃO DO CERTIFICADO OPC UA
:: ===============================================================
call :info "Configurando certificado OPC UA..."

:: Gerar config.json em dist/ (certificado OPC UA)
:: NÃO gera na raiz — apenas em dist/
:: Se config.json ja existe — perguntar antes de sobrescrever
if exist "%ROOT%\dist\config.json" (
    echo.
    echo %YELLOW%  [?] dist\config.json ja existe.%RESET%
    set /p CFG_OPT=  Deseja sobrescrever o certificado? [S/N]: 
    if /i not "!CFG_OPT!"=="S" (
        call :ok "config.json mantido — sem alteracao"
        goto :COMPILAR
    )
)
echo.
echo %CYAN%  ============================================================%RESET%
echo %CYAN%    CONFIGURACAO DO CERTIFICADO OPC UA%RESET%
echo %CYAN%  ============================================================%RESET%
echo   Dados para o certificado da aplicacao.
echo   Pressione ENTER para usar o valor padrao.
echo.
set /p ORG=  Organizacao [Milson]: 
if "!ORG!"=="" set ORG=Milson
set /p OU=  Unidade Org. [IaOpcUaClient]: 
if "!OU!"=="" set OU=IaOpcUaClient
set /p LOC=  Localidade [Rio de Janeiro]: 
if "!LOC!"=="" set LOC=Rio de Janeiro
set /p ST=  Estado [RJ]: 
if "!ST!"=="" set ST=RJ
set /p CTRY=  Pais [BR]: 
if "!CTRY!"=="" set CTRY=BR
set /p YEARS=  Validade em anos [10]: 
if "!YEARS!"=="" set YEARS=10

if not exist "%ROOT%\dist" mkdir "%ROOT%\dist"
(
echo {
echo   "certificate": {
echo     "appName": "IaOpcUaClient",
echo     "organization": "!ORG!",
echo     "organizationalUnit": "!OU!",
echo     "locality": "!LOC!",
echo     "state": "!ST!",
echo     "country": "!CTRY!",
echo     "keySize": 2048,
echo     "validYears": !YEARS!
echo   }
echo }
) > "%ROOT%\dist\config.json"
call :ok "dist\config.json criado"


:: ===============================================================
:COMPILAR
call :step 6 6 "Compilando com PyInstaller..."
echo %LOGDATE% %time:~0,8% [INFO ] iniciando PyInstaller >> "%LOGFILE%"

"%PYEXE%" -m PyInstaller "%SRCDIR%\launcher.py" ^
    --name "%APP_NAME%" ^
    --onefile ^
    --console ^
    --icon "%SRCDIR%\opcua.ico" ^
    --distpath "%ROOT%\dist" ^
    --workpath "%BUILDDIR%\pi_tmp" ^
    --specpath "%BUILDDIR%\pi_tmp" ^
    --clean --noconfirm ^
    --add-data "%SRCDIR%\opcua_backend;opcua_backend" ^
    --add-data "%ROOT%\wwwroot;wwwroot" ^
    --hidden-import flask ^
    --hidden-import werkzeug ^
    --hidden-import werkzeug.serving ^
    --hidden-import jinja2 ^
    --hidden-import click ^
    --hidden-import opcua_backend ^
    --hidden-import opcua_backend.core ^
    --hidden-import opcua_backend.core.manager ^
    --hidden-import opcua_backend.api ^
    --hidden-import opcua_backend.api.routes ^
    --collect-all asyncua ^
    --collect-all cryptography ^
    --hidden-import sortedcontainers ^
    --hidden-import win32service ^
    --hidden-import win32serviceutil ^
    --hidden-import win32event ^
    --hidden-import servicemanager ^
    --collect-all pywin32 ^
    >> "%LOGFILE%" 2>&1

if errorlevel 1 (
    echo.
    echo %RED%  === ULTIMAS 30 LINHAS DO LOG ===%RESET%
    powershell -Command "Get-Content '%LOGFILE%' | Select-Object -Last 30" 2>nul
    echo %RED%  ================================%RESET%
    call :fail "PyInstaller falhou. Veja o log acima."
)

if not exist "%ROOT%\dist\%APP_NAME%.exe" (
    call :fail "EXE nao encontrado apos compilacao."
)

:: ===============================================================
:: SUCESSO
:: ===============================================================
:SUCESSO
echo.
echo %GREEN%  ============================================================%RESET%
echo %GREEN%    BUILD CONCLUIDO COM SUCESSO!%RESET%
echo %GREEN%  ============================================================%RESET%
echo   EXE : %ROOT%\dist\%APP_NAME%.exe
echo   Log : %LOGFILE%
echo.
echo   Como usar:
echo     1. Execute dist\%APP_NAME%.exe como Administrador
echo     2. O navegador abrira em http://localhost:5000
echo     3. Va em Servico ^> Instalar ^> Iniciar
echo     4. Adicione servidores OPC UA
echo %GREEN%  ============================================================%RESET%
echo.
echo %LOGDATE% %time:~0,8% [INFO ] BUILD CONCLUIDO COM SUCESSO >> "%LOGFILE%"
echo %LOGDATE% %time:~0,8% [INFO ] EXE: %ROOT%\dist\%APP_NAME%.exe >> "%LOGFILE%"
explorer "%ROOT%\dist"
goto :FIM

:: ===============================================================
:: SUBROTINAS
:: ===============================================================

:step
set /a PCT=(%1*100)/%2
echo.
echo %YELLOW%  [%PCT%%%] Etapa %1/%2 - %~3%RESET%
echo %LOGDATE% %time:~0,8% [STEP ] Etapa %1/%2 - %~3 >> "%LOGFILE%"
exit /b

:ok
echo %GREEN%  [OK] %~1%RESET%
echo %LOGDATE% %time:~0,8% [INFO ] %~1 >> "%LOGFILE%"
exit /b

:info
echo %CYAN%  [..] %~1%RESET%
echo %LOGDATE% %time:~0,8% [INFO ] %~1 >> "%LOGFILE%"
exit /b

:fail
echo.
echo %RED%  [ERRO] %~1%RESET%
echo %LOGDATE% %time:~0,8% [ERROR] %~1 >> "%LOGFILE%"
echo.
echo %RED%  Build falhou. Log: %LOGFILE%%RESET%
echo %LOGDATE% %time:~0,8% [ERROR] BUILD FALHOU >> "%LOGFILE%"
start "" notepad "%LOGFILE%"
pause
exit 1

:: ===============================================================
:: NOTA: As subrotinas :pkg e :pkg_force foram substituidas
:: pelo uso de 'pip install -r requirements.txt' em ETAPA 4/7.
:: Isso garante que as versoes sao sempre as especificadas em
:: requirements.txt, eliminando atualizacoes arbitrarias.
:: ===============================================================

:FIM
echo.
echo   Pressione qualquer tecla para fechar...
pause >nul
endlocal
exit /b 0
