using IaOpcClient.Shared.Paths;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class PortablePathsTests : IDisposable
{
    private readonly string _tempBaseDir;

    public PortablePathsTests()
    {
        _tempBaseDir = Path.Combine(
            Path.GetTempPath(),
            "iaopc-portable-tests-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(_tempBaseDir);
    }

    [Fact]
    public void ResolvesAllDirectoriesStrictlyInsideBaseDirectory()
    {
        var paths = new PortablePaths(baseDirectory: _tempBaseDir);
        var normalizedBase = Path.GetFullPath(_tempBaseDir)
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

        Assert.Equal(normalizedBase, paths.BaseDirectory);
        Assert.Equal(Path.Combine(normalizedBase, "data"), paths.DataDirectory);
        Assert.Equal(Path.Combine(normalizedBase, "data", "pki"), paths.PkiDirectory);
        Assert.Equal(Path.Combine(normalizedBase, "data", "logs"), paths.LogsDirectory);
        Assert.Equal(Path.Combine(normalizedBase, "workers"), paths.WorkersDirectory);
        Assert.Equal(
            Path.Combine(normalizedBase, "workers", "OpcClassicWorker.exe"),
            paths.ClassicWorkerExecutablePath);
    }

    [Fact]
    public void EnsureDirectoriesExist_CreatesSubdirectoriesInsideBaseDirectory()
    {
        var paths = new PortablePaths(baseDirectory: _tempBaseDir);

        paths.EnsureDirectoriesExist();

        Assert.True(Directory.Exists(paths.DataDirectory));
        Assert.True(Directory.Exists(paths.PkiDirectory));
        Assert.True(Directory.Exists(paths.LogsDirectory));
    }

    [Fact]
    public void RelativeDataOverride_ResolvesInsideBaseDirectory()
    {
        var paths = new PortablePaths(baseDirectory: _tempBaseDir, dataDirectoryOverride: "custom-data");

        Assert.Equal(Path.Combine(paths.BaseDirectory, "custom-data"), paths.DataDirectory);
        Assert.Equal(Path.Combine(paths.BaseDirectory, "custom-data", "pki"), paths.PkiDirectory);
        Assert.Equal(Path.Combine(paths.BaseDirectory, "custom-data", "logs"), paths.LogsDirectory);
    }

    [Fact]
    public void DriveRootBaseDirectory_PreservesRootSeparatorAndResolvesDataProperly()
    {
        var rootPath = OperatingSystem.IsWindows() ? @"D:\" : "/";
        var paths = new PortablePaths(baseDirectory: rootPath);

        Assert.Equal(rootPath, paths.BaseDirectory);
        Assert.Equal(Path.Combine(rootPath, "data"), paths.DataDirectory);
        if (OperatingSystem.IsWindows())
        {
            Assert.Equal(@"D:\data", paths.DataDirectory);
            Assert.NotEqual("D:data", paths.DataDirectory);
        }
    }

    public void Dispose()
    {
        if (Directory.Exists(_tempBaseDir))
        {
            Directory.Delete(_tempBaseDir, recursive: true);
        }
    }
}
