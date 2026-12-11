using System.Globalization;
using System.Runtime.InteropServices;

namespace IaOpcClient.WorkerClassic.Com;

internal sealed record DcomErrorInfo(
    string ErrorCode,
    string Message,
    string DiagnosticHint,
    int HResult)
{
    public string FullDiagnostic => $"{Message} [{ErrorCode} / {DcomDiagnostics.FormatHResult(HResult)}] Dica: {DiagnosticHint}";
}

internal sealed class OpcComException : Exception
{
    public OpcComException(string message, int hResult)
        : base(message)
    {
        HResult = hResult;
    }
}

internal static class DcomDiagnostics
{
    public const int E_ACCESSDENIED = unchecked((int)0x80070005);
    public const int RPC_S_SERVER_UNAVAILABLE = unchecked((int)0x800706BA);
    public const int RPC_S_CALL_FAILED = unchecked((int)0x800706BE);
    public const int RPC_S_CALL_FAILED_DNE = unchecked((int)0x800706BF);
    public const int REGDB_E_CLASSNOTREG = unchecked((int)0x80040154);
    public const int E_NOTIMPL = unchecked((int)0x80004001);
    public const int E_NOINTERFACE = unchecked((int)0x80004002);
    public const int CO_E_CLASSSTRING = unchecked((int)0x800401F3);
    public const int CO_E_SERVER_EXEC_FAILURE = unchecked((int)0x80080005);
    public const int ERROR_LOGON_FAILURE = unchecked((int)0x8007052E);
    public const int SEC_E_LOGON_DENIED = unchecked((int)0x8009030C);
    public const int RPC_S_SEC_PKG_ERROR = unchecked((int)0x80070721);
    public const int RPC_E_TOO_LATE = unchecked((int)0x80010119);
    public const int RPC_E_CHANGED_MODE = unchecked((int)0x80010106);
    public const int E_INVALIDARG = unchecked((int)0x80070057);
    public const int E_OUTOFMEMORY = unchecked((int)0x8007000E);
    public const int E_FAIL = unchecked((int)0x80004005);

    public static string FormatHResult(int hr) =>
        $"0x{unchecked((uint)hr).ToString("X8", CultureInfo.InvariantCulture)}";

    public static DcomErrorInfo DescribeException(Exception ex, string context, bool isCallbackAdvise = false)
    {
        if (ex is UnauthorizedAccessException)
        {
            return DescribeHResult(E_ACCESSDENIED, context, isCallbackAdvise);
        }

        if (ex is COMException comEx)
        {
            return DescribeHResult(comEx.HResult, context, isCallbackAdvise, comEx.Message);
        }

        return DescribeHResult(ex.HResult, context, isCallbackAdvise, ex.Message);
    }

    public static DcomErrorInfo DescribeHResult(int hr, string context, bool isCallbackAdvise = false, string? rawMessage = null)
    {
        if (isCallbackAdvise && hr == E_ACCESSDENIED)
        {
            return new DcomErrorInfo(
                ErrorCode: "DCOM_CALLBACK_ACCESS_DENIED",
                Message: $"Acesso negado ao registrar callback reverso OPC A&E ({context}).",
                DiagnosticHint: "O servidor OPC A&E precisa abrir uma conexão DCOM de retorno (IOPCEventSink) até este computador. Em redes Workgroup, Firewall restritivo ou sem conta/permissão DCOM de acesso anônimo/remoto configurada no cliente, o Advise falha com E_ACCESSDENIED (0x80070005). Libere o tráfego DCOM no Firewall do Windows e configure Permissões de Acesso no dcomcnfg deste cliente.",
                HResult: hr);
        }

        return hr switch
        {
            E_ACCESSDENIED => new DcomErrorInfo(
                ErrorCode: "E_ACCESSDENIED",
                Message: $"Acesso negado pelo DCOM ao executar '{context}'.",
                DiagnosticHint: "Informe usuário e senha válidos do servidor remoto (ou domínio\\usuário) na tela de conexão, verifique permissões de Ativação/Acesso Remoto no dcomcnfg do host alvo e confirme conformidade de Packet Integrity (KB5004442).",
                HResult: hr),

            RPC_S_SERVER_UNAVAILABLE => new DcomErrorInfo(
                ErrorCode: "RPC_S_SERVER_UNAVAILABLE",
                Message: $"Servidor RPC/DCOM indisponível ao executar '{context}'.",
                DiagnosticHint: "Verifique se o IP/host está acessível, se o serviço 'Remote Procedure Call (RPC)' e o 'OPCEnum' estão em execução e se a porta TCP 135 + portas dinâmicas DCOM (49152-65535) estão liberadas no Firewall.",
                HResult: hr),

            REGDB_E_CLASSNOTREG => new DcomErrorInfo(
                ErrorCode: "REGDB_E_CLASSNOTREG",
                Message: $"Classe COM não registrada ao executar '{context}'.",
                DiagnosticHint: "O serviço OPCEnum ou o servidor OPC Classic alvo não está instalado/registrado neste host, ou há incompatibilidade de arquitetura 32-bit vs 64-bit (tente o worker win-x86 para servidores 32-bit in-proc).",
                HResult: hr),

            E_NOTIMPL => new DcomErrorInfo(
                ErrorCode: "E_NOTIMPL",
                Message: $"Operação opcional não implementada pelo servidor OPC ao executar '{context}'.",
                DiagnosticHint: "O servidor OPC alvo não implementa este método opcional da especificação.",
                HResult: hr),

            E_NOINTERFACE => new DcomErrorInfo(
                ErrorCode: "E_NOINTERFACE",
                Message: $"Interface OPC não encontrada ou proxy/stub COM ausente ao executar '{context}'.",
                DiagnosticHint: "Copie as DLLs de proxy/stub da OPC Foundation (opccomn_ps.dll, opcproxy.dll, opc_aeps.dll) para a pasta 'com\\' do pacote portátil ou instale o OPC Core Components Redistributable.",
                HResult: hr),

            CO_E_CLASSSTRING => new DcomErrorInfo(
                ErrorCode: "CO_E_CLASSSTRING",
                Message: $"ProgID inválido ou não registrado ao executar '{context}'.",
                DiagnosticHint: "Execute o Scanner OPCEnum no host alvo para obter o ProgID ou CLSID exato do servidor OPC Classic.",
                HResult: hr),

            CO_E_SERVER_EXEC_FAILURE => new DcomErrorInfo(
                ErrorCode: "CO_E_SERVER_EXEC_FAILURE",
                Message: $"Falha ao iniciar o processo do servidor COM ao executar '{context}'.",
                DiagnosticHint: "Verifique no host alvo se o serviço/executável do servidor OPC está íntegro e com identidade DCOM válida no dcomcnfg.",
                HResult: hr),

            ERROR_LOGON_FAILURE or SEC_E_LOGON_DENIED or RPC_S_SEC_PKG_ERROR => new DcomErrorInfo(
                ErrorCode: "DCOM_AUTH_FAILED",
                Message: $"Falha de autenticação Windows/DCOM ao executar '{context}'.",
                DiagnosticHint: "Revise usuário, senha e domínio informados. Em ambientes Workgroup, deixe o domínio em branco ou informe o nome da máquina remota.",
                HResult: hr),

            RPC_S_CALL_FAILED or RPC_S_CALL_FAILED_DNE => new DcomErrorInfo(
                ErrorCode: "RPC_S_CALL_FAILED",
                Message: $"A chamada RPC/DCOM foi interrompida durante '{context}'.",
                DiagnosticHint: "O servidor OPC remoto pode ter sido reiniciado, desconectado da rede ou bloqueado por firewall intermediário.",
                HResult: hr),

            _ => new DcomErrorInfo(
                ErrorCode: $"COM_{FormatHResult(hr)}",
                Message: string.IsNullOrWhiteSpace(rawMessage)
                    ? $"Erro COM/DCOM ao executar '{context}' ({FormatHResult(hr)})."
                    : $"Erro COM/DCOM ao executar '{context}': {rawMessage}",
                DiagnosticHint: "Verifique a conectividade de rede, credenciais DCOM, configuração do OPCEnum e presença das DLLs de proxy/stub OPC Classic.",
                HResult: hr)
        };
    }
}
