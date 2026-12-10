namespace IaOpcClient.Shared.Paths;

public sealed class PortablePaths
{
    public PortablePaths(string? baseDirectory = null, string? dataDirectoryOverride = null)
    {
        BaseDirectory = NormalizeDirectory(
            string.IsNullOrWhiteSpace(baseDirectory)
                ? AppContext.BaseDirectory
                : baseDirectory);

        DataDirectory = string.IsNullOrWhiteSpace(dataDirectoryOverride)
            ? Path.Combine(BaseDirectory, "data")
            : NormalizeDirectory(
                Path.IsPathRooted(dataDirectoryOverride)
                    ? dataDirectoryOverride
                    : Path.Combine(BaseDirectory, dataDirectoryOverride));

        PkiDirectory = Path.Combine(DataDirectory, "pki");
        LogsDirectory = Path.Combine(DataDirectory, "logs");
        WorkersDirectory = Path.Combine(BaseDirectory, "workers");
        ClassicWorkerExecutablePath = Path.Combine(WorkersDirectory, "OpcClassicWorker.exe");
    }

    public string BaseDirectory { get; }
    public string DataDirectory { get; }
    public string PkiDirectory { get; }
    public string LogsDirectory { get; }
    public string WorkersDirectory { get; }
    public string ClassicWorkerExecutablePath { get; }

    public void EnsureDirectoriesExist()
    {
        Directory.CreateDirectory(DataDirectory);
        Directory.CreateDirectory(PkiDirectory);
        Directory.CreateDirectory(LogsDirectory);
    }

    private static string NormalizeDirectory(string path)
    {
        var full = Path.GetFullPath(path);
        return Path.TrimEndingDirectorySeparator(full);
    }
}
