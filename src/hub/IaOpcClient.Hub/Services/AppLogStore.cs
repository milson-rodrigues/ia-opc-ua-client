using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using IaOpcClient.Hub.Hubs;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Paths;
using Microsoft.AspNetCore.SignalR;

namespace IaOpcClient.Hub.Services;

public sealed partial class AppLogStore
{
    public const int DefaultCapacity = 1000;
    public const int DefaultQueryLimit = 500;
    public const int MaxQueryLimit = 1000;
    public const int MaxRetainedDailyFiles = 7;
    public const int MaxMessageLength = 4096;
    public const string ClearLogMessage = "Visualizador de logs limpo pelo usuário";
    private const string LogFilePrefix = "ia-opc-client-";
    private const string LogFileExtension = ".log";
    private const string RedactedMarker = "***";

    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);
    private static readonly AsyncLocal<bool> _isDispatchingRealtime = new();

    private readonly object _sync = new();
    private readonly Queue<AppLogEntryDto> _buffer;
    private readonly int _capacity;
    private readonly string _logsDirectory;
    private readonly Func<DateTimeOffset> _utcNowProvider;

    private long _nextId;
    private string? _lastCleanupDateKey;
    private volatile Func<AppLogEntryDto, Task>? _realtimeDispatcher;

    public AppLogStore(
        PortablePaths portablePaths,
        int capacity = DefaultCapacity,
        Func<DateTimeOffset>? utcNowProvider = null)
    {
        ArgumentNullException.ThrowIfNull(portablePaths);

        _logsDirectory = portablePaths.LogsDirectory;
        _capacity = Math.Clamp(capacity, 1, 10_000);
        _buffer = new Queue<AppLogEntryDto>(_capacity);
        _utcNowProvider = utcNowProvider ?? (() => DateTimeOffset.UtcNow);

        Directory.CreateDirectory(_logsDirectory);
    }

    public string LogDirectory => _logsDirectory;

    public string CurrentLogFile => GetDailyLogFilePath(_utcNowProvider());

    internal static bool IsDispatchingRealtime => _isDispatchingRealtime.Value;

    public void AttachHubContext(IHubContext<OpcRealtimeHub> hubContext)
    {
        ArgumentNullException.ThrowIfNull(hubContext);
        _realtimeDispatcher = entry => hubContext.Clients.All.SendAsync(OpcRealtimeHub.LogEntryEvent, entry);
    }

    public void AttachRealtimeDispatcher(Func<AppLogEntryDto, Task>? dispatcher)
    {
        _realtimeDispatcher = dispatcher;
    }

    public AppLogEntryDto Add(string level, string source, string message)
    {
        var normalizedLevel = NormalizeLevel(level);
        var normalizedSource = NormalizeSource(source);
        var sanitizedMessage = SanitizeAndTruncateMessage(message);
        var timestampUtc = _utcNowProvider();

        AppLogEntryDto entry;
        lock (_sync)
        {
            entry = new AppLogEntryDto
            {
                Id = ++_nextId,
                TimestampUtc = timestampUtc,
                Level = normalizedLevel,
                Source = normalizedSource,
                Message = sanitizedMessage
            };

            while (_buffer.Count >= _capacity)
            {
                _buffer.Dequeue();
            }

            _buffer.Enqueue(entry);
            AppendToDailyFileLocked(entry);
        }

        DispatchRealtimeFireAndForget(entry);
        return entry;
    }

    public AppLogListResponse GetLogs(
        string? level = null,
        string? source = null,
        string? search = null,
        int? limit = null)
    {
        var clampedLimit = Math.Clamp(limit ?? DefaultQueryLimit, 1, MaxQueryLimit);
        var levelFilter = string.IsNullOrWhiteSpace(level) ? null : NormalizeLevel(level);
        var sourceFilter = string.IsNullOrWhiteSpace(source) ? null : source.Trim();
        var searchFilter = string.IsNullOrWhiteSpace(search) ? null : search.Trim();

        AppLogEntryDto[] snapshot;
        int totalBuffered;
        lock (_sync)
        {
            totalBuffered = _buffer.Count;
            snapshot = _buffer.ToArray();
        }

        IEnumerable<AppLogEntryDto> filtered = snapshot;

        if (levelFilter is not null)
        {
            filtered = filtered.Where(e => string.Equals(e.Level, levelFilter, StringComparison.OrdinalIgnoreCase));
        }

        if (sourceFilter is not null)
        {
            filtered = filtered.Where(e => string.Equals(e.Source, sourceFilter, StringComparison.OrdinalIgnoreCase));
        }

        if (searchFilter is not null)
        {
            filtered = filtered.Where(e =>
                e.Message.Contains(searchFilter, StringComparison.OrdinalIgnoreCase) ||
                e.Source.Contains(searchFilter, StringComparison.OrdinalIgnoreCase));
        }

        var entries = filtered.TakeLast(clampedLimit).ToArray();

        return new AppLogListResponse
        {
            Entries = entries,
            LogDirectory = _logsDirectory,
            CurrentLogFile = CurrentLogFile,
            TotalBuffered = totalBuffered
        };
    }

    public AppLogEntryDto Clear()
    {
        var timestampUtc = _utcNowProvider();
        AppLogEntryDto entry;

        lock (_sync)
        {
            _buffer.Clear();
            entry = new AppLogEntryDto
            {
                Id = ++_nextId,
                TimestampUtc = timestampUtc,
                Level = "info",
                Source = "Hub",
                Message = ClearLogMessage
            };

            _buffer.Enqueue(entry);
            AppendToDailyFileLocked(entry);
        }

        DispatchRealtimeFireAndForget(entry);
        return entry;
    }

    public string FormatLogsForDownload(
        string? level = null,
        string? source = null,
        string? search = null)
    {
        var list = GetLogs(level, source, search, MaxQueryLimit);
        var sb = new StringBuilder(list.Entries.Count * 96);
        foreach (var entry in list.Entries)
        {
            sb.AppendLine(FormatLine(entry));
        }

        return sb.ToString();
    }

    public static string RedactSensitiveText(string? input)
    {
        if (string.IsNullOrEmpty(input))
        {
            return string.Empty;
        }

        var redacted = input;
        redacted = HeaderSecretRegex().Replace(redacted, $"$1{RedactedMarker}");
        redacted = JsonSecretRegex().Replace(redacted, $"$1{RedactedMarker}$2");
        redacted = KeyValueSecretRegex().Replace(redacted, $"$1{RedactedMarker}");
        redacted = BearerTokenRegex().Replace(redacted, $"Bearer {RedactedMarker}");
        redacted = CookieValueRegex().Replace(redacted, $"$1{RedactedMarker}");
        return redacted;
    }

    public static string NormalizeLevel(string? level)
    {
        if (string.IsNullOrWhiteSpace(level))
        {
            return "info";
        }

        return level.Trim().ToLowerInvariant() switch
        {
            "debug" or "trace" => "debug",
            "warn" or "warning" => "warn",
            "error" or "err" or "critical" or "fatal" => "error",
            _ => "info"
        };
    }

    public static string NormalizeSource(string? source)
    {
        return string.IsNullOrWhiteSpace(source) ? "Hub" : source.Trim();
    }

    public static string FormatLine(AppLogEntryDto entry)
    {
        ArgumentNullException.ThrowIfNull(entry);
        var ts = entry.TimestampUtc.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture);
        var lvl = entry.Level.ToUpperInvariant();
        return $"[{ts}] [{lvl}] [{entry.Source}] {entry.Message}";
    }

    private static string SanitizeAndTruncateMessage(string? message)
    {
        if (string.IsNullOrWhiteSpace(message))
        {
            return string.Empty;
        }

        var singleLine = message
            .Replace("\r\n", " ", StringComparison.Ordinal)
            .Replace('\r', ' ')
            .Replace('\n', ' ')
            .Trim();

        var redacted = RedactSensitiveText(singleLine);
        if (redacted.Length <= MaxMessageLength)
        {
            return redacted;
        }

        return string.Concat(redacted.AsSpan(0, MaxMessageLength - 3), "...");
    }

    private string GetDailyLogFilePath(DateTimeOffset utcTimestamp)
    {
        var dateKey = utcTimestamp.UtcDateTime.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
        return Path.Combine(_logsDirectory, $"{LogFilePrefix}{dateKey}{LogFileExtension}");
    }

    private void AppendToDailyFileLocked(AppLogEntryDto entry)
    {
        try
        {
            Directory.CreateDirectory(_logsDirectory);
            var dateKey = entry.TimestampUtc.UtcDateTime.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
            var filePath = Path.Combine(_logsDirectory, $"{LogFilePrefix}{dateKey}{LogFileExtension}");

            File.AppendAllText(filePath, FormatLine(entry) + Environment.NewLine, Utf8NoBom);

            if (!string.Equals(_lastCleanupDateKey, dateKey, StringComparison.Ordinal))
            {
                _lastCleanupDateKey = dateKey;
                CleanupOldDailyFilesLocked();
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Never fail application logic if the portable log file cannot be written.
        }
    }

    private void CleanupOldDailyFilesLocked()
    {
        try
        {
            var files = Directory
                .GetFiles(_logsDirectory, $"{LogFilePrefix}????????{LogFileExtension}", SearchOption.TopDirectoryOnly)
                .OrderByDescending(Path.GetFileName, StringComparer.OrdinalIgnoreCase)
                .ToArray();

            for (var i = MaxRetainedDailyFiles; i < files.Length; i++)
            {
                try
                {
                    File.Delete(files[i]);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    // Best-effort retention cleanup.
                }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Best-effort retention cleanup.
        }
    }

    private void DispatchRealtimeFireAndForget(AppLogEntryDto entry)
    {
        if (_isDispatchingRealtime.Value)
        {
            return;
        }

        var dispatcher = _realtimeDispatcher;
        if (dispatcher is null)
        {
            return;
        }

        _ = Task.Run(async () =>
        {
            _isDispatchingRealtime.Value = true;
            try
            {
                await dispatcher(entry).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
            {
                // Never propagate or re-log SignalR broadcast failures from the log store.
            }
            finally
            {
                _isDispatchingRealtime.Value = false;
            }
        });
    }

    [GeneratedRegex(
        @"(?i)(\b(?:Authorization|Cookie|Set-Cookie|X-IaOpc-Token)\s*:\s*)([^\r\n;]+)",
        RegexOptions.CultureInvariant)]
    private static partial Regex HeaderSecretRegex();

    [GeneratedRegex(
        @"(?i)(""(?:password|senha|token|accessToken|refreshToken|secret|clientSecret|authorization|cookie)""\s*:\s*"")[^""]*("")",
        RegexOptions.CultureInvariant)]
    private static partial Regex JsonSecretRegex();

    [GeneratedRegex(
        @"(?i)((?:[?&;\s,]|^)(?:password|pwd|senha|token|access_token|secret|api_key|apikey|iaopc_session)\s*=\s*)([^\s&;,""'\]\}]+)",
        RegexOptions.CultureInvariant)]
    private static partial Regex KeyValueSecretRegex();

    [GeneratedRegex(
        @"(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*",
        RegexOptions.CultureInvariant)]
    private static partial Regex BearerTokenRegex();

    [GeneratedRegex(
        @"(?i)(\biaopc_session=)([^;\s]+)",
        RegexOptions.CultureInvariant)]
    private static partial Regex CookieValueRegex();
}

public sealed class AppLogLoggerProvider(AppLogStore store) : ILoggerProvider
{
    public ILogger CreateLogger(string categoryName) => new AppLogLogger(store, categoryName);

    public void Dispose()
    {
    }

    private sealed class AppLogLogger(AppLogStore store, string categoryName) : ILogger
    {
        private readonly bool _isAppCategory =
            categoryName.StartsWith("IaOpcClient.", StringComparison.Ordinal) ||
            string.Equals(categoryName, "SystemShutdown", StringComparison.Ordinal);

        private readonly string _source = ResolveSource(categoryName);

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel)
        {
            if (logLevel == LogLevel.None)
            {
                return false;
            }

            if (_isAppCategory)
            {
                return logLevel >= LogLevel.Information;
            }

            return logLevel >= LogLevel.Warning;
        }

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            if (AppLogStore.IsDispatchingRealtime || !IsEnabled(logLevel))
            {
                return;
            }

            if (string.Equals(eventId.Name, nameof(HubLog.WorkerStderr), StringComparison.Ordinal))
            {
                // WorkerClassicHost forwards stderr directly into AppLogStore with Source="WorkerClassic".
                return;
            }

            var message = formatter(state, exception);
            if (string.IsNullOrWhiteSpace(message) && exception is null)
            {
                return;
            }

            if (exception is not null)
            {
                var exDetail = $"{exception.GetType().Name}: {exception.Message}";
                message = string.IsNullOrWhiteSpace(message)
                    ? exDetail
                    : $"{message} | {exDetail}";
            }

            var level = logLevel switch
            {
                LogLevel.Trace or LogLevel.Debug => "debug",
                LogLevel.Information => "info",
                LogLevel.Warning => "warn",
                LogLevel.Error or LogLevel.Critical => "error",
                _ => "info"
            };

            store.Add(level, _source, message);
        }

        private static string ResolveSource(string category)
        {
            if (category.Contains("OpcUaCertificate", StringComparison.OrdinalIgnoreCase))
            {
                return "Pki";
            }

            if (category.Contains("OpcUa", StringComparison.OrdinalIgnoreCase))
            {
                return "OpcUa";
            }

            if (category.Contains("OpcDa", StringComparison.OrdinalIgnoreCase))
            {
                return "OpcDa";
            }

            if (category.Contains("OpcAe", StringComparison.OrdinalIgnoreCase))
            {
                return "OpcAe";
            }

            if (category.Contains("Scan", StringComparison.OrdinalIgnoreCase))
            {
                return "Scanner";
            }

            if (category.Contains("Dcom", StringComparison.OrdinalIgnoreCase))
            {
                return "Dcom";
            }

            if (category.Contains("WorkerClassic", StringComparison.OrdinalIgnoreCase))
            {
                return "WorkerClassic";
            }

            return "Hub";
        }
    }
}
